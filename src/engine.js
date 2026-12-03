// DaAgent engine: owns state, runs the scheduler tick, executes work sessions and broadcasts events.
const EventEmitter = require('events');
const config = require('./config');
const store = require('./store');
const git = require('./git');
const { notify } = require('./notify');
const { WindowTracker, refineWithLimits } = require('./windows');
const { decide, normalizeSlots } = require('./scheduler');
const { Pipeline, LimitError, BudgetStop, PHASES } = require('./pipeline');
const { STAGE_MODEL } = require('./router');
const remote = require('./remote');
const { Tunnel } = require('./tunnel');
const { killAll } = require('./claude');
const { Marketer } = require('./marketing');
const { Scout } = require('./viral');
const { Commander } = require('./command');
const { SelfImprover } = require('./self');

const MIN = 60_000;

// UI build stamp: open dashboards/phones reload themselves when the UI files change (no stale windows after updates)
const UI_DIR = require('path').join(config.ROOT, 'ui');
let uiStamp = { t: 0, v: '' };
function uiVersion() {
  if (Date.now() - uiStamp.t < 10_000) return uiStamp.v;
  let m = 0;
  try { for (const f of require('fs').readdirSync(UI_DIR)) m = Math.max(m, require('fs').statSync(require('path').join(UI_DIR, f)).mtimeMs); } catch { }
  uiStamp = { t: Date.now(), v: String(Math.round(m)) };
  return uiStamp.v;
}

// "cd x && npm test | tail" -> ['npm','tail']; used for "Always allow" rules on Bash commands
function commandWords(cmd = '') {
  return [...new Set(String(cmd).split(/&&|\|\||;|\|/).map(s => s.trim().split(/\s+/)[0]).filter(w => w && w !== 'cd'))];
}
function permKeys(tool, input = {}) {
  if (tool === 'Bash' || tool === 'PowerShell') return commandWords(input.command).map(w => `${tool}:${w}`);
  return [tool];
}
function permSummary(tool, input = {}) {
  return String(input.command || input.file_path || input.url || input.pattern || input.query || JSON.stringify(input)).slice(0, 600);
}

const DEFAULT_STATE = {
  status: 'idle', paused: false, current: null, runs: [], limits: null, trends: null, inbox: [],
  usage: { opus: { input: 0, output: 0, cache: 0, cost: 0, calls: 0 }, sonnet: { input: 0, output: 0, cache: 0, cost: 0, calls: 0 }, haiku: { input: 0, output: 0, cache: 0, cost: 0, calls: 0 } },
  series: [], github: null, notifications: []
};

class Engine extends EventEmitter {
  constructor() {
    super();
    this.state = { ...structuredClone(DEFAULT_STATE), ...store.load('state', {}) };
    this.registry = store.load('registry', []);
    this.tracker = new WindowTracker();
    this.pipeline = new Pipeline(this);
    this.logs = [];
    this.activity = null;
    this.run = null;
    this.window = null;
    this.decision = null;
    this.perms = new Map();
    this.tunnel = new Tunnel(this);
    this.scout = new Scout(this);
    this.marketer = new Marketer(this);
    this.commander = new Commander(this);
    this.self = new SelfImprover(this);
    this.launchInfo = null;   // how to start DaAgent again (set by the Electron shell / daemon) — used by self-updates
    this.quitApp = null;
    this.renderPng = null;   // set by the Electron shell (offscreen render of social cards)
    this.state.status = this.state.paused ? 'paused' : 'idle';
    if (this.state.runs.length && !this.state.runs.at(-1).end) this.state.runs.at(-1).end = Date.now(); // crashed run
  }

  // ---------- infra
  save() { clearTimeout(this._saveT); this._saveT = setTimeout(() => store.save('state', this.state), 400); }
  event(type, data = {}) { this.emit('event', { type, t: Date.now(), ...data }); }
  log(text, level = 'info', extra = {}) {
    const e = { t: Date.now(), level, text: String(text), ...extra };
    this.logs.push(e); if (this.logs.length > 400) this.logs.shift();
    store.appendLog(`${new Date(e.t).toISOString()} [${level}] ${e.text}`);
    this.event('log', e);
  }
  agentEvent(ev) {
    if (ev.kind === 'tool' || ev.kind === 'text' || ev.kind === 'warn') this.log(ev.text, ev.kind === 'warn' ? 'warn' : ev.kind, { model: ev.model });
  }
  setActivity(a) { this.activity = a; this.broadcast(); }
  setLimits(l) {
    this.state.limits = l;
    // the run's deadline may have been based on the transcript *estimate*; re-anchor it on the real reset time
    const r = this.run;
    if (r && l.fiveHourResetsAt > Date.now()) {
      const cfg = config.get();
      const winStart = l.fiveHourResetsAt - cfg.schedule.windowHours * 60 * MIN;
      const want = r.slot ? Math.min(winStart + r.slot[1] * MIN, l.fiveHourResetsAt - 2 * MIN)
        : Math.min(r.start + cfg.schedule.workMinutes * MIN, l.fiveHourResetsAt - 2 * MIN);
      if (Math.abs(want - r.deadline) > MIN) {
        r.deadline = want; r.hardDeadline = want + cfg.schedule.graceMinutes * MIN;
        this.log(`Session budget re-synced to real window: until ${new Date(want).toLocaleTimeString()}`, 'info');
      }
    }
    this.save(); this.broadcast();
  }
  addUsage(u = {}, cost = 0) {
    for (const [tier, v] of Object.entries(u)) {
      const t = this.state.usage[tier] || (this.state.usage[tier] = { input: 0, output: 0, cache: 0, cost: 0, calls: 0 });
      for (const k of Object.keys(v)) t[k] = (t[k] || 0) + v[k];
    }
    if (this.run) this.run.cost = (this.run.cost || 0) + cost;
    this.save();
  }
  series(p) {
    const s = this.state.series;
    s.push({ t: Date.now(), pct: p.progress, slug: p.slug || p.id, done: p.tasks.filter(t => t.status === 'done').length, total: p.tasks.length });
    if (s.length > 600) s.splice(0, s.length - 600);
    this.save(); this.broadcast();
  }
  notify(title, body, url) {
    this.state.notifications.unshift({ t: Date.now(), title, body, url });
    this.state.notifications = this.state.notifications.slice(0, 40);
    this.log(`${title} — ${body.split('\n')[0]}`, 'notify');
    if (config.get().notify) notify(title, body, url);
    const route = /ready to test|shipped/i.test(title) ? 'projects' : '';
    remote.push(title, body, { priority: /ready to test/i.test(title) ? 4 : 3, route });
    this.save();
  }

  // ---------- remote: permissions requested by agents (approvalMode 'remote')
  requestPermission({ tool, input, label, model, cwd }) {
    const keys = permKeys(tool, input);
    const allow = remote.state.alwaysAllow || [];
    if (keys.length && keys.every(k => allow.includes(k))) {
      this.log(`✓ auto-allowed (always rule): ${tool} · ${permSummary(tool, input).slice(0, 100)}`, 'info');
      return Promise.resolve({ behavior: 'allow' });
    }
    if (this.stopRequested) return Promise.resolve({ behavior: 'deny', message: 'DaAgent is stopping this session.' });
    const id = Math.random().toString(36).slice(2, 10);
    const timeoutMin = config.get().remote.permissionTimeoutMinutes;
    return new Promise((resolve) => {
      const p = { id, tool, summary: permSummary(tool, input), keys, label, model, project: this.state.current?.name, t: Date.now(), expiresAt: Date.now() + timeoutMin * MIN };
      p.timer = setTimeout(() => this.decidePermission(id, 'deny', false, `The owner did not answer within ${timeoutMin} minutes. Find an approach that avoids this action.`), timeoutMin * MIN);
      p.resolve = resolve;
      this.perms.set(id, p);
      this.log(`⚠ Approval needed: ${tool} · ${p.summary.slice(0, 120)}`, 'warn', { model });
      remote.push(`🔐 Approve ${tool}?`, `${p.project || ''} · ${label || ''}\n${p.summary.slice(0, 300)}`, { priority: 5, tags: ['lock'], route: 'approvals' });
      if (config.get().notify) notify(`🔐 DaAgent needs approval: ${tool}`, p.summary.slice(0, 200));
      this.broadcast();
    });
  }
  decidePermission(id, decision, always = false, message) {
    const p = this.perms.get(id);
    if (!p) return false;
    clearTimeout(p.timer); this.perms.delete(id);
    if (decision === 'allow' && always) {
      remote.state.alwaysAllow = [...new Set([...(remote.state.alwaysAllow || []), ...p.keys])]; remote.save();
    }
    p.resolve(decision === 'allow' ? { behavior: 'allow' } : { behavior: 'deny', message: message || 'Denied by the owner. Choose a different approach.' });
    this.log(`${decision === 'allow' ? '✓ Allowed' : '✗ Denied'}${always ? ' (always)' : ''}: ${p.tool} · ${p.summary.slice(0, 100)}`, decision === 'allow' ? 'result' : 'warn');
    this.broadcast();
    return true;
  }
  clearAlwaysAllow(key) { remote.state.alwaysAllow = key ? remote.state.alwaysAllow.filter(k => k !== key) : []; remote.save(); this.broadcast(); }

  // ---------- remote: owner directives steer the agents mid-project
  addDirective(text) {
    text = String(text || '').trim().slice(0, 500);
    if (!text) return;
    const p = this.state.current;
    if (p && p.slug) {
      (p.directives = p.directives || []).push({ t: Date.now(), text });
      this.pipeline.note(p, `OWNER: ${text}`);
      if (p.awaitingOwner) { p.awaitingOwner = false; p.blocked = null; p.reviewRound = Math.max(0, (p.reviewRound || 0) - 2); p.gateRounds = 0; }   // your direction gives it fresh rounds
      this.log(`📣 Directive for ${p.name}: ${text}`, 'notify');
    } else { this.addIdea(text); }
    this.save(); this.broadcast();
    if (!this.run && !this.marketer.run) setTimeout(() => this.tick(), 500);   // unblocked: use the current slot right away
  }

  /** Why a build session would only sit idle right now (the project waits for the owner), or null. */
  holdReason() {
    const p = this.state.current;
    return p?.awaitingOwner ? `${p.name} needs you: send a directive in Tell DaAgent (or shelve it) and it continues in your next slot` : null;
  }

  /** The owner changed the schedule: re-decide now, and move a running session's end to the new slots. */
  scheduleChanged() {
    const r = this.run;
    if (!r) { if (!this.marketer.run) this.tick(); else this.broadcast(); return; }
    const cfg = config.get(), s = cfg.schedule, now = Date.now(), w = this.window;
    if (r.mode !== 'slot' && !(s.mode === 'custom' && r.mode === 'last-hour')) return this.broadcast();   // manual / idle sessions keep their budget
    let deadline = r.deadline, slot = r.slot;
    if (s.mode === 'custom' && w?.start) {
      const end = w.end - 2 * MIN;
      const cur = normalizeSlots(s.slots, s.windowHours * 60).find(([a, b]) => now >= w.start + a * MIN - MIN && now < w.start + b * MIN);
      if (cur) { slot = cur; deadline = Math.min(w.start + cur[1] * MIN, end); }
      else { slot = undefined; deadline = now; }     // no slot covers now any more: finish the current step and stop
    } else if (s.mode === 'auto') { slot = undefined; deadline = Math.min(r.start + s.workMinutes * MIN, w?.end ? w.end - 2 * MIN : Infinity); }
    if (Math.abs(deadline - r.deadline) > 30_000 || String(slot) !== String(r.slot)) {
      r.deadline = deadline; r.hardDeadline = deadline + s.graceMinutes * MIN; r.slot = slot;
      this.log(deadline <= now ? 'Schedule changed: this session is outside your slots now, so it stops after the current step'
        : `Schedule changed: this session now runs until ${new Date(deadline).toLocaleTimeString()}`, 'info');
    }
    this.save(); this.broadcast();
  }

  marketNow() {
    if (this.run || this.marketer.run) return false;
    this.state.paused = false;
    this.marketer.session('daily', Date.now() + config.get().marketing.minutes * MIN, 'Started by you');
    return true;
  }
  abortRun() {
    if (!this.run && !this.marketer.run) return false;
    this.stopRequested = true;
    for (const id of [...this.perms.keys()]) this.decidePermission(id, 'deny', false, 'Session aborted by owner.');
    killAll();
    this.log('⏹ Session aborted by owner — work so far is committed', 'warn');
    return true;
  }

  onTunnel(url) {
    const prev = this.remoteUrl;
    this.remoteUrl = url;
    if (url && url !== prev) {
      remote.beacon(url);   // old launcher bookmarks follow it too
      if (url !== remote.state.lastUrl) {   // a permanent link is announced once, not after every restart
        this.log(`📱 Remote online${this.tunnel.static ? ' (permanent link)' : ''}: ${url}/m`, 'notify');
        if (remote.state.pairedAt) remote.push(this.tunnel.static ? '📱 DaAgent has a permanent link now' : '📱 DaAgent remote online',
          this.tunnel.static ? `${url}/m — open it once from the QR code on your PC, then add it to your home screen.` : 'Tap to open your remote control.', { priority: 2, tags: ['iphone'] });
        remote.state.lastUrl = url; remote.save();
      } else this.log(`📱 Remote online: ${url}/m`, 'info');
    }
    this.broadcast();
  }

  // PC woke from sleep (Electron powerMonitor, or a gap between scheduler ticks): the quick tunnel usually
  // dies while asleep, so verify it right away and get a fresh link published to the phone within seconds.
  onResume(src) {
    if (Date.now() - (this.lastResume || 0) < 60_000) return;
    this.lastResume = Date.now();
    this.log(`💤 PC woke up (${src}) — checking the phone link`, 'info');
    if (process.env.DAAGENT_NO_TUNNEL || !config.get().remote.enabled) return;
    setTimeout(async () => {
      if (!this.remoteUrl) { this.tunnel.restart(); return; }
      this.tunnelFails = 1; await this.checkTunnel();               // one more failure => restart
      if (this.tunnelFails === 0) remote.beacon(this.remoteUrl);   // still alive: refresh the beacon for the launcher
    }, 8_000);
  }

  async checkTunnel() {
    if (!this.remoteUrl) return;
    try {
      const r = await fetch(this.remoteUrl + '/healthz', { signal: AbortSignal.timeout(15_000) });
      this.tunnelFails = r.ok && (await r.text()) === 'daagent-ok' ? 0 : (this.tunnelFails || 0) + 1;
    } catch { this.tunnelFails = (this.tunnelFails || 0) + 1; }
    if (this.tunnelFails >= 2) {
      this.tunnelFails = 0;
      if (this.tunnel.static) {   // permanent link: re-apply the funnel (same address), at most every 10 min
        if (Date.now() - (this.lastLinkFix || 0) < 10 * MIN) return;
        this.lastLinkFix = Date.now(); this.log('Permanent phone link not answering — re-applying it', 'warn');
      } else this.log('Tunnel unreachable — reconnecting', 'warn');
      this.tunnel.restart();
    }
    else if (this.remoteUrl && Date.now() - (this.lastBeacon || 0) > 6 * 3600_000) { this.lastBeacon = Date.now(); remote.beacon(this.remoteUrl); }
  }
  upsertRegistry(p, status) {
    let r = this.registry.find(x => x.id === p.id);
    if (!r) { r = { id: p.id, createdAt: p.createdAt }; this.registry.push(r); }
    Object.assign(r, { slug: p.slug, name: p.name, tagline: p.idea?.tagline, pitch: p.idea?.pitch, tags: p.idea?.tags, category: p.idea?.category,
      repoUrl: p.repoUrl, dir: p.dir, progress: p.progress, run: p.plan?.run_command }, p.siteUrl ? { siteUrl: p.siteUrl } : {}, status ? { status } : {});
    if (status === 'shipped') r.shippedAt = Date.now();
    store.save('registry', this.registry);
  }

  // ---------- snapshot for UI
  snapshot() {
    const cfg = config.get();
    const p = this.state.current;
    return {
      now: Date.now(), ui: uiVersion(), status: this.state.status, paused: this.state.paused, decision: this.decision, window: this.window,
      limits: this.state.limits, activity: this.activity, usage: this.state.usage, github: this.state.github,
      run: this.run, runs: this.state.runs.slice(-30), trends: this.state.trends, inbox: this.state.inbox,
      series: this.state.series.slice(-300), registry: this.registry.slice().reverse(), notifications: this.state.notifications.slice(0, 15),
      phases: PHASES.slice(0, -1).map(ph => ({ id: ph, model: STAGE_MODEL[ph] })),
      project: p && { id: p.id, name: p.name, slug: p.slug, phase: p.phase, progress: p.progress, repoUrl: p.repoUrl, idea: p.idea,
        plan: p.plan && { summary: p.plan.summary, run_command: p.plan.run_command, test_command: p.plan.test_command },
        tasks: p.tasks.map(t => ({ id: t.id, title: t.title, kind: t.kind, status: t.status, difficulty: t.difficulty, attempts: t.attempts, model: t.model })),
        notes: p.notes.slice(-8), lastReview: p.lastReview, cost: p.cost, awaitingOwner: !!p.awaitingOwner, blocked: p.blocked || null, dir: p.dir, directives: (p.directives || []).slice(-10) },
      marketing: this.marketer.snapshot(), scout: this.scout.snapshot(),
      commands: this.commander.snapshot(), self: this.self.snapshot(),
      permissions: [...this.perms.values()].map(({ timer, resolve, ...x }) => x),
      remote: { url: this.remoteUrl || null, status: this.tunnel.status, provider: this.tunnel.provider, permanent: this.tunnel.static, setupUrl: this.tunnel.setupUrl, hint: this.tunnel.hint, paired: !!remote.state.pairedAt, ntfyTopic: remote.state.ntfyTopic,
        launcher: cfg.remote.useLauncher ? remote.launcherUrl() : null, alwaysAllow: remote.state.alwaysAllow || [], ntfy: cfg.remote.ntfy },
      config: { scheduleMode: cfg.schedule.mode, slots: normalizeSlots(cfg.schedule.slots, cfg.schedule.windowHours * 60), windowHours: cfg.schedule.windowHours,
        workMinutes: cfg.schedule.workMinutes, lastHourMinutes: cfg.schedule.lastHourMinutes, owner: cfg.github.owner, permissionMode: cfg.permissionMode,
        approvalMode: cfg.approvalMode, permissionTimeoutMinutes: cfg.remote.permissionTimeoutMinutes, useBrowser: cfg.assets.useBrowser, interests: cfg.interests,
        startWhenIdle: cfg.schedule.startWhenIdle, deferWhileUserActive: cfg.schedule.deferWhileUserActive, notify: cfg.notify }
    };
  }
  broadcast() { clearTimeout(this._bT); this._bT = setTimeout(() => this.event('state', { state: this.snapshot() }), 150); }

  // ---------- scheduling
  start() {
    if (process.env.DAAGENT_SMOKE) { this.state.paused = true; this.log('Smoke-test boot: no sessions, no tunnel', 'info'); return; }   // self-update verification
    this.log('DaAgent online — watching your Claude windows', 'notify');
    this.refreshGithub();
    this.tick();
    this.timer = setInterval(() => this.tick(), config.get().schedule.tickSeconds * 1000);
    this.ghTimer = setInterval(() => this.refreshGithub(), 15 * MIN);
    if (!process.env.DAAGENT_NO_TUNNEL) {
      this.tunnel.start();
      this.tunnelTimer = setInterval(() => this.checkTunnel(), MIN);
    }
  }

  computeWindow(now = Date.now()) {
    this.tracker.scan(now);
    const cfg = config.get();
    const { active, lastUserTs } = this.tracker.compute(now, cfg.schedule.windowHours);
    const block = refineWithLimits(active, this.state.limits, now);
    this.window = block ? { start: block.start, end: block.end, user: block.user, agent: block.agent, lastUserTs } : { lastUserTs };
    return { block, lastUserTs };
  }

  tick() {
    const now = Date.now();
    if (this.lastTickAt && now - this.lastTickAt > config.get().schedule.tickSeconds * 1000 + 2 * MIN) this.onResume('clock jump');
    this.lastTickAt = now;
    let block, lastUserTs;
    try { ({ block, lastUserTs } = this.computeWindow(now)); } catch (e) { this.log('Window scan error: ' + e.message, 'warn'); }
    try { this.self.tick(now, { lastUserTs }); } catch (e) { this.log('Self-update error: ' + e.message, 'warn'); }
    if (this.marketer.run) { this.broadcast(); return; }
    if (this.run) {   // a build is running: approved posts still go out right away
      const md = this.marketer.decide(now, { limits: this.state.limits, busy: true, paused: this.state.paused, lastUserTs });
      if (md.action === 'run' && md.kind === 'publish') this.marketer.session('publish', md.deadline, md.reason);
      this.broadcast(); return;
    }
    // Transcripts only estimate the window. While one is open, a tiny Haiku probe reads the CLI's
    // authoritative rate-limit info (exact reset time + utilization). Never opens a window by itself.
    const L = this.state.limits;
    if (block && !block.fromLimits && (!L || L.fiveHourResetsAt <= now) && now - (this.lastProbe || 0) > 30 * MIN && !this.state.paused) {
      this.lastProbe = now; this.probe();
    }
    this.decision = decide({ now, block, lastUserTs, runs: this.state.runs, limits: this.state.limits, cfg: config.get(), paused: this.state.paused });
    const hold = this.holdReason();
    if (hold && (this.decision.action === 'run' || this.decision.action === 'anchor')) this.decision = { action: 'wait', reason: hold, held: true };
    this.state.status = this.state.paused ? 'paused' : 'waiting';
    if (this.decision.action === 'run') this.startRun(this.decision.reason, this.decision.deadline, this.decision.mode, this.decision.slot);
    else if (this.decision.action === 'anchor' && now - (this.lastProbe || 0) > 3 * MIN) {
      // custom slots need a window to measure from: a tiny Haiku ping opens one and returns its exact reset time
      this.lastProbe = now; this.log('Opening a Claude window with a tiny ping so your work slots can line up', 'info'); this.probe();
    }
    if (!this.run && this.decision.action !== 'run') {
      const md = this.marketer.decide(now, { limits: this.state.limits, busy: false, paused: this.state.paused, lastUserTs });
      if (md.action === 'run') this.marketer.session(md.kind, md.deadline, md.reason);
    }
    this.broadcast();
  }

  async probe() {
    const { runClaude } = require('./claude');
    const path = require('path');
    const r = await runClaude({ prompt: 'Reply with: OK', model: 'haiku', cwd: path.join(config.WORKSPACE, '_lab'), tools: 'none', timeoutMs: 90_000,
      onEvent: (ev) => { if (ev.kind === 'limits') this.setLimits(ev.limits); } });
    this.addUsage(r.usage, 0);
    if (r.limits) this.log(`Window synced: resets ${new Date(r.limits.fiveHourResetsAt).toLocaleTimeString()} · 5h ${Math.round(r.limits.fiveHour * 100)}% · 7d ${Math.round(r.limits.sevenDay * 100)}%`, 'info');
    if (!this.run) this.tick();
  }

  runNow() {
    if (this.run || this.marketer.run?.kind === 'daily') { this.refusal = 'A session is already running'; return false; }
    if (this.holdReason()) { this.refusal = this.holdReason(); return false; }
    const cfg = config.get();
    this.state.paused = false;
    const L = this.state.limits;
    const end = L?.fiveHourResetsAt > Date.now() + 5 * MIN ? L.fiveHourResetsAt - 2 * MIN : Infinity; // only trust the authoritative reset
    this.startRun('Manual start', Math.min(Date.now() + cfg.schedule.workMinutes * MIN, end), 'manual');
    return true;
  }
  pause() { this.state.paused = true; this.state.status = this.run ? 'working' : 'paused'; this.stopRequested = !!(this.run || this.marketer.run); this.save(); this.broadcast(); this.log('Paused — current step will finish, then DaAgent waits', 'notify'); }
  resume() { this.state.paused = false; this.stopRequested = false; this.save(); this.log('Resumed', 'notify'); this.tick(); }
  skipProject() {
    const p = this.state.current;
    if (!p || this.run) return false;
    this.upsertRegistry(p, 'abandoned'); this.state.current = null; this.save(); this.broadcast();
    this.log(`Shelved project ${p.name}`, 'warn');
    return true;
  }
  addIdea(text) { if (!text?.trim()) return; this.state.inbox.push(text.trim().slice(0, 300)); this.save(); this.broadcast(); this.log(`Idea added to inbox: ${text}`, 'info'); }

  async startRun(reason, deadline, mode, slot) {
    if (this.run || this.marketer.run?.kind === 'daily') return;
    const cfg = config.get();
    const run = this.run = { id: Date.now().toString(36), start: Date.now(), deadline, hardDeadline: deadline + cfg.schedule.graceMinutes * MIN, mode, reason, slot: slot || undefined, tasksDone: 0, calls: 0, cost: 0 };
    this.state.runs.push(run); if (this.state.runs.length > 200) this.state.runs.shift();
    this.state.status = 'working'; this.stopRequested = false;
    this.emit('working', true);
    this.log(`▶ Session started (${mode}): ${reason} — budget until ${new Date(deadline).toLocaleTimeString()}`, 'notify');
    this.broadcast();
    let endReason = 'budget';
    try {
      while (Date.now() < run.deadline - 2 * MIN && !this.stopRequested) {
        if (!this.state.current) {
          if (run.deadline - Date.now() < 10 * MIN && run.calls > 0) { endReason = 'not enough time for a new project'; break; }
          this.state.current = this.pipeline.newProject();
          this.log('Starting a new project cycle', 'info');
        }
        const p = this.state.current;
        const before = `${p.phase}|${p.tasks.filter(t => t.status !== 'pending').length}`;
        await this.pipeline.step(p, run);
        if (p.slug) this.upsertRegistry(p);
        this.save(); this.broadcast();
        if (run.holdOnly) { run.holdOnly = false; endReason = p.awaitingOwner ? 'waiting for you' : 'waiting for the next window'; break; }
        if (p.phase === 'done') { this.state.current = null; continue; }
        const after = `${p.phase}|${p.tasks.filter(t => t.status !== 'pending').length}`;
        if (before === after) { run.stuck = (run.stuck || 0) + 1; if (run.stuck >= 4) { endReason = 'no progress — will retry next window'; break; } }
        else run.stuck = 0;
      }
      if (this.stopRequested) endReason = this.state.paused ? 'paused' : 'stopped by owner';
    } catch (e) {
      if (e instanceof LimitError) { endReason = 'usage limit'; if (e.limits) this.setLimits(e.limits); }
      else if (e instanceof BudgetStop) endReason = this.stopRequested ? (this.state.paused ? 'paused' : 'stopped by owner') : 'budget';
      else { endReason = 'error: ' + e.message; this.log(e.stack || e.message, 'error'); }
    } finally {
      const p = this.state.current;
      if (p?.dir && p.slug) { await git.commit(p.dir, 'wip: end of DaAgent session').catch(() => { }); if (p.repoUrl) await this.pipeline.publishRepo(p, false).catch(() => { }); }
      run.end = Date.now(); run.endReason = endReason;
      const idle = !run.calls && !run.tasksDone;
      if (idle && endReason === 'waiting for you') run.held = true;   // did nothing: does not use up the work slot
      this.run = null; this.activity = null; this.stopRequested = false;
      this.state.status = this.state.paused ? 'paused' : 'waiting';
      this.emit('working', false);
      const mins = Math.round((run.end - run.start) / MIN);
      if (idle) this.log(`⏸ Session ended without work: ${endReason}`, 'info');
      else this.notify('⏸ DaAgent session complete', `${mins} min · ${run.tasksDone} tasks · ${p ? `${p.name} at ${p.progress}% (${p.phase})` : 'project shipped'} · ${endReason}`);
      this.save();
      setTimeout(() => this.tick(), 2000);
    }
  }

  async refreshGithub() {
    const s = await git.ghStatus(config.get().github.owner);
    this.state.github = s; this.broadcast();
    if (!s.ready || this.run) return;
    // publish anything that was kept local while GitHub was unavailable
    for (const r of this.registry.filter(r => !r.repoUrl && r.dir && r.status !== 'abandoned')) {
      const proj = this.state.current?.id === r.id ? this.state.current : { ...r, idea: { tagline: r.tagline, tags: r.tags }, name: r.name, slug: r.slug, dir: r.dir };
      await this.pipeline.publishRepo(proj, r.status === 'shipped').catch(() => { });
      if (proj.repoUrl) { r.repoUrl = proj.repoUrl; store.save('registry', this.registry); }
    }
  }

  stop() { clearInterval(this.timer); clearInterval(this.ghTimer); clearInterval(this.tunnelTimer); this.tunnel.stop(); store.save('state', this.state); }
}

module.exports = { Engine };
