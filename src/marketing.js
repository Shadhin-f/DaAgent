// DaAgent marketing extension: researches where each shipped project's audience is, drafts native posts,
// and — only after the owner approves each one — publishes them from the owner's logged-in browser.
const fs = require('fs');
const path = require('path');
const config = require('./config');
const store = require('./store');
const git = require('./git');
const MP = require('./mk-prompts');
const { LimitError, BudgetStop } = require('./pipeline');
const { decideScout } = require('./viral');

const MIN = 60_000, DAY = 24 * 60 * MIN;
const CARD_DIR = path.join(config.DATA, 'marketing');
fs.mkdirSync(CARD_DIR, { recursive: true });

const DEFAULT = { campaigns: {}, posts: [], sessions: [] };
const dayStart = (t) => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
const uid = () => Math.random().toString(36).slice(2, 10);

function postedToday(ms, now, platform) {
  const d0 = dayStart(now);
  return ms.posts.filter(p => p.status === 'posted' && p.postedAt >= d0 && (!platform || p.platform === platform)).length;
}
function canPost(ms, cfg, post, now) {
  const m = cfg.marketing;
  if (post.kind === 'edit' || post.kind === 'delete') return true;   // changes to your own posts don't count as new posts
  if (postedToday(ms, now) >= m.maxPostsPerDay) return false;
  const lim = post.kind === 'reply' ? m.maxRepliesPerDay : (m.perPlatformPerDay[post.platform] ?? 1);
  const d0 = dayStart(now);
  const n = ms.posts.filter(p => p.status === 'posted' && p.postedAt >= d0 && p.platform === post.platform && (p.kind === 'reply') === (post.kind === 'reply')).length;
  return n < lim;
}

/** Pure: should a marketing session start now? */
function decideMarketing({ now, cfg, ms, registry, limits, busy, paused, lastUserTs }) {
  const m = cfg.marketing, s = cfg.schedule;
  if (!m.enabled) return { action: 'wait', reason: 'Marketing is off' };
  if (paused) return { action: 'wait', reason: 'Paused by you' };
  if (limits && limits.status === 'rejected' && limits.fiveHourResetsAt > now) return { action: 'wait', reason: 'Claude usage limit reached', nextAt: limits.fiveHourResetsAt };
  // you approved it -> publish right away (small, browser-only job; runs even during a build session)
  const browserDown = (ms.browserDownUntil || 0) > now;   // Brave/extension wasn't reachable: retry later, don't burn posts
  const ready = browserDown ? [] : ms.posts.filter(p => p.status === 'approved' && canPost(ms, cfg, p, now));
  if (m.postWhenApproved && ready.length) return { action: 'run', kind: 'publish', reason: `Publishing ${ready.length} approved post${ready.length > 1 ? 's' : ''}`, deadline: now + Math.min(30, 8 + 6 * ready.length) * MIN };
  if (busy) return { action: 'wait', reason: 'A build session is running' };
  if (limits) {
    if (limits.sevenDay != null && limits.sevenDay >= s.weeklyCap) return { action: 'wait', reason: 'Weekly quota protection' };
    if (limits.fiveHour != null && limits.fiveHour >= s.fiveHourCapToStart && limits.fiveHourResetsAt > now) return { action: 'wait', reason: 'This 5h window is nearly used — leaving it to you', nextAt: limits.fiveHourResetsAt };
  }
  if (s.deferWhileUserActive && lastUserTs && now - lastUserTs < s.userActiveMinutes * MIN)
    return { action: 'wait', reason: 'You are using Claude right now', nextAt: lastUserTs + s.userActiveMinutes * MIN };

  const d = new Date(now);
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), m.startHour, m.startMinute || 0).getTime();
  const doneToday = ms.sessions.some(x => x.kind === 'daily' && x.start >= dayStart(now));
  const promotable = (registry || []).some(r => r.repoUrl && r.status === 'shipped');
  if (promotable && !doneToday && now >= start) return { action: 'run', kind: 'daily', reason: 'Daily marketing hour', deadline: now + m.minutes * MIN };
  if (!promotable) return { action: 'wait', reason: 'Nothing shipped yet to promote' };
  return { action: 'wait', reason: doneToday ? 'Today\'s marketing hour is done' : 'Daily marketing hour later today', nextAt: doneToday ? start + DAY : start };
}

function socialCard(p) {
  const e = (s) => String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const words = String(p.tagline || '').split(/\s+/), lines = [''];
  for (const w of words) { if ((lines.at(-1) + ' ' + w).trim().length > 44) lines.push(w); else lines[lines.length - 1] = (lines.at(-1) + ' ' + w).trim(); }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#05070f"/><stop offset="1" stop-color="#140a26"/></linearGradient>
<linearGradient id="t" x1="0" x2="1"><stop offset="0" stop-color="#00e5ff"/><stop offset="1" stop-color="#ff2bd6"/></linearGradient>
<pattern id="grid" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M40 0H0V40" fill="none" stroke="#00e5ff" stroke-opacity=".07"/></pattern></defs>
<rect width="1200" height="630" fill="url(#g)"/><rect width="1200" height="630" fill="url(#grid)"/>
<circle cx="1040" cy="120" r="260" fill="#ff2bd6" opacity=".10"/><circle cx="160" cy="560" r="240" fill="#00e5ff" opacity=".08"/>
<rect x="80" y="96" width="120" height="8" rx="4" fill="url(#t)"/>
<text x="80" y="230" font-family="Segoe UI, Inter, Arial, sans-serif" font-size="96" font-weight="800" fill="url(#t)">${e(p.name)}</text>
${lines.slice(0, 3).map((l, i) => `<text x="80" y="${310 + i * 56}" font-family="Segoe UI, Inter, Arial, sans-serif" font-size="42" fill="#e8f6ff">${e(l)}</text>`).join('\n')}
<text x="80" y="560" font-family="Consolas, monospace" font-size="28" fill="#7fa3c0">${e(String(p.repoUrl || '').replace('https://', ''))}</text>
<text x="1120" y="560" text-anchor="end" font-family="Segoe UI, Arial, sans-serif" font-size="26" fill="#b6ff3b">★ open source</text>
</svg>`;
}

class Marketer {
  constructor(engine) {
    this.engine = engine;
    this.ms = { ...structuredClone(DEFAULT), ...store.load('marketing', {}) };
    this.run = null; this.decision = null;
    for (const p of this.ms.posts) if (p.status === 'posting') p.status = 'approved';   // crashed mid-post
    this.ms.blockedPlatforms ||= { reddit: 'reddit.com' };   // Claude in Chrome refuses these sites -> you post them with one tap
    for (const p of this.ms.posts) {
      if (p.status === 'blocked' && /log ?in|logged/i.test(p.note || '')) { p.status = 'login'; p.note = `Log in to ${p.platform} in Brave, then press RETRY.`; }
      if (/Waiting for Brave/.test(p.note || '')) p.note = '';
    }
    this.ms.browserDownUntil = 0;
  }
  save() { clearTimeout(this._t); this._t = setTimeout(() => store.save('marketing', this.ms), 300); }
  log(t, l = 'info', x) { this.engine.log(t, l, x); }

  decide(now, ctx) {
    const cfg = config.get();
    this.decision = decideMarketing({ now, cfg, ms: this.ms, registry: this.engine.registry, ...ctx });
    if (this.decision.action !== 'run') {   // daily virality research is independent of the marketing switch and runs before the marketing hour
      const sd = decideScout({ now, cfg, state: { sessions: this.ms.sessions.filter(x => x.kind === 'scout') }, ...ctx });
      if (sd.action === 'run') this.decision = sd;
    }
    return this.decision;
  }

  projectInfo(r) {
    let readme = '';
    try { readme = fs.readFileSync(path.join(r.dir, 'README.md'), 'utf8').replace(/^.*Built autonomously by DaAgent.*$/gmi, ''); } catch { }
    return { id: r.id, name: r.name, slug: r.slug, tagline: r.tagline, pitch: r.pitch, repoUrl: r.repoUrl, run: r.run, dir: r.dir, readme };
  }
  pickProject() {
    const shipped = this.engine.registry.filter(r => r.repoUrl && r.status === 'shipped');
    const last = (r) => this.ms.campaigns[r.id]?.lastSessionAt || 0;
    return shipped.sort((a, b) => last(a) - last(b))[0];
  }
  campaign(r) { return this.ms.campaigns[r.id] ||= { id: r.id, name: r.name, slug: r.slug, repoUrl: r.repoUrl, channels: [], stats: [], createdAt: Date.now() }; }

  async call(run, opts) {
    return this.engine.pipeline.call(null, run, { system: MP.MK_SYSTEM, cwd: path.join(config.WORKSPACE, '_lab'), ...opts });
  }

  // ---------- session
  async session(kind, deadline, reason) {
    if (this.run || (this.engine.run && kind !== 'publish')) return;
    const cfg = config.get();
    const solo = !this.engine.run;            // publishing alongside a build: leave the build's status alone
    fs.mkdirSync(path.join(config.WORKSPACE, '_lab'), { recursive: true });
    const run = this.run = { id: uid(), kind, start: Date.now(), deadline, hardDeadline: deadline + 3 * MIN, calls: 0, posted: 0, drafted: 0, reason };
    if (solo) { this.engine.state.status = 'marketing'; this.engine.emit('working', true); }
    this.log(`📣 Marketing session (${kind}) — ${reason}, until ${new Date(deadline).toLocaleTimeString()}`, 'notify');
    this.engine.broadcast();
    let end = 'done';
    try {
      if (kind === 'scout') {
        await this.engine.scout.run(run, (o) => this.call(run, o), () => this.left(run));
      } else if (kind === 'daily') {
        await this.refreshStats().catch(() => { });
        const r = this.pickProject();
        if (r) {
          const p = this.projectInfo(r), camp = this.campaign(r);
          camp.lastSessionAt = Date.now(); this.save();
          if (!camp.researchedAt || Date.now() - camp.researchedAt > cfg.marketing.researchDays * DAY) await this.research(p, camp, run);
          this.ensureCard(p, camp);
          const open = this.ms.posts.filter(x => x.projectId === r.id && (x.status === 'draft' || x.status === 'approved')).length;
          if (open < 3 && this.left(run) > 8 * MIN) await this.kit(p, camp, run, cfg.marketing.draftsPerSession);
        }
        if (this.left(run) > 10 * MIN) await this.checkReplies(run);
      }
      await this.publishApproved(run);
    } catch (e) {
      if (e instanceof LimitError) { end = 'usage limit'; if (e.limits) this.engine.setLimits(e.limits); }
      else if (e instanceof BudgetStop) end = this.engine.stopRequested ? 'stopped by owner' : 'time budget';
      else { end = 'error: ' + e.message; this.log(e.stack || e.message, 'error'); }
    } finally {
      run.end = Date.now(); run.endReason = end;
      this.ms.sessions.push({ kind, start: run.start, end: run.end, posted: run.posted, drafted: run.drafted, endReason: end });
      if (this.ms.sessions.length > 200) this.ms.sessions.shift();
      this.run = null;
      if (!this.engine.run) {
        this.engine.activity = null; this.engine.stopRequested = false;
        this.engine.state.status = this.engine.state.paused ? 'paused' : 'waiting'; this.engine.emit('working', false);
      }
      store.save('marketing', this.ms);
      if (kind === 'scout') this.log(`🔭 Virality research done · ${end}`, 'notify');
      if (kind === 'daily' || run.posted) this.log(`📣 Marketing session done — ${run.drafted} drafts, ${run.posted} published · ${end}`, 'notify');
      this.engine.broadcast();
      setTimeout(() => this.engine.tick(), 2000);
    }
  }
  left(run) { return run.deadline - Date.now(); }

  async research(p, camp, run) {
    const r = await this.call(run, { label: `Market research for ${p.name}`, model: 'sonnet', tools: 'web', schema: MP.S.research, effort: 'medium', timeoutMs: 12 * MIN, prompt: MP.research(p, config.get(), this.engine.scout?.platformHint()) });
    const o = r.structured;
    if (!o) return;
    Object.assign(camp, { positioning: o.positioning, keywords: o.keywords || [], channels: (o.channels || []).slice(0, 20), researchedAt: Date.now() });
    this.save(); this.engine.broadcast();
    const top = camp.channels.filter(c => c.self_promo !== 'not_allowed').sort((a, b) => b.fit - a.fit).slice(0, 4).map(c => c.target).join(', ');
    this.log(`🎯 ${p.name}: ${o.positioning?.one_liner || ''} · best channels: ${top}`, 'result');
  }

  usedChannels(projectId) {
    return new Set(this.ms.posts.filter(x => x.projectId === projectId && x.kind !== 'reply' && x.status !== 'skipped').map(x => `${x.platform}|${x.target}`.toLowerCase()));
  }

  async kit(p, camp, run, n) {
    const cfg = config.get();
    const r = await this.call(run, { label: `Writing launch posts for ${p.name}`, model: 'opus', tools: 'none', schema: MP.S.kit, effort: 'medium', timeoutMs: 10 * MIN,
      prompt: MP.kit(p, camp, this.usedChannels(p.id), cfg, n, (pl) => this.engine.scout?.boost(pl) || 0) });
    const used = this.usedChannels(p.id);
    const posts = (r.structured?.posts || []).filter(x => cfg.marketing.platforms.includes(x.platform) && !used.has(`${x.platform}|${x.target}`.toLowerCase())).slice(0, n);
    for (const x of posts) {
      this.ms.posts.push({ id: uid(), projectId: p.id, project: p.name, kind: 'post', platform: x.platform, target: x.target, title: x.title || '', body: x.body,
        link: x.link || p.repoUrl, image: x.needs_image && camp.card ? camp.card : null, why: x.why || '', status: 'draft', createdAt: Date.now() });
    }
    run.drafted += posts.length; this.save(); this.engine.broadcast();
    if (posts.length) this.notifyDrafts(`${posts.length} new post${posts.length > 1 ? 's' : ''} for ${p.name}`, posts.map(x => `${x.platform} · ${x.target}`).join('\n'));
  }

  notifyDrafts(title, body) {
    this.engine.notify(`📣 ${title} — approve to publish`, body);
    require('./remote').push(`📣 ${title}`, `${body}\nTap to review & approve.`, { priority: 4, route: 'promote', tags: ['loudspeaker'] });
  }

  ensureCard(p, camp) {
    const base = path.join(CARD_DIR, `${p.slug || p.id}-card`);
    if (camp.card && fs.existsSync(camp.card)) return;
    fs.writeFileSync(base + '.svg', socialCard(p));
    camp.cardSvg = base + '.svg';
    const render = this.engine.renderPng;
    if (render) render(fs.readFileSync(base + '.svg', 'utf8'), base + '.png', 1200, 630).then(ok => { if (ok) { camp.card = base + '.png'; this.save(); this.engine.broadcast(); } }).catch(() => { });
    this.save();
  }

  async publishApproved(run) {
    const cfg = config.get();
    for (;;) {
      const post = this.ms.posts.find(x => x.status === 'approved' && canPost(this.ms, cfg, x, Date.now()));
      if (!post || this.left(run) < 4 * MIN || this.engine.stopRequested) return;
      if (this.ms.blockedPlatforms[post.platform]) {          // known: the browser extension won't open this site
        this.handToOwner(post, this.ms.blockedPlatforms[post.platform]); continue;
      }
      post.status = 'posting'; this.engine.broadcast();
      const img = post.image && fs.existsSync(post.image) ? post.image : null;
      let r;
      try {
        r = await this.call(run, { label: `Publishing to ${post.platform} · ${post.target}`, model: 'sonnet', tools: 'none', chrome: true, schema: MP.S.post, timeoutMs: 9 * MIN, prompt: MP.publish(post, img) });
      } catch (e) { post.status = 'approved'; this.save(); throw e; }
      const o = r.structured || { status: 'failed', reason: /connect|extension/i.test(r.error || '') ? 'browser_unavailable' : 'error', note: r.error || 'no result' };
      const reason = o.reason || (o.status === 'posted' ? 'ok' : 'error');
      if (o.status !== 'posted' && reason === 'site_blocked') {
        const dom = (/([a-z0-9-]+\.(?:com|org|io|to|net|social|app))/i.exec(o.note || '') || [])[1] || post.platform;
        this.ms.blockedPlatforms[post.platform] = dom;
        this.log(`📣 ${post.platform}: the browser extension blocks ${dom} — handed to you to post with one tap`, 'warn');
        this.handToOwner(post, dom); continue;
      }
      if (o.status !== 'posted' && reason === 'login_required') {
        post.status = 'login'; post.note = `Log in to ${post.platform} in Brave, then press RETRY.`;
        this.log(`📣 ${post.platform}: not logged in — log in once in Brave, then RETRY`, 'warn');
        this.engine.notify(`🔑 Log in to ${post.platform} in Brave`, `Your ${post.platform} post is ready, but Brave isn't logged in there. Log in once, then tap RETRY in Marketing.`);
        this.save(); this.engine.broadcast(); continue;
      }
      if (o.status !== 'posted' && reason === 'browser_unavailable') {
        // the browser wasn't available (closed, asleep, extension off): keep the post approved and retry in 30 min
        post.status = 'approved'; post.note = 'Waiting for Brave with the Claude extension — will retry';
        this.ms.browserDownUntil = Date.now() + 30 * MIN; this.save(); this.engine.broadcast();
        if (Date.now() - (this.ms.browserWarnedAt || 0) > 6 * 60 * MIN) {
          this.ms.browserWarnedAt = Date.now();
          this.engine.notify('🌐 Open Brave to publish your posts', 'Approved posts are waiting, but the Claude in Chrome extension in Brave is not reachable. Open Brave (extension on) — DaAgent retries every 30 min.');
        } else this.log('🌐 Brave/Claude extension not reachable — approved posts will retry in 30 min', 'warn');
        return;
      }
      post.status = o.status === 'posted' ? 'posted' : (o.status === 'blocked' || reason === 'rules_forbid') ? 'blocked' : 'failed';
      post.note = o.note || ''; post.url = o.url || '';
      if (post.status === 'posted' && (post.kind === 'edit' || post.kind === 'delete')) {
        post.postedAt = Date.now();
        const orig = this.ms.posts.find(x => x.id === post.parentId);
        if (orig && post.kind === 'edit') { orig.title = post.title; orig.body = post.body; orig.editedAt = Date.now(); }
        if (orig && post.kind === 'delete') { orig.status = 'removed'; orig.removedAt = Date.now(); }
        this.engine.notify(`✏️ ${post.kind === 'edit' ? 'Updated' : 'Deleted'} your ${post.platform} post`, `${post.project} · ${post.target}`, post.parentUrl);
      } else if (post.status === 'posted') {
        post.postedAt = Date.now(); run.posted++;
        this.engine.notify(`✅ Published on ${post.platform}`, `${post.project} · ${post.target}\n${post.url || ''}`, post.url);
      } else this.log(`📣 ${post.platform} · ${post.target}: ${post.status} — ${post.note}`, 'warn');
      this.save(); this.engine.broadcast();
    }
  }

  handToOwner(post, dom) {
    post.status = 'manual';
    post.note = post.kind === 'edit' || post.kind === 'delete'
      ? `Claude in Chrome doesn't allow ${dom}. Tap OPEN & POST to open your post, ${post.kind === 'edit' ? 'paste the copied text into Edit' : 'delete it'}, then I POSTED IT.`
      : `Claude in Chrome doesn't allow ${dom}. Tap OPEN & POST (text is pre-filled or copied), publish, then I POSTED IT.`;
    this.save(); this.engine.broadcast();
    require('./remote').push(`📣 Post on ${post.platform} yourself`, `${post.project} · ${post.target}: the browser agent can't open this site. Marketing → OPEN & POST.`, { priority: 3, route: 'promote' });
  }

  async checkReplies(run) {
    const cfg = config.get();
    const due = this.ms.posts.filter(x => x.status === 'posted' && x.kind !== 'reply' && x.url && Date.now() - x.postedAt < 10 * DAY && Date.now() - (x.checkedAt || 0) > 20 * 60 * MIN)
      .sort((a, b) => (a.checkedAt || 0) - (b.checkedAt || 0)).slice(0, 3);
    let made = 0;
    for (const post of due) {
      if (this.left(run) < 8 * MIN) break;
      const r = await this.call(run, { label: `Reading replies on ${post.platform} · ${post.target}`, model: 'sonnet', tools: 'none', chrome: true, schema: MP.S.replies, timeoutMs: 7 * MIN, prompt: MP.checkReplies(post, cfg) });
      post.checkedAt = Date.now(); post.seen = post.seen || [];
      for (const c of (r.structured?.replies || []).slice(0, 5)) {
        if (post.seen.includes(c.comment_url + '|' + c.author)) continue;
        post.seen.push(c.comment_url + '|' + c.author);
        this.ms.posts.push({ id: uid(), projectId: post.projectId, project: post.project, kind: 'reply', platform: post.platform, target: post.target, parentUrl: c.comment_url || post.url,
          inReplyTo: { author: c.author, comment: c.comment }, title: '', body: c.reply, status: 'draft', createdAt: Date.now() });
        made++;
      }
      this.save();
    }
    if (made) this.notifyDrafts(`${made} repl${made > 1 ? 'ies' : 'y'} to answer`, 'People commented on your posts.');
  }

  async refreshStats() {
    const today = dayStart(Date.now());
    for (const camp of Object.values(this.ms.campaigns)) {
      if (camp.stats.at(-1)?.t >= today) continue;
      const m = /github\.com\/([^/]+)\/([^/#?]+)/.exec(camp.repoUrl || ''); if (!m) continue;
      const repo = await git.gh(['api', `repos/${m[1]}/${m[2]}`, '--jq', '[.stargazers_count,.forks_count,.watchers_count]']);
      const views = await git.gh(['api', `repos/${m[1]}/${m[2]}/traffic/views`, '--jq', '[.count,.uniques]']);
      try {
        const [stars, forks] = JSON.parse(repo.out); const [v, u] = views.ok ? JSON.parse(views.out) : [null, null];
        camp.stats.push({ t: Date.now(), stars, forks, views: v, uniques: u }); camp.stats = camp.stats.slice(-90);
      } catch { }
    }
    this.save();
  }

  // ---------- owner actions
  approve(id, edit = {}) {
    const p = this.ms.posts.find(x => x.id === id); if (!p || !['draft', 'failed', 'blocked', 'login', 'manual'].includes(p.status)) return false;
    if (p.status === 'manual') delete this.ms.blockedPlatforms[p.platform];   // explicit retry: let the agent try that site again
    if (typeof edit.title === 'string') p.title = edit.title.slice(0, 300);
    if (typeof edit.body === 'string' && edit.body.trim()) p.body = edit.body.slice(0, 40000);
    p.status = 'approved'; p.approvedAt = Date.now(); p.note = p.flair ? `Pick flair “${p.flair}” when posting.` : ''; this.ms.browserDownUntil = 0;   // owner is around: try right away
    this.log(`👍 Approved ${p.kind} for ${p.platform} · ${p.target}`, 'info');
    this.save(); this.engine.broadcast(); setTimeout(() => this.engine.tick(), 500);
    return true;
  }
  skip(id) {
    const p = this.ms.posts.find(x => x.id === id); if (!p || p.status === 'posted' || p.status === 'posting') return false;
    p.status = 'skipped'; this.save(); this.engine.broadcast(); return true;
  }
  edit(id, edit = {}) {
    const p = this.ms.posts.find(x => x.id === id); if (!p || !['draft', 'approved', 'failed', 'blocked', 'login', 'manual'].includes(p.status)) return false;
    if (typeof edit.title === 'string') p.title = edit.title.slice(0, 300);
    if (typeof edit.body === 'string' && edit.body.trim()) p.body = edit.body.slice(0, 40000);
    this.save(); this.engine.broadcast(); return true;
  }
  markPosted(id, url) {
    const p = this.ms.posts.find(x => x.id === id); if (!p || ['posted', 'posting', 'skipped'].includes(p.status)) return false;
    p.status = 'posted'; p.postedAt = Date.now(); p.manual = true; p.note = '';
    const orig = p.parentId && this.ms.posts.find(x => x.id === p.parentId);
    if (orig && p.kind === 'edit') { orig.title = p.title; orig.body = p.body; orig.editedAt = Date.now(); }
    if (orig && p.kind === 'delete') { orig.status = 'removed'; orig.removedAt = Date.now(); }
    if (/^https?:\/\/\S+$/i.test(String(url || '').trim())) p.url = String(url).trim().slice(0, 500);
    this.log(`✅ You published on ${p.platform} · ${p.target}`, 'result');
    this.save(); this.engine.broadcast(); return true;
  }
  forget(projectId) { const c = this.ms.campaigns[projectId]; if (c) { c.researchedAt = 0; this.save(); } }

  snapshot() {
    const cfg = config.get().marketing;
    const order = { approved: 0, posting: 0, manual: 1, login: 1, draft: 1, failed: 2, blocked: 2, posted: 3, removed: 3, skipped: 4 };
    const posts = this.ms.posts.filter(p => p.status !== 'skipped' || Date.now() - p.createdAt < 2 * DAY)
      .sort((a, b) => order[a.status] - order[b.status] || (b.postedAt || b.createdAt) - (a.postedAt || a.createdAt)).slice(0, 60)
      .map(({ seen, ...p }) => ({ ...p, image: p.image ? path.basename(p.image) : null }));
    return {
      config: { enabled: cfg.enabled, startHour: cfg.startHour, minutes: cfg.minutes, postWhenApproved: cfg.postWhenApproved, maxPostsPerDay: cfg.maxPostsPerDay, platforms: cfg.platforms },
      decision: this.decision, run: this.run, postedToday: postedToday(this.ms, Date.now()),
      campaigns: Object.values(this.ms.campaigns).map(c => ({ id: c.id, name: c.name, repoUrl: c.repoUrl, positioning: c.positioning, researchedAt: c.researchedAt,
        card: c.card ? path.basename(c.card) : c.cardSvg ? path.basename(c.cardSvg) : null,
        channels: (c.channels || []).filter(x => x.self_promo !== 'not_allowed').sort((a, b) => b.fit - a.fit).slice(0, 10), stats: c.stats.slice(-30),
        posted: this.ms.posts.filter(p => p.projectId === c.id && p.status === 'posted').length })),
      blocked: this.ms.blockedPlatforms,
      posts, counts: Object.fromEntries(['draft', 'approved', 'posted', 'failed', 'login', 'manual'].map(s => [s, this.ms.posts.filter(p => p.status === s).length]))
    };
  }
}

module.exports = { Marketer, decideMarketing, canPost, socialCard, CARD_DIR };
