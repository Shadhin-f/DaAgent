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
