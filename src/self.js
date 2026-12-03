// DaAgent self-improvement: DaAgent changes its OWN code — on your command ("make the widget bigger") or from a
// periodic self-review of its own metrics. Every change is built in an isolated git worktree, must pass the full
// test suite + a smoke boot, is reviewed by Opus for risk, and is applied by a separate updater that restarts the
// app and rolls back automatically if the new version is not healthy.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const config = require('./config');
const store = require('./store');
const git = require('./git');

const MIN = 60_000, DAY = 24 * 60 * MIN;
const ROOT = config.ROOT;
const SELF_DIR = path.join(config.WORKSPACE, '_self');
const RESULT = path.join(config.DATA, 'self-update.json');
const uid = () => Date.now().toString(36).slice(-5) + Math.random().toString(36).slice(2, 6);

// Changing these can weaken security (auth gate, pairing, permission bridge, the action whitelist, this safety net).
// Allowed — but such an update always waits for your explicit approval.
const PROTECTED = ['src/remote.js', 'src/permission-mcp.js', 'src/server.js', 'src/claude.js', 'src/command.js', 'src/self.js', 'scripts/self-update.js', '.gitignore', 'package.json'];

const SYSTEM = `You are improving DaAgent itself — the autonomous agent studio you are part of. You work in an ISOLATED git worktree of DaAgent's own repository (your current directory); the live app is untouched until DaAgent verifies and applies your change.
Rules:
- Make the smallest complete change that satisfies the request. Follow the existing patterns: plain Node.js (CommonJS), no frameworks, no build step, avoid new dependencies.
- UI lives in ui/ (vanilla JS/CSS; colour tokens in theme.css). Keep the phone remote (ui/m.*) working at 375px width and the desktop dashboard working. Shared components (slots.js, promote.js, command.js) are used by both.
- Keep DaAgent token-efficient: small contexts, cheapest capable model per step, no needless model calls.
- Never weaken security or owner control: the remote auth gate and pairing, the permission bridge, "publish only after owner approval", the command action whitelist, the self-update safety net. Files ${PROTECTED.join(', ')} are protected — touch them only if the request truly needs it, and say so in SUMMARY.
- Never delete or weaken existing tests. For logic changes add focused tests to test/run.js. Run \`node test/run.js\` and make it pass.
- Never touch data/, config.local.json, credentials, or anything outside this directory. Do not run git commit/push and do not start the app (the live one uses port 7777).
End with one line: "SUMMARY: <what changed, files touched, anything the owner should know>" (max 40 words).`;

const REVIEW = {
  type: 'object', required: ['ok', 'risk', 'summary'],
  properties: { ok: { type: 'boolean' }, risk: { type: 'string', enum: ['low', 'medium', 'high'] }, summary: { type: 'string' }, concerns: { type: 'array', items: { type: 'string' } } }
};
const PROPOSALS = {
  type: 'object', required: ['proposals'],
  properties: { assessment: { type: 'string' }, proposals: { type: 'array', items: { type: 'object', required: ['title', 'area', 'why', 'change'], properties: {
    title: { type: 'string' }, area: { type: 'string', enum: ['efficiency', 'workflow', 'strategy', 'ui', 'reliability'] }, why: { type: 'string' },
    change: { type: 'string' }, benefit: { type: 'string' }, risk: { type: 'string', enum: ['low', 'medium', 'high'] } } } } }
};

// ---------- helpers
// run a Node script with whatever binary runs DaAgent (electron.exe needs ELECTRON_RUN_AS_NODE to act as plain Node)
const { execFile } = require('child_process');
const nodeRun = (args, cwd, timeout) => new Promise((resolve) => execFile(process.execPath, args, { cwd, timeout, windowsHide: true, maxBuffer: 16 * 1024 * 1024,
  env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', DAAGENT_SMOKE: '', DAAGENT_UPDATE: '' } },
  (err, stdout, stderr) => resolve({ ok: !err, out: String(stdout).trim(), err: String(stderr).trim() || err?.message || '' })));
const gitc = (args, cwd = ROOT, timeout) => git.run('git', args, cwd, timeout);

/** Remove a junction/symlink itself, never what it points to. */
function unlinkJunction(p) {
  try { if (fs.lstatSync(p).isSymbolicLink()) fs.unlinkSync(p); } catch { }
}
/** Delete sandboxes no job is using any more (safely: links first). */
function sweepSandboxes(keep = []) {
  let names = []; try { names = fs.readdirSync(SELF_DIR); } catch { return 0; }
  let n = 0;
  for (const name of names) {
    const d = path.join(SELF_DIR, name);
    if (keep.includes(d)) continue;
    unlinkJunction(path.join(d, 'node_modules'));
    if (fs.existsSync(path.join(d, 'node_modules'))) continue;   // never recurse into a node_modules we could not unlink
    try { fs.rmSync(d, { recursive: true, force: true }); n++; } catch { }
  }
  return n;
}

function fileMap(dir) {
  const out = [];
  for (const sub of ['src', 'ui', 'electron', 'scripts', 'test']) {
    let names = []; try { names = fs.readdirSync(path.join(dir, sub)); } catch { continue; }
    for (const n of names.filter(n => /\.(js|html|css)$/.test(n))) {
      const f = path.join(dir, sub, n), txt = fs.readFileSync(f, 'utf8');
      const first = (txt.match(/^\s*(?:\/\/|\/\*|<!--)\s*(.+)$/m) || [])[1] || '';
      out.push(`${sub}/${n} (${Math.round(txt.length / 1024)}KB) — ${first.replace(/\*\/|-->/, '').trim().slice(0, 140)}`);
    }
  }
  return out.join('\n');
}

/** Run the test suite in `dir`; returns { ok, passed, failed, output }. */
async function runTests(dir) {
  const r = await nodeRun(['test/run.js'], dir, 5 * MIN);
  const text = (r.out + '\n' + r.err).trim();
  const m = /(\d+) passed, (\d+) failed/.exec(text);
  return { ok: r.ok && !!m && +m[2] === 0, passed: m ? +m[1] : 0, failed: m ? +m[2] : -1, output: text.split('\n').filter(l => /✗|Error|failed/.test(l)).slice(0, 25).join('\n') || text.slice(-1500) };
}

/** Boot the changed app headless on a spare port (no sessions, no tunnel) and check it serves. */
async function smoke(dir) {
  const port = 7700 + Math.floor(Math.random() * 90);
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'daagent-smoke-'));
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', DAAGENT_SMOKE: '1', DAAGENT_NO_TUNNEL: '1', DAAGENT_PORT: String(port), DAAGENT_DATA: data, DAAGENT_CONFIG: path.join(data, 'config.json') };
  const child = spawn(process.execPath, ['src/daemon.js'], { cwd: dir, env, windowsHide: true });
  let log = ''; child.stdout.on('data', d => { log += d; }); child.stderr.on('data', d => { log += d; });
  const base = `http://127.0.0.1:${port}`, problems = [];
  try {
    let up = false;
    for (let i = 0; i < 40 && !up; i++) {
      await new Promise(r => setTimeout(r, 500));
      if (child.exitCode != null) break;
      up = await fetch(base + '/healthz').then(r => r.text()).then(t => t === 'daagent-ok').catch(() => false);
    }
    if (!up) problems.push('app did not start: ' + log.split('\n').filter(Boolean).slice(-8).join(' | '));
    else {
      const st = await fetch(base + '/api/state').then(r => r.json()).catch(e => ({ error: e.message }));
      if (!st || !st.status || !st.config) problems.push('/api/state broken: ' + JSON.stringify(st).slice(0, 200));
      for (const page of ['/', '/m', '/widget']) {
        const r = await fetch(base + page).catch(() => null);
        if (!r || !r.ok) { problems.push(`${page} → ${r?.status || 'no response'}`); continue; }
        const html = await r.text();
        for (const [, ref] of html.matchAll(/(?:src|href)="([a-z0-9_.-]+\.(?:js|css))"/gi)) {
          const a = await fetch(base + '/' + ref).catch(() => null);
          if (!a || !a.ok) problems.push(`${page} references missing ${ref}`);
        }
      }
    }
  } finally {
    child.kill(); setTimeout(() => { try { fs.rmSync(data, { recursive: true, force: true }); } catch { } }, 3000);
  }
  // every UI/source script must at least parse
  for (const sub of ['src', 'ui', 'electron', 'scripts']) {
    let names = []; try { names = fs.readdirSync(path.join(dir, sub)).filter(n => n.endsWith('.js')); } catch { }
    for (const n of names) { const r = await nodeRun(['--check', path.join(sub, n)], dir, 30_000); if (!r.ok) problems.push(`syntax error in ${sub}/${n}: ${r.err.split('\n').slice(0, 3).join(' ')}`); }
  }
  return { ok: !problems.length, problems };
}

class SelfImprover {
  constructor(engine) {
    this.engine = engine;
    this.s = { jobs: [], proposals: [], lastReviewAt: 0, assessment: '', ...store.load('self', {}) };
    this.busy = null;              // job id being built / applied
    for (const j of this.s.jobs) if (['building', 'verifying', 'reviewing', 'queued'].includes(j.status)) { j.status = 'queued'; j.steps.push({ t: Date.now(), text: 'restarted — building again' }); }
    this.readUpdateResult();
    // leftover sandboxes from older versions still link to the live node_modules: remove them safely
    if (!process.env.DAAGENT_TEST) sweepSandboxes(this.s.jobs.filter(j => ['ready', 'needs_approval'].includes(j.status)).map(j => j.dir));
  }
  save() { clearTimeout(this._t); this._t = setTimeout(() => store.save('self', { ...this.s, jobs: this.s.jobs.slice(-30), proposals: this.s.proposals.slice(-30) }), 300); }
  cfg() { return config.get().selfImprove; }
  step(j, text, level = 'info') { j.steps.push({ t: Date.now(), text }); j.steps = j.steps.slice(-14); this.engine.log(`🧬 ${j.title}: ${text}`, level); this.save(); this.engine.broadcast(); }
  idle() { return !this.engine.run && !this.engine.marketer?.run; }

  // ---------- requests
  request(text, source = 'owner', title) {
    text = String(text || '').trim().slice(0, 3000);
    if (!text) return null;
    const j = { id: uid(), t: Date.now(), source, title: (title || text.split(/[.\n]/)[0]).slice(0, 90), request: text, status: 'queued', steps: [], files: [], cost: 0 };
    this.s.jobs.push(j); this.save(); this.engine.broadcast();
    this.engine.log(`🧬 Self-update requested: ${j.title}`, 'notify');
    setTimeout(() => this.tick(Date.now(), {}), 200);
    return j.id;
  }

  // called from the engine's scheduler tick
  tick(now, { lastUserTs } = {}) {
    if (!this.cfg().enabled || this.busy || process.env.DAAGENT_SMOKE) return;
    const E = this.engine, L = E.state.limits;
    if (L && L.status === 'rejected' && L.fiveHourResetsAt > now) return;
    // 1) apply a verified update when DaAgent is idle (applying restarts the app)
    const ready = this.s.jobs.find(j => j.status === 'ready');
    if (ready && this.idle()) return void this.apply(ready);
    // 2) build: your requests start right away; review proposals only when idle and within quota caps
    const capsOk = !(L && ((L.sevenDay ?? 0) >= config.get().schedule.weeklyCap || ((L.fiveHour ?? 0) >= config.get().schedule.fiveHourCapToStart && L.fiveHourResetsAt > now)));
    const q = this.s.jobs.find(j => j.status === 'queued' && (j.source === 'owner' || (this.idle() && capsOk)));
    if (q) return void this.build(q);
    // 3) periodic self-review
    const userActive = lastUserTs && now - lastUserTs < config.get().schedule.userActiveMinutes * MIN;
    if (this.idle() && capsOk && !userActive && !E.state.paused && now - (this.s.lastReviewAt || 0) > this.cfg().reviewEveryDays * DAY && (E.state.runs || []).length >= 3) this.review();
  }

  // ---------- build in an isolated worktree
  async build(j) {
    this.busy = j.id; j.status = 'building'; j.error = '';
    const dir = j.dir = path.join(SELF_DIR, j.id), branch = j.branch = `self/${j.id}`;
    try {
      fs.mkdirSync(SELF_DIR, { recursive: true });
      if (!fs.existsSync(dir)) {
        const w = await gitc(['worktree', 'add', '-f', '-B', branch, dir, 'HEAD']);
        if (!w.ok) throw new Error('could not create sandbox: ' + w.err);
        try { fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'junction'); } catch { }
      }
      j.base = (await gitc(['rev-parse', 'HEAD'], dir)).out;
      this.step(j, 'sandbox ready — measuring the current test suite');
      const before = await runTests(dir); j.testsBefore = before.passed;

      let model = 'sonnet', feedback = '';
      for (let attempt = 1; attempt <= 3; attempt++) {
        j.status = 'building';
        this.step(j, attempt === 1 ? `${model} is making the change` : `fixing (${model}) — attempt ${attempt}`);
        const r = await this.call({ model, cwd: dir, tools: 'build', effort: attempt === 1 ? 'medium' : 'high', timeoutMs: 25 * MIN, label: `Self-update: ${j.title}`,
          prompt: `DAAGENT FILES:\n${fileMap(dir)}\n\n${j.source === 'owner' ? "OWNER'S REQUEST" : 'IMPROVEMENT TO IMPLEMENT (approved by the owner)'}:\n${j.request}${feedback}`, system: SYSTEM }, j);
        if (r.limited) throw new Error('Claude usage limit reached — will retry after the reset');
        if (r.summary) j.summary = r.summary;
        j.status = 'verifying'; this.step(j, 'verifying: tests, syntax, smoke boot');
        const changed = (await gitc(['status', '--porcelain'], dir)).out;
        if (!changed) { feedback = '\n\nNOTE: no files were changed. Make the change.'; if (attempt === 3) throw new Error('the agent made no changes'); continue; }
        const t = await runTests(dir), s = t.ok ? await smoke(dir) : { ok: false, problems: [] };
        const fewer = t.passed < before.passed;
        if (t.ok && s.ok && !fewer) { j.tests = { before: before.passed, after: t.passed }; break; }
        feedback = `\n\nVERIFICATION FAILED — fix it:\n${!t.ok ? 'TESTS:\n' + t.output : ''}${fewer ? `\nTest count dropped from ${before.passed} to ${t.passed}: never delete tests.` : ''}${s.problems.length ? '\nSMOKE BOOT:\n' + s.problems.join('\n') : ''}`;
        this.step(j, `verification failed (${!t.ok ? `${t.failed} test(s) failing` : fewer ? 'tests removed' : s.problems[0]})`, 'warn');
        if (attempt === 2) model = 'opus';
        if (attempt === 3) throw new Error('could not make it pass verification: ' + feedback.slice(0, 400));
      }

      await gitc(['add', '-A'], dir);
      const c = await gitc(['-c', 'user.name=DaAgent', '-c', 'user.email=daagent@users.noreply.github.com', 'commit', '-m', `Self-update: ${j.title}\n\n${j.request.slice(0, 600)}`], dir);
      if (!c.ok) throw new Error('commit failed: ' + c.err);
      j.commit = (await gitc(['rev-parse', 'HEAD'], dir)).out;
      const stat = (await gitc(['diff', '--numstat', `${j.base}..${j.commit}`], dir)).out;
      j.files = stat.split('\n').filter(Boolean).map(l => { const [a, d, f] = l.split('\t'); return { f, add: +a || 0, del: +d || 0 }; });
      j.protectedTouched = j.files.map(x => x.f).filter(f => PROTECTED.includes(f));
      const diff = (await gitc(['diff', `${j.base}..${j.commit}`], dir)).out;
      j.diff = diff.length > 40000 ? diff.slice(0, 40000) + '\n… (truncated)' : diff;

      j.status = 'reviewing'; this.step(j, 'Opus is reviewing the change for risk');
      const rv = await this.call({ model: 'opus', cwd: dir, tools: 'none', schema: REVIEW, effort: 'medium', timeoutMs: 8 * MIN, label: `Reviewing self-update: ${j.title}`,
        system: 'You review a change DaAgent made to its own code. Judge: does it do what was asked, could it break the app, does it weaken security/owner control (auth, pairing, permission bridge, publish-only-after-approval, command whitelist, self-update safety net), or waste tokens? risk=low only for contained UI/logic changes with no security impact. Be brief and concrete.',
        prompt: `REQUEST:\n${j.request}\n\nPROTECTED FILES TOUCHED: ${j.protectedTouched.join(', ') || 'none'}\nTESTS: ${j.tests.before} → ${j.tests.after} passing\n\nDIFF:\n${j.diff.slice(0, 30000)}` }, j);
      const v = rv.structured || { ok: false, risk: 'high', summary: 'review unavailable', concerns: ['review failed: ' + (rv.error || '')] };
      Object.assign(j, { risk: v.risk, review: v.summary, concerns: v.concerns || [] });

      const auto = v.ok && v.risk === 'low' && !j.protectedTouched.length &&
        (j.source === 'owner' ? this.cfg().autoApplyOwnerRequests : this.cfg().autoApplyProposals);
      j.status = auto ? 'ready' : 'needs_approval';
      this.step(j, auto ? 'verified + low risk — applying when DaAgent is idle' : `ready — waiting for your approval (${v.risk} risk${j.protectedTouched.length ? ', touches protected files' : ''})`, 'result');
      if (!auto) this.engine.notify('🧬 DaAgent update ready for your approval', `${j.title} · ${v.risk} risk\n${v.summary}`);
    } catch (e) {
      j.status = /usage limit/.test(e.message) ? 'queued' : 'failed'; j.error = e.message;
      this.step(j, (j.status === 'queued' ? 'paused: ' : 'failed: ') + e.message.slice(0, 300), 'warn');
    } finally {
      this.busy = null; this.save(); this.engine.broadcast();
      setTimeout(() => this.tick(Date.now(), {}), 1500);
    }
  }

  async call(opts, j) {
    const { runClaude } = require('./claude');
    const E = this.engine;
    E.setActivity({ model: opts.model, label: opts.label, since: Date.now() });
    E.log(`${opts.model.toUpperCase()} → ${opts.label}`, 'agent', { model: opts.model });
    const r = await runClaude({ ...opts, onEvent: (ev) => { if (ev.kind === 'limits') E.setLimits(ev.limits); else E.agentEvent(ev); } });
    E.setActivity(null); E.addUsage(r.usage, r.cost); if (j) j.cost = (j.cost || 0) + (r.cost || 0);
    return r;
  }

  // ---------- apply: merge into the live checkout, test there, hand over to the updater (restart + health check + rollback)
  async apply(j, revert = false) {
    if (this.busy) return false;
    this.busy = j.id;
    try {
      const dirty = (await gitc(['status', '--porcelain'])).out;
      if (dirty) { j.note = 'Waiting: the DaAgent folder has uncommitted changes. Commit or stash them, then this applies automatically.'; this.save(); this.engine.broadcast(); return false; }
      j.note = '';
      const prev = (await gitc(['rev-parse', 'HEAD'])).out;
      if (revert) {
        const r = await gitc(['revert', '--no-edit', '-m', '1', j.mergeCommit]);
        if (!r.ok) { await gitc(['revert', '--abort']); throw new Error('could not revert: ' + r.err); }
      } else {
        const m = await gitc(['-c', 'user.name=DaAgent', '-c', 'user.email=daagent@users.noreply.github.com', 'merge', '--no-ff', '--no-edit', '-m', `Self-update: ${j.title}`, j.branch]);
        if (!m.ok) { await gitc(['merge', '--abort']); throw new Error('merge conflict with newer changes — DISCARD and request it again'); }
        j.mergeCommit = (await gitc(['rev-parse', 'HEAD'])).out;
      }
      j.status = 'applying'; this.step(j, revert ? 'rolling back: testing the previous version' : 'merged — running the tests on the live copy');
      const t = await runTests(ROOT);
      if (!t.ok) { await gitc(['reset', '--hard', prev]); throw new Error('tests failed after merging: ' + t.output.slice(0, 300)); }
      const changedPkg = (await gitc(['diff', '--name-only', prev, 'HEAD'])).out.split('\n').includes('package.json');
      const next = (await gitc(['rev-parse', 'HEAD'])).out;
      fs.writeFileSync(RESULT, JSON.stringify({ jobId: j.id, revert, prev, next, at: Date.now(), result: 'pending' }));
      j.prevCommit = prev; j.newCommit = next;
      this.step(j, revert ? 'restarting on the previous version' : 'restarting DaAgent on the new version (back in ~30 s)', 'notify');
      this.engine.notify(revert ? '↩ Rolling back DaAgent' : '🧬 Updating DaAgent', `${j.title}\nRestarting — back in about 30 seconds.`);
      this.save(); store.save('self', this.s);
      this.launchUpdater({ prev, next, npm: changedPkg });
      return true;
    } catch (e) {
      j.status = revert ? 'applied' : 'failed'; j.error = e.message; this.step(j, (revert ? 'rollback failed: ' : 'apply failed: ') + e.message, 'warn');
      return false;
    } finally { this.busy = null; this.save(); this.engine.broadcast(); }
  }

  launchUpdater({ prev, next, npm }) {
    const launch = this.engine.launchInfo || { cmd: process.execPath, args: [path.join(ROOT, 'src', 'daemon.js')] };
    const payload = { root: ROOT, port: config.get().port, pid: process.pid, prev, next, npm, launch, result: RESULT, log: path.join(config.DATA, 'self-update.log') };
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', DAAGENT_UPDATE: JSON.stringify(payload) };
    const u = spawn(process.execPath, [path.join(ROOT, 'scripts', 'self-update.js')], { cwd: ROOT, env, detached: true, stdio: 'ignore', windowsHide: true });
    u.unref();
    setTimeout(() => (this.engine.quitApp ? this.engine.quitApp() : process.exit(0)), 1500);
  }

  // after a restart: what did the updater report?
  readUpdateResult() {
    let r; try { r = JSON.parse(fs.readFileSync(RESULT, 'utf8')); } catch { return; }
    if (r.seen) return;
    // the updater confirms health ~15-30 s AFTER this new process has started: keep checking for a few minutes
    if (r.result === 'pending') { if (Date.now() - (r.at || 0) < 6 * MIN) setTimeout(() => this.readUpdateResult(), 4000); return; }
    const j = this.s.jobs.find(x => x.id === r.jobId);
    r.seen = true; try { fs.writeFileSync(RESULT, JSON.stringify(r)); } catch { }
    if (!j) return;
    setTimeout(() => {
      if (r.result === 'ok') {
        j.status = r.revert ? 'rolled_back' : 'applied'; j.appliedAt = Date.now();
        this.step(j, r.revert ? 'rolled back — previous version is running' : 'applied — DaAgent restarted on the new version ✓', 'result');
        this.engine.notify(r.revert ? '↩ DaAgent rolled back' : '🧬 DaAgent updated', j.title);
        if (!r.revert) this.cleanup(j);
        if (!process.env.DAAGENT_TEST) gitc(['push', '-q', 'origin', 'HEAD']).then(p => { if (!p.ok) this.engine.log('Self-update not pushed to GitHub: ' + p.err.slice(0, 120), 'warn'); });
      } else {
        j.status = 'rolled_back'; j.error = 'The new version was not healthy after restart, so the updater restored the previous version automatically.';
        this.step(j, 'new version failed its health check — automatically rolled back', 'warn');
        this.engine.notify('⚠ DaAgent update rolled back', `${j.title}: the new version did not start correctly, so the previous one was restored.`);
      }
    }, 1500);
  }

  async cleanup(j) {
    if (j.dir && fs.existsSync(j.dir)) {
      // The sandbox's node_modules is a junction to the LIVE node_modules. On Windows, `git worktree remove --force`
      // and recursive deletes follow it and wipe DaAgent's real packages, so remove the link itself first.
      unlinkJunction(path.join(j.dir, 'node_modules'));
      await gitc(['worktree', 'remove', '--force', j.dir]);
      if (fs.existsSync(j.dir)) { unlinkJunction(path.join(j.dir, 'node_modules')); try { fs.rmSync(j.dir, { recursive: true, force: true }); } catch { } }
    }
    await gitc(['worktree', 'prune']);
  }
  async discard(id) {
    const j = this.s.jobs.find(x => x.id === id);
    if (!j || ['building', 'verifying', 'reviewing', 'applying'].includes(j.status) || this.busy === id) return false;
    j.status = 'discarded'; this.step(j, 'discarded');
    await this.cleanup(j); if (j.branch) await gitc(['branch', '-D', j.branch]);
    return true;
  }
  approve(id) {
    const j = this.s.jobs.find(x => x.id === id);
    if (!j || j.status !== 'needs_approval') return false;
    j.status = 'ready'; j.approvedAt = Date.now(); this.step(j, 'approved by you — applying when DaAgent is idle');
    setTimeout(() => this.tick(Date.now(), {}), 300); return true;
  }
  retry(id) {
    const j = this.s.jobs.find(x => x.id === id);
    if (!j || j.status !== 'failed') return false;
    j.status = 'queued'; this.step(j, 'retrying'); setTimeout(() => this.tick(Date.now(), {}), 300); return true;
  }
  async rollback(id) {
    const j = this.s.jobs.find(x => x.id === id);
    const last = this.s.jobs.filter(x => x.status === 'applied' && x.mergeCommit).at(-1);
    if (!j || j !== last || !this.idle()) return false;
    return this.apply(j, true);
  }

  // ---------- periodic self-review: Opus reads DaAgent's own metrics and proposes improvements
  metrics() {
    const E = this.engine, st = E.state;
    const runs = (st.runs || []).slice(-25).map(r => `${new Date(r.start).toISOString().slice(5, 16)} ${r.mode} ${Math.round(((r.end || Date.now()) - r.start) / MIN)}min tasks=${r.tasksDone || 0} calls=${r.calls || 0} $${(r.cost || 0).toFixed(2)} end=${r.endReason || '-'}`);
    const usage = Object.entries(st.usage || {}).map(([k, v]) => `${k}: calls=${v.calls} out=${v.output} in=${v.input} cache=${v.cache} $${(v.cost || 0).toFixed(2)}`);
    const reg = (E.registry || []).map(r => `${r.name}: ${r.status} ${r.progress ?? ''}%`);
    const p = st.current;
    const tasks = p ? p.tasks.map(t => `${t.id} d${t.difficulty} ${t.status} attempts=${t.attempts || 0} model=${t.model || '-'}`) : [];
    let warns = [];
    try {
      const lines = fs.readFileSync(path.join(config.DATA, 'events.log'), 'utf8').split('\n').slice(-3000).filter(l => /\[(warn|error)\]/.test(l));
      const counts = {}; for (const l of lines) { const k = l.replace(/^\S+ \[\w+\] /, '').replace(/\d+/g, '#').slice(0, 110); counts[k] = (counts[k] || 0) + 1; }
      warns = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([k, n]) => `${n}× ${k}`);
    } catch { }
    const mk = E.marketer?.ms ? Object.entries(E.marketer.ms.posts.reduce((a, x) => (a[x.status] = (a[x.status] || 0) + 1, a), {})).map(([k, v]) => `${k}=${v}`).join(' ') : '';
    const cmds = (E.commander?.history || []).slice(-20).map(c => `${c.status}: ${c.text.slice(0, 80)}`);
    const past = this.s.jobs.slice(-10).map(j => `${j.status}: ${j.title}`);
    return `RUNS (last 25):\n${runs.join('\n')}\n\nUSAGE BY MODEL:\n${usage.join('\n')}\n\nPROJECTS:\n${reg.join('\n')}\n\nCURRENT PROJECT TASKS:\n${tasks.join('\n') || '-'}\n\nMOST FREQUENT WARNINGS/ERRORS:\n${warns.join('\n') || '-'}\n\nMARKETING POSTS: ${mk || '-'}\n\nRECENT OWNER COMMANDS:\n${cmds.join('\n') || '-'}\n\nPAST SELF-UPDATES:\n${past.join('\n') || '-'}`;
  }

  async review() {
    if (this.busy) return;
    this.busy = 'review'; this.s.lastReviewAt = Date.now(); this.save();
    this.engine.log('🧬 Self-review: reading DaAgent\'s own metrics for improvements', 'notify');
    try {
      const r = await this.call({ model: 'opus', cwd: ROOT, tools: 'read', schema: PROPOSALS, effort: 'medium', timeoutMs: 12 * MIN, label: 'Self-review: how can DaAgent work better?',
        system: `You are reviewing DaAgent — an autonomous studio that builds and markets open-source projects inside the leftover time of the owner's Claude windows (Opus plans/reviews, Sonnet builds, Haiku does easy work). You may read its source (read-only) to understand it. Find the few changes with the biggest payoff: fewer tokens per shipped project, fewer failed/stuck tasks and escalations, better project quality, smoother owner experience. Base every proposal on evidence in the metrics. Max 3 proposals, each concrete enough for an engineer to implement (which files, what to change). Skip anything already done (see PAST SELF-UPDATES). If nothing is worth changing, return no proposals.`,
        prompt: `FILES:\n${fileMap(ROOT)}\n\nMETRICS:\n${this.metrics()}` });
      const o = r.structured;
      if (o) {
        this.s.assessment = o.assessment || '';
        const fresh = (o.proposals || []).slice(0, 3).map(p => ({ id: uid(), t: Date.now(), status: 'new', ...p }));
        this.s.proposals.push(...fresh);
        if (fresh.length) this.engine.notify('🧬 DaAgent has ideas to improve itself', fresh.map(p => `• ${p.title}`).join('\n'));
        else this.engine.log('🧬 Self-review: nothing worth changing right now', 'result');
      }
    } finally { this.busy = null; this.save(); this.engine.broadcast(); }
  }
  reviewNow() { if (this.busy) return false; this.s.lastReviewAt = 0; this.review(); return true; }
  decideProposal(id, accept) {
    const p = this.s.proposals.find(x => x.id === id);
    if (!p || p.status !== 'new') return false;
    p.status = accept ? 'accepted' : 'dismissed';
    if (accept) p.jobId = this.request(`${p.title}\n\nWHY: ${p.why}\n\nCHANGE: ${p.change}`, 'review', p.title);
    this.save(); this.engine.broadcast(); return true;
  }

  snapshot() {
    const c = this.cfg();
    return {
      config: c, busy: this.busy, lastReviewAt: this.s.lastReviewAt, nextReviewAt: (this.s.lastReviewAt || 0) + c.reviewEveryDays * DAY, assessment: this.s.assessment,
      proposals: this.s.proposals.filter(p => p.status === 'new').slice(-6),
      jobs: this.s.jobs.filter(j => j.status !== 'discarded').slice(-10).reverse().map(({ dir, ...j }) => ({ ...j, diff: j.diff ? j.diff.slice(0, 20000) : '' })),
      lastApplied: this.s.jobs.filter(x => x.status === 'applied' && x.mergeCommit).at(-1)?.id || null
    };
  }
}

module.exports = { SelfImprover, PROTECTED, runTests, smoke, fileMap, unlinkJunction, sweepSandboxes };
