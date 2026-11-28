// DaAgent engine: owns state, runs the scheduler tick, executes work sessions and broadcasts events.
const EventEmitter = require('events');
const config = require('./config');
const store = require('./store');
const git = require('./git');
const { notify } = require('./notify');
const { WindowTracker, refineWithLimits } = require('./windows');
const { decide } = require('./scheduler');
const { Pipeline, LimitError, BudgetStop, PHASES } = require('./pipeline');
const { STAGE_MODEL } = require('./router');

const MIN = 60_000;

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
      const want = Math.min(r.start + cfg.schedule.workMinutes * MIN, l.fiveHourResetsAt - 2 * MIN);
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
    this.save();
  }
  upsertRegistry(p, status) {
    let r = this.registry.find(x => x.id === p.id);
    if (!r) { r = { id: p.id, createdAt: p.createdAt }; this.registry.push(r); }
    Object.assign(r, { slug: p.slug, name: p.name, tagline: p.idea?.tagline, pitch: p.idea?.pitch, tags: p.idea?.tags, category: p.idea?.category,
      repoUrl: p.repoUrl, dir: p.dir, progress: p.progress, run: p.plan?.run_command }, status ? { status } : {});
    if (status === 'shipped') r.shippedAt = Date.now();
    store.save('registry', this.registry);
  }

  // ---------- snapshot for UI
  snapshot() {
    const cfg = config.get();
    const p = this.state.current;
    return {
      now: Date.now(), status: this.state.status, paused: this.state.paused, decision: this.decision, window: this.window,
      limits: this.state.limits, activity: this.activity, usage: this.state.usage, github: this.state.github,
      run: this.run, runs: this.state.runs.slice(-30), trends: this.state.trends, inbox: this.state.inbox,
      series: this.state.series.slice(-300), registry: this.registry.slice().reverse(), notifications: this.state.notifications.slice(0, 15),
      phases: PHASES.slice(0, -1).map(ph => ({ id: ph, model: STAGE_MODEL[ph] })),
      project: p && { id: p.id, name: p.name, slug: p.slug, phase: p.phase, progress: p.progress, repoUrl: p.repoUrl, idea: p.idea,
        plan: p.plan && { summary: p.plan.summary, run_command: p.plan.run_command, test_command: p.plan.test_command },
        tasks: p.tasks.map(t => ({ id: t.id, title: t.title, kind: t.kind, status: t.status, difficulty: t.difficulty, attempts: t.attempts, model: t.model })),
        notes: p.notes.slice(-8), lastReview: p.lastReview, cost: p.cost, dir: p.dir },
      config: { workMinutes: cfg.schedule.workMinutes, lastHourMinutes: cfg.schedule.lastHourMinutes, owner: cfg.github.owner, permissionMode: cfg.permissionMode, useBrowser: cfg.assets.useBrowser, interests: cfg.interests }
    };
  }
  broadcast() { clearTimeout(this._bT); this._bT = setTimeout(() => this.event('state', { state: this.snapshot() }), 150); }

  // ---------- scheduling
  start() {
    this.log('DaAgent online — watching your Claude windows', 'notify');
    this.refreshGithub();
    this.tick();
    this.timer = setInterval(() => this.tick(), config.get().schedule.tickSeconds * 1000);
    this.ghTimer = setInterval(() => this.refreshGithub(), 15 * MIN);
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
    let block, lastUserTs;
    try { ({ block, lastUserTs } = this.computeWindow(now)); } catch (e) { this.log('Window scan error: ' + e.message, 'warn'); }
    if (this.run) { this.broadcast(); return; }
    // Transcripts only estimate the window. While one is open, a tiny Haiku probe reads the CLI's
    // authoritative rate-limit info (exact reset time + utilization). Never opens a window by itself.
    const L = this.state.limits;
    if (block && !block.fromLimits && (!L || L.fiveHourResetsAt <= now) && now - (this.lastProbe || 0) > 30 * MIN && !this.state.paused) {
      this.lastProbe = now; this.probe();
    }
    this.decision = decide({ now, block, lastUserTs, runs: this.state.runs, limits: this.state.limits, cfg: config.get(), paused: this.state.paused });
    this.state.status = this.state.paused ? 'paused' : 'waiting';
    if (this.decision.action === 'run') this.startRun(this.decision.reason, this.decision.deadline, this.decision.mode);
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
    if (this.run) return false;
    const cfg = config.get();
    this.state.paused = false;
    const L = this.state.limits;
    const end = L?.fiveHourResetsAt > Date.now() + 5 * MIN ? L.fiveHourResetsAt - 2 * MIN : Infinity; // only trust the authoritative reset
    this.startRun('Manual start', Math.min(Date.now() + cfg.schedule.workMinutes * MIN, end), 'manual');
    return true;
  }
  pause() { this.state.paused = true; this.state.status = this.run ? 'working' : 'paused'; this.stopRequested = !!this.run; this.save(); this.broadcast(); this.log('Paused — current step will finish, then DaAgent waits', 'notify'); }
  resume() { this.state.paused = false; this.stopRequested = false; this.save(); this.log('Resumed', 'notify'); this.tick(); }
  skipProject() {
    const p = this.state.current;
    if (!p || this.run) return false;
    this.upsertRegistry(p, 'abandoned'); this.state.current = null; this.save(); this.broadcast();
    this.log(`Shelved project ${p.name}`, 'warn');
    return true;
  }
  addIdea(text) { if (!text?.trim()) return; this.state.inbox.push(text.trim().slice(0, 300)); this.save(); this.broadcast(); this.log(`Idea added to inbox: ${text}`, 'info'); }

  async startRun(reason, deadline, mode) {
    if (this.run) return;
    const cfg = config.get();
    const run = this.run = { id: Date.now().toString(36), start: Date.now(), deadline, hardDeadline: deadline + cfg.schedule.graceMinutes * MIN, mode, reason, tasksDone: 0, calls: 0, cost: 0 };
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
        if (p.phase === 'done') { this.state.current = null; continue; }
        const after = `${p.phase}|${p.tasks.filter(t => t.status !== 'pending').length}`;
        if (before === after) { run.stuck = (run.stuck || 0) + 1; if (run.stuck >= 4) { endReason = 'no progress — will retry next window'; break; } }
        else run.stuck = 0;
      }
      if (this.stopRequested) endReason = 'paused';
    } catch (e) {
      if (e instanceof LimitError) { endReason = 'usage limit'; if (e.limits) this.setLimits(e.limits); }
      else if (e instanceof BudgetStop) endReason = 'budget';
      else { endReason = 'error: ' + e.message; this.log(e.stack || e.message, 'error'); }
    } finally {
      const p = this.state.current;
      if (p?.dir && p.slug) { await git.commit(p.dir, 'wip: end of DaAgent session').catch(() => { }); if (p.repoUrl) await this.pipeline.publishRepo(p, false).catch(() => { }); }
      run.end = Date.now(); run.endReason = endReason;
      this.run = null; this.activity = null;
      this.state.status = this.state.paused ? 'paused' : 'waiting';
      this.emit('working', false);
      const mins = Math.round((run.end - run.start) / MIN);
      this.notify('⏸ DaAgent session complete', `${mins} min · ${run.tasksDone} tasks · ${p ? `${p.name} at ${p.progress}% (${p.phase})` : 'project shipped'} · ${endReason}`);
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

  stop() { clearInterval(this.timer); clearInterval(this.ghTimer); store.save('state', this.state); }
}

module.exports = { Engine };
