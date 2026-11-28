// Local-only HTTP server: dashboard, widget, JSON API and a Server-Sent-Events stream.
// Mutating endpoints require the `X-DaAgent: 1` header so random web pages can't trigger them (CORS preflight blocks it).
const http = require('http');
const fs = require('fs');
const path = require('path');
const config = require('./config');

const UI = path.join(config.ROOT, 'ui');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon' };

function startServer(engine, hooks = {}) {
  const clients = new Set();
  engine.on('event', (e) => {
    const data = `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`;
    for (const c of clients) c.write(data);
  });

  const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
  const body = (req) => new Promise((r) => { let b = ''; req.on('data', d => { b += d; if (b.length > 1e5) req.destroy(); }); req.on('end', () => { try { r(JSON.parse(b || '{}')); } catch { r({}); } }); });

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const p = url.pathname;

    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(`event: state\ndata: ${JSON.stringify({ type: 'state', state: engine.snapshot() })}\n\n`);
      res.write(`event: backlog\ndata: ${JSON.stringify({ type: 'backlog', logs: engine.logs.slice(-150) })}\n\n`);
      clients.add(res);
      const ka = setInterval(() => res.write(': ka\n\n'), 20000);
      req.on('close', () => { clients.delete(res); clearInterval(ka); });
      return;
    }
    if (p === '/api/state') return json(res, 200, engine.snapshot());
    if (p === '/api/logs') return json(res, 200, engine.logs.slice(-200));

    if (p.startsWith('/api/')) {
      if (req.method !== 'POST' || req.headers['x-daagent'] !== '1') return json(res, 403, { error: 'POST with X-DaAgent: 1 header required' });
      const b = await body(req);
      switch (p) {
        case '/api/run-now': return json(res, 200, { ok: engine.runNow() });
        case '/api/pause': engine.pause(); return json(res, 200, { ok: true });
        case '/api/resume': engine.resume(); return json(res, 200, { ok: true });
        case '/api/skip-project': return json(res, 200, { ok: engine.skipProject() });
        case '/api/idea': engine.addIdea(b.text); return json(res, 200, { ok: true });
        case '/api/open-dashboard': hooks.openDashboard?.(); return json(res, 200, { ok: true });
        case '/api/open-url': if (/^https:\/\/github\.com\//.test(b.url || '') || (b.url && fs.existsSync(b.url))) hooks.openUrl?.(b.url); return json(res, 200, { ok: true });
        case '/api/toggle-widget': hooks.toggleWidget?.(); return json(res, 200, { ok: true });
        case '/api/config': {
          const allowed = {};
          if (b.workMinutes) allowed.schedule = { workMinutes: Math.max(5, Math.min(120, +b.workMinutes)) };
          if (typeof b.useBrowser === 'boolean') allowed.assets = { useBrowser: b.useBrowser };
          if (Array.isArray(b.interests)) allowed.interests = b.interests.map(String).slice(0, 12);
          config.update(allowed); engine.broadcast(); return json(res, 200, { ok: true });
        }
      }
      return json(res, 404, { error: 'unknown' });
    }

    // static UI
    let f = p === '/' ? '/dashboard.html' : p === '/widget' ? '/widget.html' : p;
    const fp = path.normalize(path.join(UI, f));
    if (!fp.startsWith(UI)) { res.writeHead(403); return res.end(); }
    fs.readFile(fp, (err, data) => {
      if (err) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(fp)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  });

  const port = config.get().port;
  server.listen(port, '127.0.0.1', () => engine.log(`Dashboard: http://127.0.0.1:${port}`, 'info'));
  server.on('error', (e) => engine.log('Server error: ' + e.message, 'error'));
  return server;
}

module.exports = { startServer };
