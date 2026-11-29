// Written by DaAgent (src/portfolio.js). Strict JSON after the first '=' so it can be parsed and updated automatically.
// Figures: tests passed, commits and non-blank lines of code, measured when each project shipped.
window.PORTFOLIO = {
  "generated": "2026-11-29",
  "owner": "shadhin-f",
  "daagentRepo": "https://github.com/Shadhin-f/DaAgent",
  "projects": [
    {
      "slug": "skillproof",
      "name": "Skillproof",
      "category": "Agent security",
      "status": "shipped",
      "statusLabel": "Complete",
      "tagline": "Lint, score and safety-audit agent skill bundles before anyone installs them.",
      "what": "A zero-config CLI that walks every SKILL.md in a repo, checks structure, permission scope and prompt-injection tricks, and prints a letter-grade scorecard. It runs fully offline and never executes or transmits what it reads.",
      "who": "Anyone who installs third-party skills or plugins into a coding agent, and anyone who publishes skills and wants them clean.",
      "try": [
        "npx tsx src/cli.ts test/fixtures/malicious",
        "npx tsx src/cli.ts . --sarif"
      ],
      "stack": [
        "TypeScript",
        "Node 20",
        "commander",
        "zod",
        "remark",
        "vitest"
      ],
      "stats": {
        "tests": 55,
        "commits": 7,
        "srcLoc": 2375,
        "testLoc": 766,
        "rules": 18
      },
      "verified": [
        "Typecheck, build and all 55 tests pass.",
        "The malicious fixture exits 1 with about 18 findings: wildcard grants, bidi and zero-width characters, hidden display:none text, curl piped to bash, a base64 payload that decodes to rm -rf.",
        "The clean fixture and DaAgent's own skill folder both grade A (100/100)."
      ],
      "pros": [
        "18 rules in three groups (structure, permissions, injection), each with a stable id, severity and suppression.",
        "Output as terminal report, JSON, SARIF for GitHub code scanning, or Markdown for a PR.",
        "Exit codes (0, 1, 2) and a warning budget make it usable in CI. Ships a GitHub Action and a pre-push hook.",
        "No API keys, no network. A test enforces that it never executes the content it audits."
      ],
      "cons": [
        "Static pattern matching. A skill that words an attack in plain, innocent prose will pass, so grade A means no known red flags, not safe.",
        "Only checked against its own fixtures. It has not been run on real-world skill repos, so false positives are likely.",
        "Assumes the Claude skill format (SKILL.md plus frontmatter). Other agent formats are not covered.",
        "The README status line still says base scaffold, which is out of date."
      ],
      "usefulness": 4,
      "verdict": "The most immediately useful of the three. Run it on any skill repo before you clone it into your agent. Tune the rules on a few real repos before trusting it in CI.",
      "links": {
        "repo": "https://github.com/Shadhin-f/skillproof"
      }
    },
    {
      "slug": "carabiner-cli",
      "name": "Carabiner",
      "category": "Agent tooling",
      "status": "shipped",
      "statusLabel": "Mostly complete",
      "tagline": "Clip any existing CLI onto your coding agent: typed, allowlisted, audited, no shell access.",
      "what": "Point it at a binary and it writes a default-deny carabiner.yaml. You flip allow: true on the few operations you want, then serve them as typed MCP tools. Every call is spawned without a shell, confined to a path jail, size-capped and written to an audit log.",
      "who": "Developers who want an agent to run git, docker, gh or ffmpeg without handing it a raw shell, especially for unattended agents.",
      "try": [
        "npx tsx src/cli.ts probe <binary>",
        "npx tsx src/cli.ts doctor",
        "npx tsx src/cli.ts serve"
      ],
      "stack": [
        "TypeScript",
        "Node 20",
        "MCP SDK",
        "zod",
        "yaml",
        "vitest"
      ],
      "stats": {
        "tests": 105,
        "commits": 9,
        "srcLoc": 3798,
        "testLoc": 1819,
        "rules": null
      },
      "verified": [
        "Typecheck and all 105 tests pass, including an end-to-end MCP client test.",
        "probe, serve, doctor and emit are all wired into the CLI.",
        "Exactly one module spawns processes, and a test keeps it that way."
      ],
      "pros": [
        "One reviewable YAML file defines what an agent may do. Enabling a tool is a one-line diff.",
        "Real enforcement: argv-array spawn with shell: false, per-flag allowlists, path jail, timeouts, output caps, secret redaction.",
        "Confirm and dry-run gating means an injected call gets a preview instead of a change.",
        "The audit log records every call, including refusals that never spawned.",
        "Largest test suite of the three (105 tests)."
      ],
      "cons": [
        "probe git produced 0 operations on this machine. The help parser does not read git's grouped command list, so you would have to write specs by hand for tools like that.",
        "Only 1 of the 5 planned recipes exists (git). docker, ffmpeg, gh and psql are missing.",
        "Windows .cmd and .bat shims (gh, npm) are refused by design, so those tools need a bin_path to the real .exe.",
        "It limits what a command can do, but it is not a sandbox. The README lists this as a non-goal.",
        "The README status line still says base scaffolding, which is out of date."
      ],
      "usefulness": 4,
      "verdict": "Useful if agents run unattended on your machine. Less so if you sit at the keyboard approving every command. Finish the recipes and the help parser before recommending it to others.",
      "links": {
        "repo": "https://github.com/Shadhin-f/carabiner-cli"
      }
    },
    {
      "slug": "tracepaper",
      "name": "Tracepaper",
      "category": "Legacy refactoring",
      "status": "wip",
      "statusLabel": "Early build",
      "tagline": "Freeze a legacy app's real behavior into git-diffable tracing sheets, so agents can refactor underneath it.",
      "what": "A local-first CLI that proxies a running app, records each request and response as a plain-JSON sheet, then replays the sheets later and fails on any unintended change. The planned MCP server lets an agent check and accept changes itself.",
      "who": "Teams with an old app that has no tests and want to refactor it, with or without an agent, without changing a single response.",
      "try": [
        "npm test"
      ],
      "stack": [
        "TypeScript",
        "Node 20",
        "undici",
        "commander",
        "vitest"
      ],
      "stats": {
        "tests": 28,
        "commits": 2,
        "srcLoc": 1661,
        "testLoc": 540,
        "rules": null
      },
      "verified": [
        "All 28 tests pass.",
        "Done: the sheet format, deterministic serializer and secret scrubbing.",
        "Not built yet: record, check, accept, report and the MCP server. Their modules throw 'not implemented' and the CLI exits 2."
      ],
      "pros": [
        "Strong idea: it captures the answer from reality, so a legacy app gets a characterization-test suite in minutes.",
        "Byte-stable, sorted JSON sheets review like source code in a pull request.",
        "Secrets are scrubbed one way, so credentials never reach a sheet.",
        "Local-first, no database, no cloud."
      ],
      "cons": [
        "You cannot record or check anything yet. Only the data format layer exists.",
        "Only 2 commits, and 1 of 8 planned tasks (T1) is done.",
        "Hardest design problem is still ahead: telling real drift from timestamps, IDs and other noise."
      ],
      "usefulness": 2,
      "verdict": "Not usable yet, so it is shown here as work in progress. The concept is the most valuable of the three if the remaining tasks land.",
      "links": {
        "repo": "https://github.com/Shadhin-f/tracepaper"
      }
    }
  ]
};
