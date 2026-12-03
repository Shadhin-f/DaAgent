// HTTP server: dashboard, widget, mobile remote (/m), JSON API, Server-Sent Events and the permission bridge.
//
// Access rules
//  - Local requests (Host 127.0.0.1/localhost, no proxy headers): full access, as on the PC.
//  - Requests through the Cloudflare tunnel: only the mobile shell + pairing are public; everything else needs
//    the pairing cookie/bearer key. Secrets (pairing link/QR, key rotation) are local-only.
//  - Mutating endpoints always need `X-DaAgent: 1` (blocks cross-site form/CSRF requests).
const http = require('http');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const remote = require('./remote');
const { normalizeSlots } = require('./scheduler');
const { CARD_DIR } = require('./marketing');

const UI = path.join(config.ROOT, 'ui');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.ico': 'image/x-icon' };
const PUBLIC_REMOTE = new Set(['/m', '/m.css', '/m.js', '/slots.js', '/slots.css', '/promote.js', '/promote.css', '/command.js', '/command.css', '/evolve.js', '/evolve.css', '/theme.css', '/logo.svg', '/manifest.webmanifest', '/sw.js', '/icon-192.png', '/icon-512.png', '/healthz']);
const LOCAL_ONLY = new Set(['/api/remote/info', '/api/remote/rotate', '/api/toggle-widget']);

function ensureIcons() {
  try {
    const { makeIcon } = require('../electron/icon');
    for (const s of [192, 512]) { const f = path.join(UI, `icon-${s}.png`); if (!fs.existsSync(f)) fs.writeFileSync(f, makeIcon(s)); }
  } catch { }
}

function startServer(engine, hooks = {}) {
  ensureIcons();
  const clients = new Set();
  engine.on('event', (e) => {
    const data = `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`;
    for (const c of clients) c.write(data);
  });

  const SEC = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' };
  const json = (res, code, obj, extra = {}) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...SEC, ...extra }); res.end(JSON.stringify(obj)); };
  const body = (req) => new Promise((r) => { let b = ''; req.on('data', d => { b += d; if (b.length > 1e5) req.destroy(); }); req.on('end', () => { try { r(JSON.parse(b || '{}')); } catch { r({}); } }); });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;
    const isRemote = remote.isRemote(req);

    if (p === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' }); return res.end('daagent-ok'); }

    // ---- permission bridge from permission-mcp.js (local process only, per-boot secret)
    if (p === '/internal/permission') {
      if (isRemote || req.method !== 'POST' || !remote.safeEq(req.headers['x-internal-key'] || '', remote.INTERNAL_KEY)) return json(res, 403, { behavior: 'deny', message: 'forbidden' });
      req.socket.setTimeout(0);
      const b = await body(req);
      const d = await engine.requestPermission(b);
      return json(res, 200, d);
    }

    // ---- pairing from the phone
    if (p === '/api/pair') {
      if (req.method !== 'POST' || req.headers['x-daagent'] !== '1') return json(res, 403, { error: 'bad request' });
      if (!remote.pairAllowed(req)) return json(res, 429, { error: 'Too many attempts — try again in 15 minutes' });
      const b = await body(req);
      if (!remote.tryPair(req, String(b.key || ''))) { engine.log('Rejected a remote pairing attempt (wrong key)', 'warn'); return json(res, 401, { error: 'Invalid pairing key' }); }
      engine.log('📱 Phone paired with DaAgent remote', 'notify');
      return json(res, 200, { ok: true }, { 'Set-Cookie': remote.pairCookie() });
    }
    if (p === '/api/unpair') return json(res, 200, { ok: true }, { 'Set-Cookie': 'da_s=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0' });

    // ---- remote gate
    if (isRemote) {
      if (LOCAL_ONLY.has(p)) return json(res, 403, { error: 'Available on the PC only' });
      if (!PUBLIC_REMOTE.has(p) && !remote.isAuthed(req)) {
        if (p.startsWith('/api/')) return json(res, 401, { error: 'not paired' });
        res.writeHead(302, { Location: '/m', ...SEC }); return res.end();
      }
    }

    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(`event: state\ndata: ${JSON.stringify({ type: 'state', state: engine.snapshot() })}\n\n`);
      res.write(`event: backlog\ndata: ${JSON.stringify({ type: 'backlog', logs: engine.logs.slice(-150) })}\n\n`);
      clients.add(res);
      const ka = setInterval(() => res.write(': ka\n\n'), 15000);
      req.on('close', () => { clients.delete(res); clearInterval(ka); });
      return;
    }
    if (p === '/api/state') return json(res, 200, engine.snapshot());
    if (p === '/api/logs') return json(res, 200, engine.logs.slice(-200));
    if (p === '/api/remote/info') {
      const t = engine.tunnel;
      const link = engine.remoteUrl ? remote.pairingLink(engine.remoteUrl, t.static) : null;
      let qr = null;
      if (link) try { qr = await require('qrcode').toString(link, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#03050bff', light: '#e8fbffff' } }); } catch { }
      return json(res, 200, { url: engine.remoteUrl, status: t.status, provider: t.provider, permanent: t.static, setupUrl: t.setupUrl, hint: t.hint, link, qr, ntfyTopic: remote.state.ntfyTopic, paired: !!remote.state.pairedAt, launcher: remote.launcherUrl() });
    }

    if (p.startsWith('/mk/card/')) {      // social card images (paired phone / local only, behind the gate above)
      const fp = path.join(CARD_DIR, path.basename(p));
      return fs.readFile(fp, (err, data) => {
        if (err) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'Content-Type': TYPES[path.extname(fp)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...SEC }); res.end(data);
      });
    }

    if (p.startsWith('/api/')) {
      if (req.method !== 'POST' || req.headers['x-daagent'] !== '1') return json(res, 403, { error: 'POST with X-DaAgent: 1 header required' });
      const b = await body(req);
      switch (p) {
        case '/api/run-now': { const ok = engine.runNow(); return json(res, 200, { ok, reason: ok ? undefined : engine.refusal }); }
        case '/api/pause': engine.pause(); return json(res, 200, { ok: true });
        case '/api/resume': engine.resume(); return json(res, 200, { ok: true });
        case '/api/abort': return json(res, 200, { ok: engine.abortRun() });
        case '/api/skip-project': return json(res, 200, { ok: engine.skipProject() });
        case '/api/idea': engine.addIdea(b.text); return json(res, 200, { ok: true });
        case '/api/directive': engine.addDirective(b.text); return json(res, 200, { ok: true });
        case '/api/permission': return json(res, 200, { ok: engine.decidePermission(String(b.id), b.decision === 'allow' ? 'allow' : 'deny', !!b.always) });
        case '/api/always-allow/clear': engine.clearAlwaysAllow(b.key); return json(res, 200, { ok: true });
        case '/api/remote/rotate': remote.rotateToken(); engine.log('Remote pairing key rotated — all phones must pair again', 'warn'); engine.broadcast(); return json(res, 200, { ok: true });
        case '/api/open-dashboard': hooks.openDashboard?.(); return json(res, 200, { ok: true });
        case '/api/open-url': if (/^https:\/\/github\.com\//.test(b.url || '') || (!isRemote && b.url && fs.existsSync(b.url))) hooks.openUrl?.(b.url); return json(res, 200, { ok: true });
        case '/api/toggle-widget': hooks.toggleWidget?.(); return json(res, 200, { ok: true });
        case '/api/command': { const id = engine.commander.submit(b.text, isRemote ? 'phone' : 'pc'); return json(res, id ? 200 : 400, { ok: !!id, id }); }
        case '/api/self/request': { const id = engine.self.request(b.text, 'owner', b.title); return json(res, id ? 200 : 400, { ok: !!id, id }); }
        case '/api/self/approve': return json(res, 200, { ok: engine.self.approve(String(b.id)) });
        case '/api/self/discard': return json(res, 200, { ok: await engine.self.discard(String(b.id)) });
        case '/api/self/retry': return json(res, 200, { ok: engine.self.retry(String(b.id)) });
        case '/api/self/rollback': return json(res, 200, { ok: await engine.self.rollback(String(b.id)) });
        case '/api/self/review': return json(res, 200, { ok: engine.self.reviewNow() });
        case '/api/self/proposal': return json(res, 200, { ok: engine.self.decideProposal(String(b.id), !!b.accept) });
        case '/api/mk/run': return json(res, 200, { ok: engine.marketNow() });
        case '/api/mk/approve': return json(res, 200, { ok: engine.marketer.approve(String(b.id), b) });
        case '/api/mk/skip': return json(res, 200, { ok: engine.marketer.skip(String(b.id)) });
        case '/api/mk/posted': return json(res, 200, { ok: engine.marketer.markPosted(String(b.id), b.url) });
        case '/api/mk/edit': return json(res, 200, { ok: engine.marketer.edit(String(b.id), b) });
        case '/api/mk/research': engine.marketer.forget(String(b.projectId)); engine.broadcast(); return json(res, 200, { ok: true });
        case '/api/config': {
          const c = {};
          const num = (v, lo, hi) => Math.max(lo, Math.min(hi, +v));
          if (b.workMinutes) (c.schedule ??= {}).workMinutes = num(b.workMinutes, 5, 120);
          if (b.scheduleMode === 'auto' || b.scheduleMode === 'custom') (c.schedule ??= {}).mode = b.scheduleMode;
          if (Array.isArray(b.slots)) (c.schedule ??= {}).slots = normalizeSlots(b.slots, config.get().schedule.windowHours * 60);
          if (typeof b.startWhenIdle === 'boolean') (c.schedule ??= {}).startWhenIdle = b.startWhenIdle;
          if (typeof b.deferWhileUserActive === 'boolean') (c.schedule ??= {}).deferWhileUserActive = b.deferWhileUserActive;
          if (typeof b.useBrowser === 'boolean') c.assets = { useBrowser: b.useBrowser };
          if (b.approvalMode === 'auto' || b.approvalMode === 'remote') c.approvalMode = b.approvalMode;
          if (b.permissionTimeoutMinutes) (c.remote ??= {}).permissionTimeoutMinutes = num(b.permissionTimeoutMinutes, 1, 120);
          if (typeof b.ntfy === 'boolean') (c.remote ??= {}).ntfy = b.ntfy;
          if (typeof b.notify === 'boolean') c.notify = b.notify;
          if (Array.isArray(b.interests)) c.interests = b.interests.map(s => String(s).slice(0, 80)).filter(Boolean).slice(0, 12);
          const mk = {};
          if (typeof b.mkEnabled === 'boolean') mk.enabled = b.mkEnabled;
          if (typeof b.mkPostWhenApproved === 'boolean') mk.postWhenApproved = b.mkPostWhenApproved;
          if (b.mkStartHour != null && b.mkStartHour !== '') mk.startHour = ((Math.round(+b.mkStartHour) % 24) + 24) % 24;
          if (b.mkMinutes) mk.minutes = num(b.mkMinutes, 15, 120);
          if (b.mkMaxPosts) mk.maxPostsPerDay = num(b.mkMaxPosts, 1, 10);
          if (Object.keys(mk).length) c.marketing = mk;
          const si = {};
          if (typeof b.selfEnabled === 'boolean') si.enabled = b.selfEnabled;
          if (typeof b.selfAutoApply === 'boolean') si.autoApplyOwnerRequests = b.selfAutoApply;
          if (typeof b.selfAutoProposals === 'boolean') si.autoApplyProposals = b.selfAutoProposals;
          if (b.selfReviewDays) si.reviewEveryDays = num(b.selfReviewDays, 1, 60);
          if (Object.keys(si).length) c.selfImprove = si;
          config.update(c);
          engine.log(`Settings changed${isRemote ? ' from phone' : ''}: ${Object.keys(b).join(', ')}`, 'info');
          if (c.schedule) engine.scheduleChanged(); else if (c.marketing && !engine.run && !engine.marketer.run) engine.tick(); else engine.broadcast();
          return json(res, 200, { ok: true });
        }
      }
      return json(res, 404, { error: 'unknown' });
    }

    // ---- static UI
    const f = p === '/' ? '/dashboard.html' : p === '/widget' ? '/widget.html' : p === '/m' ? '/m.html' : p;
    const fp = path.normalize(path.join(UI, f));
    if (!fp.startsWith(UI)) { res.writeHead(403); return res.end(); }
    fs.readFile(fp, (err, data) => {
      if (err) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(fp)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...SEC });
      res.end(data);
    });
  });

  const port = config.get().port;
  server.listen(port, '127.0.0.1', () => engine.log(`Dashboard: http://127.0.0.1:${port}`, 'info'));
  server.on('error', (e) => engine.log('Server error: ' + e.message, 'error'));
  return server;
}

module.exports = { startServer };
