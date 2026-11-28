// Zero-dependency tests for the scheduling policy, model router, window detection and novelty check.
const assert = require('assert');
const { decide } = require('../src/scheduler');
const { route, needsBrief } = require('../src/router');
const { WindowTracker, refineWithLimits } = require('../src/windows');
const { similarity, slugify } = require('../src/pipeline');
const { DEFAULTS } = require('../src/config');

const MIN = 60_000, H = 60 * MIN;
let pass = 0, fail = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('  ✓', name); } catch (e) { fail++; console.log('  ✗', name, '\n    ', e.message); } };
const cfg = structuredClone(DEFAULTS);
const now = Date.parse('2026-11-28T12:00:00Z');

console.log('scheduler');
t('no active window -> run now (idle mode, 30 min budget)', () => {
  const d = decide({ now, block: null, runs: [], cfg });
  assert.equal(d.action, 'run'); assert.equal(d.mode, 'idle'); assert.equal(d.deadline, now + 30 * MIN);
});
t('user window early -> wait until last hour', () => {
  const block = { start: now - H, end: now + 4 * H };
  const d = decide({ now, block, runs: [], cfg });
  assert.equal(d.action, 'wait'); assert.equal(d.nextAt, block.end - H);
});
t('user window last hour, user idle -> run, deadline capped before reset', () => {
  const block = { start: now - 4.5 * H, end: now + 0.5 * H };
  const d = decide({ now, block, lastUserTs: now - 20 * MIN, runs: [], cfg });
  assert.equal(d.action, 'run'); assert.equal(d.mode, 'last-hour'); assert.equal(d.deadline, Math.min(now + 30 * MIN, block.end - 2 * MIN));
});
t('last hour but user actively using Claude -> defer', () => {
  const block = { start: now - 4.5 * H, end: now + 0.5 * H };
  const d = decide({ now, block, lastUserTs: now - 1 * MIN, runs: [], cfg });
  assert.equal(d.action, 'wait'); assert.match(d.reason, /using Claude/);
});
t('already ran in this window -> wait for reset', () => {
  const block = { start: now - 4.5 * H, end: now + 0.5 * H };
  const d = decide({ now, block, runs: [{ start: now - 4.4 * H }], cfg });
  assert.equal(d.action, 'wait'); assert.equal(d.nextAt, block.end);
});
t('weekly cap protection', () => {
  const d = decide({ now, block: null, runs: [], cfg, limits: { sevenDay: 0.9, sevenDayResetsAt: now + 48 * H } });
  assert.equal(d.action, 'wait'); assert.match(d.reason, /Weekly/);
});
t('rate-limited -> wait until reset', () => {
  const d = decide({ now, block: null, runs: [], cfg, limits: { status: 'rejected', fiveHourResetsAt: now + H } });
  assert.equal(d.action, 'wait'); assert.equal(d.nextAt, now + H);
});
t('paused', () => assert.equal(decide({ now, block: null, runs: [], cfg, paused: true }).action, 'wait'));

console.log('router');
t('easy -> haiku, normal -> sonnet, hard -> sonnet (+opus brief)', () => {
  assert.equal(route(1), 'haiku'); assert.equal(route(2), 'haiku'); assert.equal(route(3), 'sonnet'); assert.equal(route(5), 'sonnet');
  assert.ok(needsBrief(5, 0)); assert.ok(!needsBrief(3, 0)); assert.ok(needsBrief(4, 1));
});
t('escalation haiku -> sonnet -> opus', () => {
  assert.equal(route(2, 1), 'sonnet'); assert.equal(route(2, 2), 'opus'); assert.equal(route(4, 1), 'opus'); assert.equal(route(4, 5), 'opus');
});

console.log('windows');
t('blocks split after 5h and tag user vs agent', () => {
  const w = new WindowTracker();
  w.events = [{ ts: now - 9 * H, agent: false }, { ts: now - 8 * H, agent: true }, { ts: now - 2 * H, agent: false }, { ts: now - 1 * H, agent: true }];
  const r = w.compute(now);
  assert.equal(r.blocks.length, 2); assert.equal(r.active.start, now - 2 * H); assert.equal(r.active.end, now + 3 * H);
  assert.equal(r.active.user, 1); assert.equal(r.active.agent, 1); assert.equal(r.lastUserTs, now - 2 * H);
});
t('no recent activity -> no active window', () => {
  const w = new WindowTracker(); w.events = [{ ts: now - 6 * H, agent: false }];
  assert.equal(w.compute(now).active, null);
});
t('rate-limit info corrects window end', () => {
  const b = refineWithLimits({ start: now - H, end: now + 4 * H }, { fiveHourResetsAt: now + 3.5 * H }, now);
  assert.equal(b.end, now + 3.5 * H);
  assert.equal(refineWithLimits(null, { fiveHourResetsAt: now - H }, now), null);
});
t('agent workspace dirs are recognised', () => {
  const w = new WindowTracker();
  const { encode } = require('../src/windows'); const { WORKSPACE } = require('../src/config');
  assert.ok(w.isAgentDir(encode(WORKSPACE + '\\my-proj')));
  assert.ok(!w.isAgentDir(encode(require('../src/config').ROOT)));
});
t('real transcript scan runs', () => { const w = new WindowTracker(); w.scan(Date.now()); const r = w.compute(Date.now()); console.log('     events:', w.events.length, 'active window:', r.active ? new Date(r.active.start).toLocaleTimeString() + ' → ' + new Date(r.active.end).toLocaleTimeString() : 'none'); });

console.log('novelty');
t('similar ideas detected, different ones pass', () => {
  assert.ok(similarity('RepoLens AI code search for repos', 'repolens code search repos') >= 0.6);
  assert.ok(similarity('Pixel habit tracker', 'Kubernetes cost analyzer') < 0.2);
  assert.equal(slugify('My Cool App!!'), 'my-cool-app');
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
