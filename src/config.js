// DaAgent configuration. Defaults live here; overrides go in config.local.json (git-ignored)
// or are edited from the dashboard (Settings panel), which writes config.local.json.
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const LOCAL = process.env.DAAGENT_CONFIG || path.join(ROOT, 'config.local.json');   // tests use their own file

const DEFAULTS = {
  port: 7777,
  github: { owner: 'shadhin-f', visibility: 'public', enabled: true },
  schedule: {
    mode: 'auto',             // 'auto' = smart (idle -> now, otherwise last hour) · 'custom' = only inside the slots below
    slots: [[240, 300]],      // custom mode: work frames as [fromMin, toMin] from the window start (0..300); several allowed
    workMinutes: 30,          // auto mode: agent work budget per 5-hour Claude window
    windowHours: 5,
    lastHourMinutes: 60,      // when you already opened the window, DaAgent works inside its last hour
    startWhenIdle: true,      // no active window at all -> DaAgent opens one and works right away
    deferWhileUserActive: true,
    userActiveMinutes: 5,     // "you are using Claude" = your own transcripts touched in the last N minutes
    weeklyCap: 0.85,          // stop if 7-day utilization is above this (protects your weekly quota)
    fiveHourCapToStart: 0.9,  // don't start if the current 5h window is already this full
    graceMinutes: 5,          // hard kill this long after the soft deadline
    tickSeconds: 45
  },
  models: { opus: 'opus', sonnet: 'sonnet', haiku: 'haiku' },
  permissionMode: 'auto',     // 'auto' (classifier-guarded), 'acceptEdits', or 'bypassPermissions'
  interests: [
    'AI agents & developer tooling',
    'local-first productivity apps',
    'self-hosted utilities',
    'CLI tools developers would star',
    'useful web services / micro-SaaS that can be open source'
  ],
  stackHints: 'Prefer Node.js/TypeScript or Python. No paid API keys required to run (optional keys OK). Must run locally on Windows with one or two commands. Small, focused, polished MVP.',
  research: { cacheHours: 12 },
  // A project ships only when finished: failed tasks are retried in later windows (never skipped), the reviewer must call it ready
  // (score >= minScore) and the final gate must pass. maxStalls / maxReviewRounds / maxGateRounds only decide when to ask you for help.
  build: { maxTasks: 8, maxAttemptsPerTask: 3, minScore: 8, maxStalls: 3, maxReviewRounds: 6, maxGateRounds: 4, verifyTimeoutMinutes: 5 },
  // useBrowser: DaAgent auto-disables this (sets it to false here) after two logo attempts in a row produce nothing, to stop paying ~7min of a window for free
  assets: { useBrowser: true, targets: ['ChatGPT (chatgpt.com)', 'Gemini (gemini.google.com)'] },
  // Marketing extension: researches audiences for shipped projects, drafts native posts, and publishes ONLY the ones you approve
  marketing: {
    enabled: true,
    startHour: 20, startMinute: 0,   // daily marketing hour starts at this local time (runs later that day if the PC was off)
    minutes: 60,
    postWhenApproved: true,          // publish approved posts soon after you approve them (when DaAgent is not building)
    maxPostsPerDay: 4, maxRepliesPerDay: 6,
    perPlatformPerDay: { reddit: 1, x: 2, hackernews: 1, devto: 1, hashnode: 1, producthunt: 1, github: 2, linkedin: 1, mastodon: 2, bluesky: 2, indiehackers: 1, lobsters: 1, forum: 1, other: 1 },
    platforms: ['reddit', 'x', 'hackernews', 'devto', 'github', 'linkedin', 'mastodon', 'bluesky', 'indiehackers', 'producthunt', 'forum'],
    draftsPerSession: 5,
    researchDays: 14,
    voice: 'friendly, direct indie developer; plain words, concrete examples, light humour ok, no hype, no emoji spam'
  },
  // Daily virality research: finds new trend sources, what is going viral now, and which platforms make projects spread
  viral: { enabled: true, minutes: 15, startHour: 18, startMinute: 30 },
  // Portfolio site (GitHub Pages): each shipped project is measured, written up honestly and added automatically
  portfolio: { enabled: true, repo: 'daagent-ledger', dir: '' },   // dir '' = workspace/<repo>
  // Self-improvement: DaAgent changes its own code (sandboxed, tested, reviewed, auto-rollback). See src/self.js
  selfImprove: {
    enabled: true,
    reviewEveryDays: 7,            // Opus reviews DaAgent's own metrics and proposes improvements (you approve before anything is built)
    autoApplyOwnerRequests: true,  // your own requests apply automatically when verified + low risk (protected files always ask)
    autoApplyProposals: false      // self-review proposals always wait for your final OK
  },
  autostart: true,
  notify: true,
  // 'auto'  = Claude Code's safety classifier approves/denies agent actions on its own
  // 'remote'= safe actions auto-allowed, everything else is sent to you (phone/dashboard) to Allow / Deny
  approvalMode: 'auto',
  remote: {
    enabled: true,            // let your phone reach DaAgent from anywhere
    provider: 'auto',         // 'auto' = permanent Tailscale Funnel link when Tailscale is set up, else a Cloudflare quick tunnel; or 'tailscale' / 'cloudflare'
    tailscale: '',            // path to tailscale.exe (found automatically)
    ntfy: true,               // phone push via ntfy.sh (random secret topic)
    useLauncher: true,        // stable home-screen link on GitHub Pages that finds the current tunnel URL
    launcherUrl: '',          // override; default https://<owner>.github.io/DaAgent/remote/
    permissionTimeoutMinutes: 10,
    cloudflared: 'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe'
  }
};

function deepMerge(a, b) {
  if (Array.isArray(b) || typeof b !== 'object' || b === null) return b;
  const out = { ...a };
  for (const k of Object.keys(b)) out[k] = k in a && typeof a[k] === 'object' && !Array.isArray(a[k]) ? deepMerge(a[k], b[k]) : b[k];
  return out;
}

let cached = null;
function load() {
  let local = {};
  try { local = JSON.parse(fs.readFileSync(LOCAL, 'utf8')); } catch { /* none yet */ }
  cached = deepMerge(DEFAULTS, local);
  if (process.env.DAAGENT_PORT) cached.port = +process.env.DAAGENT_PORT;   // used by tests / second instances
  return cached;
}
function get() { return cached || load(); }
function update(patch) {
  let local = {};
  try { local = JSON.parse(fs.readFileSync(LOCAL, 'utf8')); } catch { }
  local = deepMerge(local, patch);
  fs.writeFileSync(LOCAL, JSON.stringify(local, null, 2));
  return load();
}

module.exports = { ROOT, DEFAULTS, get, load, update,
  DATA: process.env.DAAGENT_DATA || path.join(ROOT, 'data'), WORKSPACE: path.join(ROOT, 'workspace') };
