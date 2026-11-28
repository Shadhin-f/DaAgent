// Detects Claude 5-hour usage windows from Claude Code's local transcripts (~/.claude/projects/**.jsonl)
// and refines them with the real `rate_limit_event` the CLI emits on every DaAgent call.
//
// - Activity from DaAgent's own workspace is tagged "agent"; everything else is "user".
// - A window starts at the first message after the previous window expired and lasts 5h.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { WORKSPACE } = require('./config');

const H = 3600_000;
const PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects');
const encode = (p) => p.replace(/[^a-zA-Z0-9]/g, '-');
const AGENT_PREFIX = encode(WORKSPACE).toLowerCase();

class WindowTracker {
  constructor() {
    this.files = new Map();   // path -> { offset, mtime }
    this.events = [];         // { ts, agent }
  }

  isAgentDir(dirName) { return dirName.toLowerCase().startsWith(AGENT_PREFIX); }

  scan(now = Date.now(), lookbackH = 11) {
    const since = now - lookbackH * H;
    let dirs = [];
    try { dirs = fs.readdirSync(PROJECTS_DIR, { withFileTypes: true }).filter(d => d.isDirectory()); } catch { return; }
    for (const d of dirs) {
      const dir = path.join(PROJECTS_DIR, d.name);
      const agent = this.isAgentDir(d.name);
      let files = [];
      try { files = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')); } catch { continue; }
      for (const f of files) {
        const fp = path.join(dir, f);
        let st; try { st = fs.statSync(fp); } catch { continue; }
        if (st.mtimeMs < since) continue;
        const known = this.files.get(fp) || { offset: 0 };
        if (st.size < known.offset) known.offset = 0;        // file rewritten
        if (st.size === known.offset) continue;
        // first time we see a big file: only read its tail (saves time on huge transcripts)
        if (known.offset === 0 && st.size > 8 * 1024 * 1024) known.offset = st.size - 8 * 1024 * 1024;
        this.readFrom(fp, known.offset, st.size, agent, since);
        known.offset = st.size;
        this.files.set(fp, known);
      }
    }
    this.events = this.events.filter(e => e.ts >= since);
    this.events.sort((a, b) => a.ts - b.ts);
  }

  readFrom(fp, start, end, agent, since) {
    let fd;
    try {
      fd = fs.openSync(fp, 'r');
      const buf = Buffer.alloc(end - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      const text = buf.toString('utf8');
      for (const line of text.split('\n')) {
        // cheap pre-filter: only assistant messages that carry token usage
        if (!line.includes('"usage"') || !line.includes('"timestamp"')) continue;
        const m = line.match(/"timestamp":"([^"]+)"/);
        if (!m) continue;
        const ts = Date.parse(m[1]);
        if (ts >= since) this.events.push({ ts, agent });
      }
    } catch { /* partial line / locked file: ignore */ }
    finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { } }
  }

  // Build 5h blocks from activity. Returns { blocks, active, lastUserTs }
  compute(now = Date.now(), windowHours = 5) {
    const W = windowHours * H;
    const blocks = [];
    let cur = null;
    let lastUserTs = 0;
    for (const e of this.events) {
      if (!cur || e.ts >= cur.end) {
        cur = { start: e.ts, end: e.ts + W, last: e.ts, user: 0, agent: 0 };
        blocks.push(cur);
      }
      cur.last = e.ts;
      if (e.agent) cur.agent++; else { cur.user++; lastUserTs = e.ts; }
    }
    const active = cur && now < cur.end ? cur : null;
    return { blocks, active, lastUserTs };
  }
}

// Merge local estimate with the authoritative rate-limit info from the CLI.
function refineWithLimits(active, limits, now = Date.now()) {
  if (!limits || !limits.fiveHourResetsAt) return active;
  const reset = limits.fiveHourResetsAt;
  if (reset <= now) return active;              // stale info, window already reset
  if (!active) {
    // CLI says a window is open even though transcripts don't show it (e.g. claude.ai web usage)
    return { start: reset - 5 * H, end: reset, last: limits.at || now, user: 1, agent: 0, fromLimits: true };
  }
  return { ...active, end: reset, start: reset - 5 * H };
}

module.exports = { WindowTracker, refineWithLimits, AGENT_PREFIX, encode, H };
