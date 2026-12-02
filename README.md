<p align="center"><img src="ui/logo.svg" width="96" alt="DaAgent logo"></p>

<h1 align="center">DaAgent</h1>
<p align="center"><b>An autonomous agent studio that invents and ships a new open-source project, using only the leftover time in your Claude windows.</b></p>

DaAgent runs in your Windows tray. It reads your Claude Code activity and works **30 minutes in each 5-hour Claude window**. Each time, it researches what's trending, picks a new idea it hasn't built before, and builds it. **Opus** plans the project, writes the base and reviews the code. **Sonnet** does most of the building and fixing. **Haiku** takes the easy tasks. Each project is pushed to its own GitHub repo, and you get a notification when it's ready to test.

## How it schedules
| Situation | What DaAgent does |
|---|---|
| No Claude window is open (you're idle) | Opens one and works for 30 min right away |
| You opened the window | Waits until the **last hour** of the window, then works up to 30 min, finishing before the reset |
| You've used Claude in the last 5 min | Waits until you stop |
| 5-hour window ≥ 90% used, or 7-day ≥ 85% | Doesn't start, to leave the quota for you |
| You hit a usage limit | Pauses until the window resets |

### Your own work times (custom slots)
Click **⚙ SCHEDULE** on the 5-Hour Window panel (or open **Control → Work times** on the phone remote), switch to **MY SLOTS**, and tap or drag across the 30-minute cells to choose when DaAgent works. You can pick several frames, for example `+0:00–0:30` and `+4:00–5:00`. Then press **Save**. The slots are measured from the start of each 5-hour window. DaAgent works once in each slot and stops when the slot ends, at the latest 2 minutes before the reset. It still holds back while you're using Claude and when the quota caps are reached. If no window is open and none of your slots starts at `+0:00`, DaAgent opens a window with a tiny Haiku ping so the slots line up. Switch back to **AUTO** at any time to return to the smart timing above.

To estimate the window, DaAgent reads the timestamps in your local transcripts (`~/.claude/projects`). It then syncs with the **real reset time and utilization** from the Claude CLI's `rate_limit_event`.

## Pipeline
`Research (Sonnet, web) → Ideate (Opus, checked against the registry + your GitHub repos) → Architect (Opus, tasks with difficulty 1–5) → Scaffold (Opus) → Build (Haiku/Sonnet by difficulty, Opus brief for hard tasks, escalation on failure) → Review (Opus) → Fix → Polish (Haiku: README/LICENSE/logo, optional ChatGPT/Gemini logo via Claude in Chrome) → Publish (gh)`

Every step is a single headless `claude -p` call. Between steps DaAgent checks the time budget, so it can stop cleanly and pick up again in the next window. Workers don't get long transcripts. They get a small (≤3 KB) per-project memory file (`data/contexts/<slug>.md`), and each one ends its reply with a `SUMMARY:` line.

Ways it saves tokens: only the tools each role needs (`--tools`), no MCP servers or skills in workers, `--exclude-dynamic-system-prompt-sections` so the prompt cache gets reused, JSON-schema output for planning steps, and Opus used only where its judgement pays off.

## Install
Requirements: Windows, Node 20+, git, [Claude Code](https://claude.com/claude-code) (logged in), and optionally the [GitHub CLI](https://cli.github.com) (`gh auth login`).

```powershell
npm install
npm start            # tray app + always-on-top widget + dashboard (also registers itself to start with Windows)
npm run daemon       # headless alternative, dashboard at http://127.0.0.1:7777
npm run install-skill  # adds the /daagent skill to Claude Code
npm test
```

If `gh` isn't set up, projects stay in `workspace/` and get published automatically once you run `gh auth login`.

## Configure
Put your changes in `config.local.json`. It overrides the defaults in [`src/config.js`](src/config.js). Some examples:
```json
{ "schedule": { "workMinutes": 30, "mode": "custom", "slots": [[0, 30], [240, 300]] }, "github": { "owner": "shadhin-f", "visibility": "public" },
  "permissionMode": "auto", "assets": { "useBrowser": true }, "interests": ["AI agents", "self-hosted tools"] }
```
`permissionMode: "auto"` lets Claude Code's safety classifier approve or deny each worker's actions. Workers run inside `workspace/<project>` and never push to git themselves. DaAgent does the pushing.

## 💬 Tell DaAgent (plain-words control)
At the top of the desktop dashboard and of the phone remote's Home tab there's a **Tell DaAgent** box. Type what you want in your own words, and an agent (Sonnet) turns it into concrete, whitelisted actions that DaAgent runs right away. Some examples:

* *"Work only in the first 30 minutes and the last hour of each window"* → sets your custom schedule
* *"Make the X thread shorter and punchier"* → rewrites that queued post and sends it back to you to approve
* *"Change the title of my published dev.to article to …"* → creates an **edit** job for the live post, which waits for your approval
* *"Delete my Reddit post"* → a **delete** job that waits for your approval
* *"Add a --json flag to the current project"* → adds an owner task to the build
* *"Focus on Windows support first"* → a directive at the top of every agent's memory
* *"Move the marketing hour to 9 pm, max 2 posts a day"*, *"pause"*, *"run a session now"*, *"what's waiting for me?"*

You see every command, the reply and the actions it took (✓ chips). Anything that would change a live post on a website still needs your tap. The interpreter treats post texts and project notes as data, never as instructions, and it can only use the fixed list of actions. It can't rotate keys, change security settings or run shell commands.

## 🧬 Self-improvement (DaAgent upgrades itself)
DaAgent can change its **own** code: UI, features, workflow, strategy and token efficiency.
* **On your command**: ask in the **🧬 EVOLVE** panel (dashboard header, or Control on the phone), or just tell the **Tell DaAgent** box, e.g. *"make the widget bigger and show the current task"* or *"add a daily token-cost chart"*.
* **On its own**: every 7 days (when idle and within quota), Opus reads DaAgent's own metrics (runs, token use per model, failed or stuck tasks, frequent warnings, marketing outcomes) and proposes up to 3 evidence-based improvements. **Nothing is built until you press BUILD IT.**

How a change is made safely:
1. It's built in an isolated **git worktree** (`workspace/_self/<id>`), never in the live app. Sonnet builds it, and escalates to Opus if verification fails.
2. **Verify**: the full test suite must pass with no fewer tests than before, every file must parse, and a **smoke boot** of the changed app on a spare port must serve the API and every UI page and asset.
3. **Opus reviews** the diff for risk. Changes to protected, security-critical files (auth/pairing, the permission bridge, the server gate, the command whitelist, this safety net, package.json) **always wait for your approval**.
4. **Apply**: it's merged into the live checkout and re-tested there. Then `scripts/self-update.js` (a separate process) restarts DaAgent on the new version and health-checks it. **If the new version isn't healthy, it rolls back automatically.** You can also **ROLL BACK** the latest update yourself.
5. When it applies successfully, the change is pushed to GitHub. Your own requests apply automatically when verified and low-risk; this can be switched off in the panel. Self-review ideas always ask for your final OK.

Updates wait until no build or marketing session is running, because applying restarts the app. The DaAgent folder must have no uncommitted changes.

## 📣 Marketing extension
Once a project is shipped, DaAgent also helps it find an audience. **Nothing is ever published without your approval.**

* **Daily marketing hour** (20:00 by default, 60 min, changeable in the Promote tab). If the PC was off at that time, it runs later that day. It never runs during a build session, and it respects the same quota caps and "you're using Claude" deferral.
* **Market research** (Sonnet + web): positioning, who the project is for, competitors, and 8–14 concrete channels (subreddits, Show HN, X topics, dev.to/Hashnode tags, awesome-lists, Mastodon/Bluesky, Indie Hackers, forums…). For each channel it records the community's **self-promotion rules**, and channels that don't allow self-promotion are dropped. Research is refreshed every 14 days.
* **Launch posts** (Opus): native drafts for the best unused channels, written in your first-person voice as the maker. Reddit "I made…" posts, X threads, Show HN with a first comment, dev.to articles, awesome-list PRs and more. It never invents users, numbers or testimonials, and there's one post per community.
* **Social card**: a 1200×630 PNG is rendered automatically and attached where images help.
* **Approve on your phone or PC**: the **📣 Promote** tab lists every draft. Edit the title and text, then **Approve & publish** or **Skip**. You get an ntfy push when new drafts are ready.
* **Publishing**: approved posts are published from your logged-in browser through Claude in Chrome, within daily limits (4 posts/day overall, and for example 1 per day on Reddit). Before posting, the agent re-checks the community's rules. If it hits a login, CAPTCHA, rule block or anything unexpected, it stops and reports instead of posting.
* **Replies**: it reads comments on *your own* posts and drafts answers. Those also wait for your approval.
* **Results**: daily GitHub stars, forks and traffic for each campaign.

What it deliberately won't do: unsolicited comments in other people's threads, DMs, votes or likes, fake personas or testimonials, or posting where self-promotion isn't allowed. Those get accounts banned and repos blacklisted.

## 📱 Phone remote (control it from anywhere)
DaAgent starts a **Cloudflare quick tunnel** (`cloudflared`, no account needed) and serves a mobile remote app at `/m`.
1. On the PC dashboard click **📱 REMOTE** and scan the QR code. It pairs your phone and opens the **launcher** (`https://shadhin-f.github.io/DaAgent/remote/`). Add the launcher to your home screen.
2. The tunnel link changes each time DaAgent restarts. The launcher finds the current one through a private ntfy "beacon" topic, so your home-screen icon keeps working.
3. Install the **ntfy** app and subscribe to your private topic (shown in the dashboard and in the remote's Control tab). You get push notifications for approvals, finished projects, sessions and trends.

What you can do from the phone:
* **Home**: live status orb, countdown, Run now / Pause / **Stop**, the current build and its pipeline, the 5-hour window bar, 5h and 7-day usage, model mix
* **Approve**: with **Approval mode: Ask me**, any agent action outside the safe set (reads, edits in the project, `npm`/`node`/`git status`…) waits for **Allow / Always / Deny**. If you don't answer in time (10 min by default) it's denied automatically. "Always" adds a rule per command, such as `Bash:python`
* **Feed**: live agent activity, filterable
* **Build**: tasks, your directives, agent notes, shipped projects, Trend Radar
* **Control**: **Tell the agents** (directives that go to the top of every worker's memory), the idea inbox, approval mode, schedule settings, push setup, shelve the project, unpair

Security: anything that arrives through the tunnel must present the 256-bit pairing key, sent as an HttpOnly, Secure, SameSite=Strict cookie. The key only travels in URL fragments, which never reach a server. Pairing attempts are rate-limited. The pairing QR and key rotation only work on the PC. The permission bridge (`src/permission-mcp.js`) is local-only and uses a per-boot secret. ntfy only sees notification text and the tunnel URL. *Note:* the launcher keeps the key in `localStorage` on `shadhin-f.github.io`, so don't host untrusted pages under that GitHub Pages domain. Rotate the key from the dashboard at any time.

## UI
* **Dashboard**: animated flow chart of the agents, the 5-hour window ring (time elapsed, last-hour zone, DaAgent runs), a progress chart, model mix, live agent feed, Trend Radar, shipped projects, an Idea Inbox where you can suggest the next project, and alerts.
* **Widget**: an always-on-top orb that spins faster while it works and changes color with the model in use (violet = Opus, cyan = Sonnet, lime = Haiku). Drag it anywhere. Double-click to open the dashboard.

MIT © shadhin-f
