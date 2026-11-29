// Completion gate: DaAgent ships a project only when it is finished. These are the pure checks behind that rule.
// A project is carried across as many Claude windows as it needs; nothing here ever lowers the bar to fit a window.
const fs = require('fs');
const path = require('path');

const CODE_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.go', '.rs', '.java', '.cs', '.rb', '.php']);
const SKIP_DIR = new Set(['node_modules', 'dist', 'build', '.git', 'coverage', '.venv', 'venv', '__pycache__', '.next', 'target']);
const TEST_DIR = /^(tests?|__tests__|spec|specs|fixtures?)$/i;
// markers that mean "this feature is not built yet"
const STUB = /\b(is|are) not (yet )?implemented\b|\bnot implemented yet\b|NotImplemented(Error)?\b|\bunimplemented!\s*\(|todo!\s*\(|throw new Error\(\s*['"`]\s*TODO|\bTODO:?\s*implement/i;
// README wording that says the project is a work in progress
const STALE = /\bbase scaffold(ing)?\b|landing per the task plan|\bwork in progress\b|\bunder construction\b|\bcoming soon\b|\bnot implemented yet\b|\bscaffold only\b/i;

/** Finds unfinished-code markers in source files (tests and fixtures are ignored). Returns [{file, line, text}], capped. */
function scanStubs(dir, max = 12) {
  const hits = [];
  const walk = (d) => {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (hits.length >= max) return;
      const full = path.join(d, e.name);
      if (e.isDirectory()) { if (!SKIP_DIR.has(e.name) && !TEST_DIR.test(e.name)) walk(full); continue; }
      if (!CODE_EXT.has(path.extname(e.name).toLowerCase()) || /\.(test|spec)\./i.test(e.name) || /^test_/.test(e.name)) continue;
      let lines; try { lines = fs.readFileSync(full, 'utf8').split(/\r?\n/); } catch { continue; }
      lines.forEach((l, i) => { if (hits.length < max && STUB.test(l)) hits.push({ file: path.relative(dir, full).replace(/\\/g, '/'), line: i + 1, text: l.trim().slice(0, 140) }); });
    }
  };
  walk(dir);
  return hits;
}

/** Pure: does the README still describe the project as unfinished? Returns the matching lines. */
function staleReadme(text) {
  return String(text || '').split(/\r?\n/).filter(l => STALE.test(l)).map(l => l.trim().slice(0, 140)).slice(0, 5);
}

/** Pure: turn a review result into the fix list and a ready decision. Never lets a "not ready" verdict pass quietly. */
function judgeReview(rv, minScore = 8) {
  const issues = (rv.issues || []).filter(i => i.severity !== 'low').slice(0, 5);
  const ready = !!rv.ready && (rv.score || 0) >= minScore && !issues.length;
  if (!issues.length && !ready) {
    issues.push({ title: `Reviewer says not ready (${rv.score}/10)`, severity: 'high', difficulty: 4,
      guidance: rv.verdict || 'Check every planned feature end to end, run the real commands from the README, and fix what does not work.' });
  }
  return { issues, ready };
}

/** Pure: should this task be worked on now? Stalled tasks wait for the next window. */
function eligible(task, now = Date.now()) { return task.status === 'pending' && !(task.holdUntil > now); }

/** Pure: build the per-task state after it failed too many times in one window. It is retried next window, never dropped. */
function stall(task, holdUntil) {
  return { ...task, stalls: (task.stalls || 0) + 1, attempts: 1, briefed: false, holdUntil, status: 'pending' };
}

module.exports = { scanStubs, staleReadme, judgeReview, eligible, stall };
