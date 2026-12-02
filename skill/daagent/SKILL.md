---
name: daagent
description: Control and inspect DaAgent, the user's autonomous agent studio that builds a new open-source project inside 30 minutes of every 5-hour Claude window (Opus plans/guides/reviews, Sonnet builds and fixes, Haiku does easy tasks). Use when the user says "daagent", asks for its status, what it is building, trends it found, shipped projects, wants to run/pause it, seed an idea, or wants to apply the same tiered Opus→Sonnet→Haiku workflow to a task in this session.
---

# DaAgent

DaAgent runs locally (Electron tray app or `node src/daemon.js`) at `E:\AA Prog Files\DaAgent` with an HTTP API on `http://127.0.0.1:7777`.

## Inspect

```bash
curl -s http://127.0.0.1:7777/api/state      # full snapshot (status, decision, window, limits, project, tasks, usage, trends, registry)
curl -s http://127.0.0.1:7777/api/logs       # last 200 feed lines
```

Summarise for the user: status + `decision.reason`, current project (`project.name`, `phase`, `progress`, tasks done/total, `repoUrl`), 5h/7d utilization from `limits`, and the 3 hottest `trends.trends`. Shipped projects are in `registry` (status `shipped`, with `repoUrl` and `run` command). Per-project memory lives in `data/contexts/<slug>.md`; code in `workspace/<slug>`.

## Control (all POST, header `X-DaAgent: 1` is mandatory)

```bash
H='-H X-DaAgent:1 -X POST'
curl -s $H http://127.0.0.1:7777/api/run-now        # start a 30-min session immediately
curl -s $H http://127.0.0.1:7777/api/pause          # stop after the current step
curl -s $H http://127.0.0.1:7777/api/resume
curl -s $H http://127.0.0.1:7777/api/skip-project   # shelve the current project (only when idle)
curl -s $H -H 'Content-Type: application/json' -d '{"text":"<idea>"}' http://127.0.0.1:7777/api/idea   # seed the idea inbox
curl -s $H -H 'Content-Type: application/json' -d '{"workMinutes":30,"useBrowser":true}' http://127.0.0.1:7777/api/config
curl -s $H http://127.0.0.1:7777/api/open-dashboard
curl -s $H http://127.0.0.1:7777/api/abort                       # stop the running session now (work is committed)
curl -s $H -H 'Content-Type: application/json' -d '{"text":"<instruction>"}' http://127.0.0.1:7777/api/directive   # steer the agents on the current project
curl -s $H -H 'Content-Type: application/json' -d '{"id":"<permission id>","decision":"allow","always":false}' http://127.0.0.1:7777/api/permission
curl -s $H -H 'Content-Type: application/json' -d '{"approvalMode":"remote"}' http://127.0.0.1:7777/api/config      # 'auto' | 'remote' (ask the owner)
curl -s $H -H 'Content-Type: application/json' -d '{"scheduleMode":"custom","slots":[[0,30],[240,300]]}' http://127.0.0.1:7777/api/config   # work only in these minute ranges of each 5h window
curl -s $H -H 'Content-Type: application/json' -d '{"scheduleMode":"auto"}' http://127.0.0.1:7777/api/config      # back to smart timing (idle -> now, else last hour)
```

Marketing (state under `marketing`: campaigns, posts with status draft/approved/posted…):
```bash
curl -s $H http://127.0.0.1:7777/api/mk/run                                                     # start the marketing hour now
curl -s $H -H 'Content-Type: application/json' -d '{"id":"<post id>","body":"<optional edit>"}' http://127.0.0.1:7777/api/mk/approve   # ONLY when the user explicitly approves that post
curl -s $H -H 'Content-Type: application/json' -d '{"id":"<post id>"}' http://127.0.0.1:7777/api/mk/skip
curl -s $H -H 'Content-Type: application/json' -d '{"mkStartHour":20,"mkMinutes":60,"mkEnabled":true}' http://127.0.0.1:7777/api/config
```
Plain-words control (the same box as the dashboard/phone): `curl -s $H -H 'Content-Type: application/json' -d '{"text":"<what the user wants>"}' http://127.0.0.1:7777/api/command`. The reply and the actions taken appear in `/api/state` → `commands[0]`.
Self-improvement (DaAgent changes its own code, sandboxed + tested + auto-rollback): `curl -s $H -H 'Content-Type: application/json' -d '{"text":"<change to DaAgent itself>"}' http://127.0.0.1:7777/api/self/request`; status in `/api/state` → `self.jobs`. `/api/self/approve|discard|retry|rollback` take `{"id"}`; `/api/self/review` runs a self-review; `/api/self/proposal` takes `{"id","accept":true|false}`.
Never approve a marketing post, a self-update or a self-review proposal on the user's behalf. Show the draft and let them decide.

Pending approvals are listed in `/api/state` under `permissions`. Only approve or deny one when the user says so explicitly. The phone remote is at `<tunnel>/m` (`remote.url` in state), and the stable launcher is at `remote.launcher`.

If the API is unreachable, start it: `cd "E:\AA Prog Files\DaAgent" && npm start` (desktop app with widget) or `npm run daemon` (headless).

## The tiered workflow (apply it in-session too)

When the user asks you to build something "the DaAgent way", orchestrate with subagents and pass `model` explicitly:

| Stage | Model | Why |
|---|---|---|
| Trend research | sonnet | web search, cheap enough, good judgement |
| Ideation (novel, non-repeating) | opus | taste + novelty check against `registry` and GitHub repos |
| Architecture + task list with difficulty 1–5 | opus | one careful plan saves many cheap calls |
| Base scaffold | opus | sets the patterns cheaper models follow |
| Tasks difficulty 1–2 | haiku | docs, config, small edits |
| Tasks difficulty 3–5 | sonnet | main builder; difficulty 5 gets an Opus brief first |
| Failed verification | escalate haiku → sonnet → opus | pay more only when needed |
| Review | opus | ≤5 issues that matter, each with guidance for a cheaper fixer |
| Fixes | haiku/sonnet by difficulty | follow Opus guidance |
| README, license, logo | haiku | |

Rules: keep a small context file (≤3 KB: idea, stack, structure, commands, last ~8 progress lines) and pass it to every worker instead of long histories; every worker ends with `SUMMARY: …`; verify with the project's `test_command` after each task; commit after each task.
