// Portfolio site: when DaAgent ships a project it measures the repo, has a model write an honest
// entry (pros, cons, usefulness), upserts it into the ledger site's data.js, and pushes (GitHub Pages redeploys).
// Nothing here may block shipping: callers wrap publishProject() in try/catch for everything but budget errors.
const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const config = require('./config');
const git = require('./git');

const CODE_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.go', '.rs', '.java', '.cs', '.cpp', '.c', '.h', '.rb', '.php', '.swift', '.kt']);
const SKIP_DIR = new Set(['node_modules', 'dist', 'build', '.git', 'coverage', '.venv', 'venv', '__pycache__', '.next', 'target', '.carabiner', '.tracepaper']);
const SEED_DIR = path.join(config.ROOT, 'portfolio');
const SITE_FILES = ['index.html', 'styles.css', 'app.js', 'data.js'];

const STATUS_LABELS = ['Complete', 'Mostly complete', 'Early build'];

const SCHEMA = {
  type: 'object',
  required: ['category', 'statusLabel', 'what', 'who', 'try', 'pros', 'cons', 'verified', 'usefulness', 'verdict'],
  properties: {
    category: { type: 'string' },
    statusLabel: { type: 'string', enum: STATUS_LABELS },
    what: { type: 'string', description: '2 sentences, what it is and how it works' },
    who: { type: 'string', description: 'one sentence, the specific person who benefits' },
    try: { type: 'array', items: { type: 'string' }, description: '1-3 exact commands that work from the repo root' },
    pros: { type: 'array', items: { type: 'string' }, description: '3-5 concrete strengths' },
    cons: { type: 'array', items: { type: 'string' }, description: '3-5 real gaps found by reading the code and docs' },
    verified: { type: 'array', items: { type: 'string' }, description: 'things you actually ran or confirmed' },
    usefulness: { type: 'integer', minimum: 1, maximum: 5 },
    verdict: { type: 'string', description: '1-2 sentences: who should use it now and what to fix first' }
  }
};

function prompt(p, m) {
  return `You are writing the portfolio entry for a project DaAgent just built. The reader is a developer deciding whether to trust and use it. Be accurate and candid: this page is public and a flattering page that hides gaps is worse than useless.

PROJECT: ${p.name}: ${p.idea?.tagline || ''}
Pitch: ${p.idea?.pitch || ''}
Run: ${p.plan?.run_command || '?'}  Test: ${p.plan?.test_command || '?'}
MEASURED (by DaAgent, not by you): tests passing = ${m.tests ?? 'could not be read'}, test command exit ${m.testsOk ? 'ok' : 'failed'}, commits = ${m.commits}, source lines = ${m.srcLoc}, test lines = ${m.testLoc}.

Read README.md, PLAN.md (if present) and the main source files. Then fill the schema. Rules:
- Every claim must be something you saw in the code, docs or by running it. Do not invent features, numbers or results.
- cons: name real gaps. Look for unimplemented stubs ("not implemented"), features the README promises but the code lacks, stale README text, untested areas, platform limits, missing recipes or examples. Never write a con like "could be improved".
- statusLabel: "Complete" only if every planned feature works; "Mostly complete" if the core works with named gaps; "Early build" if the main commands are not usable yet.
- usefulness 1-5 for a developer who would actually use this. 3 is average. Do not default to 4.
- Plain words, short sentences, no em-dash asides, no hype.
Do not modify any file.`;
}

// ---------- measuring
function countCode(dir) {
  let src = 0, test = 0;
  const walk = (d, inTest) => {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) { if (!SKIP_DIR.has(e.name)) walk(full, inTest || /^(tests?|__tests__|spec|specs)$/i.test(e.name)); continue; }
      if (!CODE_EXT.has(path.extname(e.name).toLowerCase())) continue;
      let n = 0; try { n = fs.readFileSync(full, 'utf8').split(/\r?\n/).filter(l => l.trim()).length; } catch { continue; }
      if (inTest || /\.(test|spec)\./i.test(e.name) || /^test_/.test(e.name)) test += n; else src += n;
    }
  };
  walk(dir, false);
  return { srcLoc: src, testLoc: test };
}

/** Pure: pull a passed-test count out of runner output (vitest, jest, pytest, node:test, TAP). */
function parseTestCount(out) {
  const s = String(out).replace(/\x1b\[[0-9;]*m/g, '');
  const pats = [/Tests\s+(?:\d+\s+failed\s*\|\s*)?(\d+)\s+passed/i, /# pass (\d+)/i, /(\d+)\s+passed/i, /passing\s*\((\d+)/i, /Ran\s+(\d+)\s+tests?/i];
  for (const re of pats) { const m = s.match(re); if (m) return +m[1]; }
  const ticks = (s.match(/^\s*[✓✔]/gm) || []).length;
  return ticks || null;
}

function runTests(dir, cmd) {
  if (!cmd) return Promise.resolve({ ok: false, tests: null });
  return new Promise((resolve) => {
    exec(cmd, { cwd: dir, timeout: 5 * 60_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, CI: '1' } },
      (err, out, errOut) => resolve({ ok: !err, tests: parseTestCount(String(out) + '\n' + String(errOut)) }));
  });
}

async function measure(dir, testCommand) {
  const loc = countCode(dir);
  const c = await git.run('git', ['rev-list', '--count', 'HEAD'], dir);
  const t = await runTests(dir, testCommand);
  return { ...loc, commits: c.ok ? +c.out || 0 : 0, tests: t.tests, testsOk: t.ok };
}

// ---------- data.js round trip
function parseData(text) {
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('data.js: no JSON object found');
  return JSON.parse(text.slice(a, b + 1));
}
function serializeData(obj) {
  return "// Written by DaAgent (src/portfolio.js). Strict JSON after the first '=' so it can be parsed and updated automatically.\n" +
    '// Figures: tests passed, commits and non-blank lines of code, measured when each project shipped.\n' +
    'window.PORTFOLIO = ' + JSON.stringify(obj, null, 2) + ';\n';
}
/** Pure: insert or replace the project with the same slug; keeps order, new ones go last. */
function upsert(data, entry, today = new Date().toISOString().slice(0, 10)) {
  const out = { ...data, projects: [...(data.projects || [])], generated: today };
  const i = out.projects.findIndex(x => x.slug === entry.slug);
  if (i >= 0) out.projects[i] = { ...entry, stack: entry.stack?.length ? entry.stack : out.projects[i].stack || [] }; else out.projects.push(entry);
  return out;
}

function cleanList(a, max) { return (Array.isArray(a) ? a : []).map(x => String(x).trim()).filter(Boolean).slice(0, max); }

/** Pure: merge the model's editorial fields with measured facts into a site entry. */
function makeEntry(p, owner, m, ai) {
  const label = STATUS_LABELS.includes(ai.statusLabel) ? ai.statusLabel : 'Early build';
  return {
    slug: p.slug, name: p.name, category: String(ai.category || p.idea?.category || 'Developer tooling').slice(0, 60),
    status: label === 'Early build' ? 'wip' : 'shipped', statusLabel: label,
    tagline: p.idea?.tagline || '', what: String(ai.what || '').trim(), who: String(ai.who || '').trim(),
    try: cleanList(ai.try, 3), stack: cleanList(String(p.idea?.stack || '').split(/[,+/·]|\band\b/), 7),
    stats: { tests: m.tests, commits: m.commits, srcLoc: m.srcLoc, testLoc: m.testLoc, rules: null },
    verified: cleanList(ai.verified, 5), pros: cleanList(ai.pros, 6), cons: cleanList(ai.cons, 6),
    usefulness: Math.min(5, Math.max(1, Math.round(+ai.usefulness || 3))), verdict: String(ai.verdict || '').trim(),
    links: { repo: p.repoUrl || `https://github.com/${owner}/${p.slug}` }
  };
}

// ---------- the ledger repo
const cfg = () => config.get().portfolio || {};
const ledgerDir = () => cfg().dir || path.join(config.WORKSPACE, cfg().repo || 'daagent-ledger');
const siteUrl = (owner, repo, slug) => `https://${owner.toLowerCase()}.github.io/${repo}/${slug ? '#' + slug : ''}`;

async function ensureLedger(owner, repo) {
  const dir = ledgerDir();
  if (fs.existsSync(path.join(dir, '.git'))) return { ok: true, dir };
  const view = await git.gh(['repo', 'view', `${owner}/${repo}`, '--json', 'url']);
  if (view.ok) {
    const c = await git.gh(['repo', 'clone', `${owner}/${repo}`, dir]);
    return c.ok ? { ok: true, dir } : { ok: false, err: c.err };
  }
  // first run: seed a new site repo from the portfolio/ template shipped with DaAgent
  fs.mkdirSync(dir, { recursive: true });
  for (const f of SITE_FILES) fs.copyFileSync(path.join(SEED_DIR, f), path.join(dir, f));
  fs.writeFileSync(path.join(dir, '.nojekyll'), '');
  fs.writeFileSync(path.join(dir, 'README.md'), `# DaAgent Ledger\n\nProjects built autonomously by DaAgent, with measured results, pros, cons and usefulness.\nStatic site, no build step. DaAgent updates data.js automatically when it ships a project.\n`);
  await git.init(dir);
  await git.commit(dir, 'Seed DaAgent Ledger site');
  const r = await git.publish(dir, owner, repo, 'Portfolio of projects built autonomously by DaAgent', 'public');
  return r.ok ? { ok: true, dir } : { ok: false, err: r.err };
}

/** Writes the entry into the ledger repo, pushes, and makes sure Pages is on. Returns { ok, url }. */
async function pushEntry(entry, owner) {
  const repo = cfg().repo || 'daagent-ledger';
  const L = await ensureLedger(owner, repo);
  if (!L.ok) return { ok: false, err: L.err };
  await git.run('git', ['pull', '--rebase', '--autostash'], L.dir).catch(() => { });
  const file = path.join(L.dir, 'data.js');
  const data = upsert(fs.existsSync(file) ? parseData(fs.readFileSync(file, 'utf8')) : { owner, projects: [] }, entry);
  fs.writeFileSync(file, serializeData(data));
  await git.commit(L.dir, `Ledger: ${entry.name} (${entry.statusLabel})`);
  const push = await git.run('git', ['push', '-u', 'origin', 'HEAD'], L.dir);
  if (!push.ok) return { ok: false, err: push.err };
  await git.gh(['api', '-X', 'POST', `repos/${owner}/${repo}/pages`, '-f', 'source[branch]=main', '-f', 'source[path]=/']).catch(() => { }); // already enabled is fine
  return { ok: true, url: siteUrl(owner, repo, entry.slug) };
}

/**
 * Full flow for one shipped project. `call(opts)` runs one model call (pipeline.call bound to the run budget,
 * or runClaude directly from the CLI script) and returns { ok, structured }.
 */
async function publishProject(p, call, log = () => { }) {
  const c = cfg();
  if (c.enabled === false) return { ok: false, skipped: true };
  const owner = config.get().github.owner;
  const m = await measure(p.dir, p.plan?.test_command);
  log(`Portfolio: measured ${m.tests ?? '?'} tests, ${m.commits} commits, ${m.srcLoc} source lines`);
  const r = await call({ label: `Portfolio entry: ${p.name}`, model: 'sonnet', cwd: p.dir, tools: 'read', schema: SCHEMA, timeoutMs: 8 * 60_000,
    system: 'You are a candid technical writer. You run autonomously and never ask questions.', prompt: prompt(p, m) });
  if (!r.structured) return { ok: false, err: 'model returned no usable entry' };
  const res = await pushEntry(makeEntry(p, owner, m, r.structured), owner);
  return res;
}

module.exports = { measure, countCode, parseTestCount, parseData, serializeData, upsert, makeEntry, pushEntry, publishProject, siteUrl, SCHEMA, STATUS_LABELS };
