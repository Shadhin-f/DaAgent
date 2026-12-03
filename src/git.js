// Local git + GitHub (via the official `gh` CLI). If gh is missing or not logged in, projects stay
// local and are published automatically once `gh auth login` is done.
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

function run(cmd, args, cwd, timeout = 120000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) =>
      resolve({ ok: !err, code: err?.code ?? 0, out: String(stdout).trim(), err: String(stderr).trim() || err?.message || '' }));
  });
}

function findGh() {
  const candidates = ['gh', 'C:\\Program Files\\GitHub CLI\\gh.exe', path.join(process.env.LOCALAPPDATA || '', 'Programs', 'GitHub CLI', 'gh.exe')];
  return candidates;
}

let ghPath = null;
async function gh(args, cwd) {
  if (!ghPath) {
    for (const c of findGh()) {
      const r = await run(c, ['--version']);
      if (r.ok) { ghPath = c; break; }
    }
    if (!ghPath) return { ok: false, err: 'gh not installed' };
  }
  return run(ghPath, args, cwd);
}

async function ghStatus(owner) {
  const v = await gh(['api', 'user', '--jq', '.login']);
  if (!v.ok) { ghPath = null; return { ready: false, reason: /not installed/.test(v.err) ? 'GitHub CLI (gh) not installed' : 'gh not logged in — run: gh auth login' }; }
  return { ready: true, login: v.out, owner, matches: v.out.toLowerCase() === owner.toLowerCase() };
}

async function listRepos(owner) {
  const r = await gh(['repo', 'list', owner, '--limit', '300', '--json', 'name,description']);
  if (!r.ok) return [];
  try { return JSON.parse(r.out); } catch { return []; }
}

async function init(dir) {
  if (fs.existsSync(path.join(dir, '.git'))) return;
  await run('git', ['init', '-b', 'main'], dir);
}

/** Fingerprint of the working tree + HEAD: differs after any file change or commit. */
async function treeState(dir) {
  const [h, s] = await Promise.all([run('git', ['rev-parse', 'HEAD'], dir), run('git', ['status', '--porcelain'], dir)]);
  return h.out + '|' + s.out;
}

async function commit(dir, message) {
  await run('git', ['add', '-A'], dir);
  const s = await run('git', ['status', '--porcelain'], dir);
  if (!s.out) return false;
  const r = await run('git', ['commit', '-m', message + '\n\nBuilt autonomously by DaAgent'], dir);
  return r.ok;
}

async function publish(dir, owner, slug, description, visibility = 'public') {
  const full = `${owner}/${slug}`;
  const view = await gh(['repo', 'view', full, '--json', 'url', '--jq', '.url']);
  if (!view.ok) {
    const c = await gh(['repo', 'create', full, `--${visibility}`, '--description', description.slice(0, 340), '--source', dir, '--remote', 'origin', '--push'], dir);
    if (!c.ok) return { ok: false, err: c.err };
  } else {
    const rem = await run('git', ['remote'], dir);
    if (!rem.out.split('\n').includes('origin')) await run('git', ['remote', 'add', 'origin', view.out + '.git'], dir);
    const p = await run('git', ['push', '-u', 'origin', 'HEAD'], dir);
    if (!p.ok) return { ok: false, err: p.err };
  }
  if (visibility === 'public') {   // a repo that was private while in progress becomes public when it ships
    const v = await gh(['repo', 'view', full, '--json', 'visibility', '--jq', '.visibility']);
    if (v.ok && v.out.toUpperCase() !== 'PUBLIC') await gh(['repo', 'edit', full, '--visibility', 'public', '--accept-visibility-change-consequences']);
  }
  return { ok: true, url: `https://github.com/${full}` };
}

async function setTopics(dir, owner, slug, tags = []) {
  const topics = tags.map(t => t.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '')).filter(Boolean).slice(0, 10);
  if (!topics.length) return;
  await gh(['repo', 'edit', `${owner}/${slug}`, ...topics.flatMap(t => ['--add-topic', t])], dir);
}

module.exports = { run, gh, ghStatus, listRepos, init, commit, treeState, publish, setTopics };
