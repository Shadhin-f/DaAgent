// The build pipeline. Each call to step() performs ONE unit of work (one Claude call or one git op),
// so the engine can stop cleanly when the 30-minute budget runs out and resume next window.
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const config = require('./config');
const store = require('./store');
const P = require('./prompts');
const git = require('./git');
const { runClaude } = require('./claude');
const { route, needsBrief, EFFORT } = require('./router');
const portfolio = require('./portfolio');
const gate = require('./gate');

const PHASES = ['research', 'ideate', 'architect', 'scaffold', 'build', 'review', 'fix', 'polish', 'publish', 'done'];
const WEIGHT = { research: 4, ideate: 4, architect: 8, scaffold: 14, build: 44, review: 6, fix: 10, polish: 6, publish: 4 };
const LAB = path.join(config.WORKSPACE, '_lab');
const CTX_DIR = path.join(config.DATA, 'contexts');
fs.mkdirSync(LAB, { recursive: true });
fs.mkdirSync(CTX_DIR, { recursive: true });

class LimitError extends Error { constructor(l) { super('Claude usage limit reached'); this.limits = l; } }
class BudgetStop extends Error { constructor() { super('Session budget used'); } }

const STOP = new Set('the a an and or for with your you that this from into tool tools app open source based local using simple fast'.split(' '));
const words = (s) => new Set(String(s).toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length > 2 && !STOP.has(w)));
function similarity(a, b) {
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return 0;
  let inter = 0; for (const w of A) if (B.has(w)) inter++;
  return inter / Math.min(A.size, B.size);
}
const slugify = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'project';

class Pipeline {
  constructor(engine) { this.engine = engine; }

  get cfg() { return config.get(); }
  log(msg, level = 'info', extra) { this.engine.log(msg, level, extra); }

  newProject() {
    return { id: Date.now().toString(36), name: 'Scouting trends…', slug: null, phase: 'research', createdAt: Date.now(),
      tasks: [], notes: [], reviewRound: 0, progress: 0, repoUrl: null, published: false, cost: 0, phaseAt: Date.now() };
  }

  setPhase(p, phase) {
    p.phase = phase; p.phaseAt = Date.now();
    this.engine.event('phase', { phase, project: p.name });
    this.updateProgress(p);
  }

  updateProgress(p) {
    let pct = 0;
    for (const ph of PHASES) {
      if (ph === p.phase) {
        if (ph === 'build') {
          const b = p.tasks.filter(t => t.kind !== 'fix');
          pct += WEIGHT.build * (b.length ? b.filter(t => t.status !== 'pending').length / b.length : 0);
        }
        break;
      }
      pct += WEIGHT[ph] || 0;
    }
    p.progress = Math.min(100, Math.round(pct));
    this.engine.series(p);
  }

  note(p, line) {
    if (!line) return;
    p.notes.push(`${new Date().toISOString().slice(5, 16).replace('T', ' ')} ${line.slice(0, 220)}`);
    if (p.notes.length > 14) p.notes = p.notes.slice(-14);
    this.writeContext(p);
  }

  // The small, always-current memory each worker receives (instead of long transcripts).
  context(p) {
    const i = p.idea || {}, pl = p.plan || {};
    const done = p.tasks.filter(t => t.status === 'done').map(t => t.title);
    const dir = (p.directives || []).slice(-6);
    return [
      dir.length ? `OWNER DIRECTIVES (highest priority — follow these over the plan):\n${dir.map(d => '  ! ' + d.text).join('\n')}` : '',
      `# ${i.name || p.name} — ${i.tagline || ''}`,
      i.pitch ? `Pitch: ${i.pitch}` : '',
      i.stack ? `Stack: ${i.stack}` : '',
      pl.summary ? `Architecture: ${pl.summary}` : '',
      pl.structure ? `Structure:\n${pl.structure.slice(0, 14).map(s => '  ' + s).join('\n')}` : '',
      pl.run_command ? `Run: ${pl.run_command} | Test: ${pl.test_command}` : '',
      done.length ? `Done: ${done.join('; ')}` : '',
      p.notes.length ? `Recent log:\n${p.notes.slice(-8).map(n => '  ' + n).join('\n')}` : ''
    ].filter(Boolean).join('\n').slice(0, 3800);
  }
  writeContext(p) { if (p.slug) try { fs.writeFileSync(path.join(CTX_DIR, p.slug + '.md'), this.context(p)); } catch { } }

  // ---- Claude call wrapper with budget, usage and limit handling
  async call(p, run, opts) {
    const left = run.hardDeadline - Date.now();
    if (left < 60_000) throw new BudgetStop();
    this.engine.setActivity({ model: opts.model, label: opts.label, since: Date.now() });
    this.log(`${opts.model.toUpperCase()} → ${opts.label}`, 'agent', { model: opts.model });
    const res = await runClaude({ ...opts, timeoutMs: Math.min(opts.timeoutMs || Infinity, left),
      onEvent: (ev) => {
        if (ev.kind === 'limits') this.engine.setLimits(ev.limits);
        else this.engine.agentEvent(ev);
      } });
    this.engine.setActivity(null);
    this.engine.addUsage(res.usage, res.cost);
    if (p) p.cost = (p.cost || 0) + res.cost;
    run.calls = (run.calls || 0) + 1;
    if (res.limited) throw new LimitError(res.limits);
    if (!res.ok && this.engine.stopRequested && !this.engine.state.paused) throw new BudgetStop(); // aborted: don't count as a failed attempt
    if (!res.ok) this.log(`${opts.label} ${res.timedOut ? 'stopped at budget' : 'failed'}: ${res.error || ''}`.slice(0, 300), 'warn');
    else if (res.summary) this.log(res.summary, 'result', { model: opts.model });
    return res;
  }

  verify(p) {
    const cmd = p.plan?.test_command;
    if (!cmd || /^\s*$/.test(cmd)) return Promise.resolve({ ok: true, tail: '' });
    return new Promise((resolve) => {
      exec(cmd, { cwd: p.dir, timeout: this.cfg.build.verifyTimeoutMinutes * 60_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024, env: { ...process.env, CI: '1' } },
        (err, out, errOut) => resolve({ ok: !err, tail: (String(out) + '\n' + String(errOut)).trim().slice(-1500) }));
    });
  }

  // ---- one unit of work
  async step(p, run) {
    const cfg = this.cfg;
    switch (p.phase) {
      case 'research': {
        const st = this.engine.state;
        const fresh = st.trends && Date.now() - st.trends.at < cfg.research.cacheHours * 3600_000;
        if (!fresh) {
          const r = await this.call(p, run, { label: 'Trend research', model: 'sonnet', cwd: LAB, tools: 'web', schema: P.S.research,
            effort: EFFORT.research, system: P.WORKER_SYSTEM('trend researcher'), prompt: P.research(this.engine.scout?.trendHint()) });
          if (!r.structured?.trends) return this.log('Research returned nothing usable — retrying next step', 'warn');
          st.trends = { at: Date.now(), ...r.structured };
          const top = [...r.structured.trends].sort((a, b) => b.heat - a.heat).slice(0, 3);
          this.engine.notify('📡 Trend radar updated', top.map(t => `🔥 ${t.title}`).join('\n'));
        } else this.log('Using cached trend research', 'info');
        return this.setPhase(p, 'ideate');
      }

      case 'ideate': {
        const reg = this.engine.registry;
        const gh = await git.listRepos(cfg.github.owner);
        const existing = [...reg.map(r => `${r.slug}: ${r.tagline || r.pitch || ''}`), ...gh.map(r => `${r.name}: ${r.description || ''}`)].slice(0, 120);
        let idea = null, avoid = '';
        for (let attempt = 0; attempt < 3 && !idea; attempt++) {
          const r = await this.call(p, run, { label: 'Inventing a new project', model: 'opus', cwd: LAB, tools: 'none', schema: P.S.idea, effort: EFFORT.ideate,
            prompt: P.ideate({ trends: this.engine.state.trends, interests: cfg.interests, stackHints: cfg.stackHints, existing, inbox: this.engine.state.inbox || [], avoid }) });
          const cand = r.structured;
          if (!cand?.name) continue;
          cand.slug = slugify(cand.slug || cand.name);
          const text = `${cand.name} ${cand.tagline} ${cand.tags?.join(' ')}`;
          const clash = [...reg.map(x => ({ slug: x.slug, text: `${x.name} ${x.tagline} ${(x.tags || []).join(' ')}` })), ...gh.map(x => ({ slug: x.name, text: `${x.name} ${x.description}` }))]
            .find(x => x.slug.toLowerCase() === cand.slug || similarity(text, x.text) >= 0.6);
          if (clash) { avoid += `${cand.name} (≈ ${clash.slug}); `; this.log(`Rejected "${cand.name}" — too close to ${clash.slug}`, 'warn'); continue; }
          idea = cand;
        }
        if (!idea) return this.log('No sufficiently novel idea this round — will retry', 'warn');
        let slug = idea.slug, n = 2;
        while (fs.existsSync(path.join(config.WORKSPACE, slug))) slug = `${idea.slug}-${n++}`;
        Object.assign(p, { idea, slug, name: idea.name, dir: path.join(config.WORKSPACE, slug) });
        fs.mkdirSync(p.dir, { recursive: true });
        if (this.engine.state.inbox?.length) this.engine.state.inbox = this.engine.state.inbox.filter(i => similarity(i, `${idea.name} ${idea.pitch}`) < 0.3);
        this.engine.upsertRegistry(p, 'building');
        this.note(p, `Idea chosen: ${idea.name} — ${idea.tagline}`);
        this.engine.notify(`💡 New project: ${idea.name}`, `${idea.tagline}\nWhy now: ${idea.why_now}`.slice(0, 250));
        return this.setPhase(p, 'architect');
      }

      case 'architect': {
        const r = await this.call(p, run, { label: 'Architecting the MVP', model: 'opus', cwd: p.dir, tools: 'none', schema: P.S.plan, effort: EFFORT.architect,
          prompt: P.architect(p.idea, cfg.build.maxTasks) });
        if (!r.structured?.tasks?.length) return this.log('Plan was empty — retrying', 'warn');
        p.plan = r.structured;
        p.tasks = p.plan.tasks.slice(0, cfg.build.maxTasks).map(t => ({ ...t, kind: 'build', status: 'pending', attempts: 0 }));
        fs.writeFileSync(path.join(p.dir, 'PLAN.md'), this.planMd(p));
        this.note(p, `Plan: ${p.tasks.length} tasks — ${p.plan.summary.slice(0, 120)}`);
        return this.setPhase(p, 'scaffold');
      }

      case 'scaffold': {
        await git.init(p.dir);
        const r = await this.call(p, run, { label: 'Opus building the base', model: 'opus', cwd: p.dir, tools: 'build', effort: EFFORT.scaffold,
          system: P.WORKER_SYSTEM('lead architect (building the base)'), prompt: P.scaffold(this.planMd(p)) });
        if (r.timedOut) { await git.commit(p.dir, 'wip: base scaffold (in progress)'); return; }
        const v = await this.verify(p);
        this.note(p, `Base built${v.ok ? '' : ' (verification failing)'}: ${r.summary}`);
        await git.commit(p.dir, `chore: base scaffold for ${p.name}`);
        await this.publishRepo(p, false);
        return this.setPhase(p, 'build');
      }

      case 'build':
      case 'fix': {
        if (p.awaitingOwner) { run.holdOnly = true; return; }
        const kind = p.phase === 'build' ? 'build' : 'fix';
        const task = p.tasks.find(t => t.kind === kind && gate.eligible(t));
        if (!task) {
          const waiting = p.tasks.filter(t => t.kind === kind && t.status === 'pending');
          if (waiting.length) { run.holdOnly = true; this.log(`${waiting.length} task(s) stalled: retrying next window with a fresh approach`, 'info'); return; }
          const dropped = p.tasks.filter(t => t.status === 'skipped');   // older versions skipped tasks; nothing is dropped any more
          if (dropped.length) {
            dropped.forEach(t => Object.assign(t, { status: 'pending', attempts: 1, briefed: false }));
            this.note(p, `Reopened ${dropped.length} skipped task(s): a project ships only when finished`);
            return this.setPhase(p, dropped.some(t => t.kind === 'build') ? 'build' : 'fix');
          }
          return this.setPhase(p, 'review');   // after fixes too: every fix round is re-reviewed
        }
        await this.doTask(p, task, run);
        return this.updateProgress(p);
      }

      case 'review': {
        if (p.awaitingOwner) { run.holdOnly = true; return; }
        const r = await this.call(p, run, { label: 'Opus reviewing the build', model: 'opus', cwd: p.dir, tools: 'review', schema: P.S.review, effort: EFFORT.review,
          system: P.WORKER_SYSTEM('reviewer (read-only: do not edit files)'), prompt: P.review(this.context(p), p.plan.test_command, p.tasks.filter(t => t.kind === 'build').map(t => t.title)) });
        const rv = r.structured;
        if (!rv) return this.log('Review produced no verdict — retrying', 'warn');
        p.reviewRound++;
        p.lastReview = { score: rv.score, ready: rv.ready, verdict: rv.verdict };
        const { issues, ready } = gate.judgeReview(rv, this.cfg.build.minScore);
        if (!ready && p.reviewRound >= this.cfg.build.maxReviewRounds) {
          p.awaitingOwner = true;
          this.block(p, `Still not ready after ${p.reviewRound} review rounds (${rv.score}/10): ${(rv.verdict || '').slice(0, 160)}`);
          return;
        }
        issues.forEach((i, n) => p.tasks.push({ id: `F${p.reviewRound}.${n + 1}`, kind: 'fix', status: 'pending', attempts: 0, title: i.title,
          detail: `${i.file ? `File: ${i.file}. ` : ''}${i.guidance}`, guidance: i.guidance, difficulty: i.difficulty || 3, acceptance: 'Issue resolved and test_command passes' }));
        this.note(p, `Review #${p.reviewRound}: ${rv.score}/10, ${issues.length} fixes${ready ? ', ready' : ''}`);
        return this.setPhase(p, ready ? 'polish' : 'fix');
      }

      case 'polish': {
        if (!p.polished) {
          const author = (await git.run('git', ['config', 'user.name'], p.dir)).out || this.cfg.github.owner;
          await this.call(p, run, { label: 'Haiku writing README, license & logo', model: 'haiku', cwd: p.dir, tools: 'write',
            system: P.WORKER_SYSTEM('docs writer'), prompt: P.polish(p.idea, p.plan.run_command, author) });
          p.polished = true;
          await git.commit(p.dir, 'docs: README, license and logo');
          return;
        }
        const ba = (this.engine.state.browserAssets ||= { fails: 0 });
        if (cfg.assets.useBrowser && !p.browserAssetsTried && ba.fails < 2 && run.deadline - Date.now() > 12 * 60_000) {
          p.browserAssetsTried = true;
          const assetsDir = path.join(p.dir, 'assets');
          const before = fs.existsSync(assetsDir) ? new Set(fs.readdirSync(assetsDir)) : new Set();
          const r = await this.call(p, run, { label: 'Generating logo via ChatGPT/Gemini (browser)', model: 'sonnet', cwd: p.dir, tools: 'write', chrome: true, timeoutMs: 7 * 60_000,
            system: 'You are a DaAgent asset designer working autonomously. Only use the browser for image generation on ChatGPT or Gemini. You may copy the generated image from the Downloads folder into ./assets/. Never enter credentials or change settings. End with "SUMMARY: ..."',
            prompt: P.browserAssets(p.idea) });
          const produced = fs.existsSync(assetsDir) && fs.readdirSync(assetsDir).some(f => !before.has(f) && /^logo-ai\./i.test(f));
          this.note(p, `Browser assets: ${r.summary || (r.ok ? 'done' : 'skipped')}`);
          if (produced) {
            ba.fails = 0;
            await git.commit(p.dir, 'assets: AI-generated logo');
          } else {
            ba.fails++;
            if (ba.fails >= 2) {
              config.update({ assets: { useBrowser: false } });
              this.engine.notify('🖼 Browser logo generation turned off', 'It timed out twice in a row, so DaAgent disabled it to stop wasting session time. Re-enable it in Settings if you want to retry.');
            }
          }
          return;
        }
        return this.setPhase(p, 'publish');
      }

      case 'publish': {
        if (!p.gateOk) {   // the completion gate: nothing ships unfinished
          const problems = await this.gate(p);
          if (problems.length) {
            if ((p.gateRounds || 0) >= this.cfg.build.maxGateRounds) {
              p.awaitingOwner = true;
              this.block(p, `Final checks still failing after ${p.gateRounds} rounds: ${problems.map(x => x.title).join('; ')}`);
              return;
            }
            p.gateRounds = (p.gateRounds || 0) + 1;
            problems.forEach((x, n) => p.tasks.push({ id: `G${p.gateRounds}.${n + 1}`, kind: 'fix', status: 'pending', attempts: 0, title: x.title,
              detail: x.guidance, guidance: x.guidance, difficulty: x.difficulty, acceptance: 'The check passes and test_command passes' }));
            this.note(p, `Completion gate failed: ${problems.map(x => x.title).join('; ')}`);
            return this.setPhase(p, 'fix');
          }
          p.gateOk = true; p.blocked = null;
          this.note(p, 'Completion gate passed: tests green, no unfinished code, README accurate');
        }
        await git.commit(p.dir, `release: ${p.name} MVP`);
        const ok = await this.publishRepo(p, true);
        if (ok && !p.siteUrl) {   // add it to the portfolio site; a failure here must never block shipping
          try {
            const r = await portfolio.publishProject(p, (o) => this.call(p, run, o), (m) => this.log(m));
            if (r.ok) { p.siteUrl = r.url; this.log(`Portfolio updated: ${r.url}`, 'result'); }
            else if (!r.skipped) this.log(`Portfolio not updated: ${r.err}`.slice(0, 300), 'warn');
          } catch (e) {
            if (e instanceof LimitError || e instanceof BudgetStop) throw e;   // resume this phase next window
            this.log(`Portfolio failed: ${e.message}`.slice(0, 300), 'warn');
          }
        }
        this.engine.upsertRegistry(p, 'shipped');
        this.setPhase(p, 'done');
        p.progress = 100;
        const how = p.plan?.run_command ? `\nTry it: ${p.plan.run_command}` : '';
        this.engine.notify(`🚀 ${p.name} is ready to test`, `${p.idea.tagline}${how}\n${ok ? p.repoUrl : 'Local: ' + p.dir}${p.siteUrl ? '\nPortfolio: ' + p.siteUrl : ''}`, p.repoUrl || p.dir);
        return;
      }
    }
  }

  async doTask(p, task, run) {
    if (needsBrief(task.difficulty, task.attempts) && !task.briefed) {
      const b = await this.call(p, run, { label: `Opus brief: ${task.title}`, model: 'opus', cwd: p.dir, tools: 'read', effort: EFFORT.brief,
        system: P.WORKER_SYSTEM('lead engineer (read-only)'), prompt: P.brief(task, this.context(p), task.lastError) });
      if (b.ok) { task.guidance = b.text.replace(/SUMMARY:.*$/is, '').trim().slice(0, 2000); task.briefed = true; }
    }
    const model = route(task.difficulty, task.attempts);
    task.model = model;
    const before = await git.treeState(p.dir);
    const r = await this.call(p, run, { label: `${task.id} ${task.title}`, model, cwd: p.dir, tools: 'build', effort: EFFORT[task.kind],
      system: P.WORKER_SYSTEM(task.kind === 'fix' ? 'fixer' : 'builder'), prompt: P.build(task, this.context(p), p.plan.test_command, task.lastError) });
    if (r.timedOut) { await git.commit(p.dir, `wip: ${task.title}`); return; } // resume next window, attempt not counted
    const v = await this.verify(p);
    // a task only counts when the code really changed (or the worker shows it was already done):
    // a worker that was blocked from editing must not tick the box with a write-up of the fix
    const changed = (await git.treeState(p.dir)) !== before;
    const already = /ALREADY DONE/i.test(r.summary || r.text || '');
    if (r.ok && v.ok && !changed && !already) r.error = 'No project files were changed. ' + (r.summary || r.text || '').slice(0, 400);
    if (r.ok && v.ok && (changed || already)) {
      task.status = 'done';
      this.note(p, `✓ ${task.id} ${task.title} [${model}] ${r.summary}`);
      await git.commit(p.dir, `${task.kind === 'fix' ? 'fix' : 'feat'}: ${task.title}`);
      run.tasksDone = (run.tasksDone || 0) + 1;
    } else {
      task.attempts++;
      task.lastError = String(v.ok ? r.error || 'the worker did not finish' : v.tail).slice(-1200);
      this.note(p, `✗ ${task.id} attempt ${task.attempts} failed [${model}] → escalating`);
      if (task.attempts >= this.cfg.build.maxAttemptsPerTask) {   // never skip: retry next window with a stronger model and a fresh brief
        Object.assign(task, gate.stall(task, run.hardDeadline));
        this.note(p, `⏸ ${task.id} stalled (${task.stalls}x): retrying next window`);
        if (task.stalls >= this.cfg.build.maxStalls) this.block(p, `"${task.title}" has failed in ${task.stalls} windows`);
      }
      await git.commit(p.dir, `wip: ${task.title} (attempt ${task.attempts})`);
    }
  }

  /** Final checks. Returns a list of problems; empty means the project is finished. */
  async gate(p) {
    const problems = [];
    const v = await this.verify(p);
    if (!v.ok) problems.push({ title: 'Make the test suite pass', difficulty: 3, guidance: `The test command ${p.plan?.test_command} fails:\n${v.tail}` });
    const stubs = gate.scanStubs(p.dir);
    if (stubs.length) problems.push({ title: 'Finish or remove unfinished code', difficulty: 4,
      guidance: 'These lines mark features that are not built yet. Implement each one properly. Only if it is clearly out of scope, remove it and every reference to it (CLI flags, docs, exports).\n' + stubs.map(s => `- ${s.file}:${s.line}  ${s.text}`).join('\n') });
    let readme = ''; try { readme = fs.readFileSync(path.join(p.dir, 'README.md'), 'utf8'); } catch { }
    if (!readme.trim()) problems.push({ title: 'Write the README', difficulty: 2, guidance: 'README.md is missing. Write it from the real behavior: pitch, install, exact commands, examples.' });
    const stale = gate.staleReadme(readme);
    if (stale.length) problems.push({ title: 'Make the README accurate', difficulty: 2,
      guidance: 'The README still describes the project as unfinished. Run the real commands, then rewrite the status text to say what works now:\n' + stale.map(s => '- ' + s).join('\n') });
    return problems;
  }

  /** Tell the owner a project is stuck. It is never shipped unfinished and DaAgent keeps retrying each window. */
  block(p, reason) {
    if (p.blocked?.reason === reason) return;
    p.blocked = { reason, at: Date.now() };
    this.log(`🛑 ${p.name} is stuck: ${reason}`, 'warn');
    this.engine.notify(`🛑 ${p.name} needs you`, `${reason}\nIt will not ship until it is finished. Send a directive to steer it, or shelve it.`);
  }

  async publishRepo(p, final) {
    const cfg = this.cfg;
    if (!cfg.github.enabled) return false;
    const s = await git.ghStatus(cfg.github.owner);
    this.engine.state.github = s;
    if (!s.ready) { this.log(`GitHub: ${s.reason} — kept local, will publish later`, 'warn'); p.published = false; return false; }
    const r = await git.publish(p.dir, cfg.github.owner, p.slug, `${p.idea.tagline} — built autonomously by DaAgent`, final ? cfg.github.visibility : 'private');   // work in progress stays private until it ships
    if (!r.ok) { this.log(`GitHub push failed: ${r.err}`.slice(0, 300), 'warn'); return false; }
    if (!p.repoUrl) this.log(`Repo live: ${r.url}`, 'result');
    p.repoUrl = r.url; p.published = true;
    if (final) await git.setTopics(p.dir, cfg.github.owner, p.slug, [...(p.idea.tags || []), 'daagent', 'ai-generated']);
    this.engine.upsertRegistry(p);
    return true;
  }

  planMd(p) {
    const i = p.idea, pl = p.plan;
    return `# ${i.name}\n> ${i.tagline}\n\n${i.pitch}\n\n**Why now:** ${i.why_now}\n\n**Stack:** ${i.stack}\n\n## MVP features\n${i.mvp_features.map(f => `- ${f}`).join('\n')}\n` +
      (pl ? `\n## Architecture\n${pl.summary}\n\n## Structure\n${pl.structure.map(s => `- ${s}`).join('\n')}\n\n- Run: \`${pl.run_command}\`\n- Test: \`${pl.test_command}\`\n\n## Tasks\n${pl.tasks.map(t => `- [${t.id}] (d${t.difficulty}) ${t.title} — ${t.detail}`).join('\n')}\n` : '');
  }
}

module.exports = { Pipeline, PHASES, LimitError, BudgetStop, similarity, slugify };
