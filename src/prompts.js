// Role prompts. Kept short on purpose: every token here is paid on every call.
const today = () => new Date().toISOString().slice(0, 10);

const WORKER_SYSTEM = (role) => `You are a DaAgent ${role}. You run fully autonomously: no human is available, never ask questions — decide sensibly and continue.
Work ONLY inside the current working directory. Never touch files outside it, never read credentials, never push to git (DaAgent handles git).
Be economical: read only what you need, avoid huge outputs, no subagents.
End your final message with one line: "SUMMARY: <what you did, what remains>" (max 30 words).`;

const S = {
  research: {
    type: 'object', required: ['trends', 'opportunities'],
    properties: {
      trends: { type: 'array', items: { type: 'object', required: ['title', 'summary', 'heat'], properties: { title: { type: 'string' }, summary: { type: 'string' }, source: { type: 'string' }, heat: { type: 'integer' } } } },
      opportunities: { type: 'array', items: { type: 'object', required: ['idea', 'why'], properties: { idea: { type: 'string' }, why: { type: 'string' } } } }
    }
  },
  idea: {
    type: 'object', required: ['name', 'slug', 'tagline', 'pitch', 'why_now', 'category', 'stack', 'tags', 'mvp_features'],
    properties: {
      name: { type: 'string' }, slug: { type: 'string', description: 'kebab-case repo name' }, tagline: { type: 'string' },
      pitch: { type: 'string' }, why_now: { type: 'string' }, category: { type: 'string' }, stack: { type: 'string' },
      tags: { type: 'array', items: { type: 'string' } }, mvp_features: { type: 'array', items: { type: 'string' } },
      closest_existing: { type: 'string', description: 'closest existing project and how this differs' }
    }
  },
  plan: {
    type: 'object', required: ['summary', 'structure', 'run_command', 'test_command', 'tasks'],
    properties: {
      summary: { type: 'string' },
      structure: { type: 'array', items: { type: 'string' }, description: '"path — purpose" lines' },
      run_command: { type: 'string' }, test_command: { type: 'string', description: 'fast non-interactive command that exits 0 when healthy (tests or smoke check)' },
      tasks: { type: 'array', items: { type: 'object', required: ['id', 'title', 'detail', 'difficulty', 'acceptance'], properties: {
        id: { type: 'string' }, title: { type: 'string' }, detail: { type: 'string' },
        difficulty: { type: 'integer', minimum: 1, maximum: 5 }, acceptance: { type: 'string' }, guidance: { type: 'string' } } } }
    }
  },
  review: {
    type: 'object', required: ['score', 'ready', 'issues'],
    properties: {
      score: { type: 'integer', minimum: 1, maximum: 10 }, ready: { type: 'boolean' }, verdict: { type: 'string' },
      issues: { type: 'array', items: { type: 'object', required: ['severity', 'title', 'guidance', 'difficulty'], properties: {
        severity: { type: 'string', enum: ['high', 'medium', 'low'] }, title: { type: 'string' }, file: { type: 'string' },
        guidance: { type: 'string' }, difficulty: { type: 'integer', minimum: 1, maximum: 5 } } } }
    }
  }
};

function research(hint = '') {
  return `Today is ${today()}. Scout what builders care about RIGHT NOW: GitHub trending, Hacker News front page, Product Hunt, Reddit (r/programming, r/LocalLLaMA, r/selfhosted, r/webdev), AI/dev-tool news.
Use at most 6 web searches/fetches total. Return 8–12 concrete trends (heat 1–10 = real momentum) and 5 gaps a small, polished open-source tool or service could fill this week.${hint}`;
}

function ideate({ trends, interests, stackHints, existing, inbox, avoid }) {
  return `Invent ONE new open-source project for the owner's GitHub. Today is ${today()}.

TRENDS (live research):
${trends.trends.map(t => `- [${t.heat}] ${t.title}: ${t.summary}`).join('\n')}
GAPS:
${trends.opportunities.map(o => `- ${o.idea} — ${o.why}`).join('\n')}

OWNER INTERESTS: ${interests.join('; ')}
${inbox.length ? `OWNER'S IDEA INBOX (strongly prefer one of these if it fits):\n${inbox.map(i => '- ' + i).join('\n')}\n` : ''}
ALREADY BUILT / FORBIDDEN (never repeat or closely resemble these):
${existing.length ? existing.map(e => `- ${e}`).join('\n') : '- (none yet)'}
${avoid ? `REJECTED JUST NOW as too similar: ${avoid}\n` : ''}
Rules: genuinely useful and trend-aligned; not a clone or rename of an existing branded product; MVP buildable by AI agents in ~3–4 sessions of 30 minutes; ${stackHints}
Pick a memorable, original name and a free-looking kebab-case slug.`;
}

function architect(idea, maxTasks) {
  return `You are the architect. Design the MVP for:
${JSON.stringify(idea, null, 1)}

Produce a lean architecture and an ordered task list (max ${maxTasks} tasks). The base scaffold (skeleton, config, entry point, module stubs) is built separately BEFORE these tasks — do not include it.
Difficulty 1–5 drives model routing (1–2 trivial/docs, 3 normal feature, 4 tricky logic, 5 hard/novel). Be honest — cheap models take 1–2.
Each task: precise "detail" (files + behavior), an "acceptance" check, and short "guidance" (pitfalls, approach) for the implementer.
test_command must be fast, non-interactive and exit 0 when healthy (e.g. "npm test" with a real test, or "node src/cli.js --help"). Windows host.`;
}

function scaffold(planMd) {
  return `Build the BASE of this project in the current directory, exactly per the plan below: project manifest, dependency install, folder structure, entry point, config, core module skeletons with clear interfaces, a minimal test or smoke check so the test_command passes, .gitignore. Keep it clean and idiomatic — Sonnet and Haiku will implement features on top of your base.
Run the test_command at the end and make it pass.

${planMd}`;
}

function brief(task, context, lastError) {
  return `You are the lead engineer guiding a cheaper model. Inspect the code (read only what's relevant) and write a precise implementation brief (≤ 220 words) for this task: exact files, functions, data flow, edge cases, and how to verify.
PROJECT CONTEXT:
${context}
TASK: ${task.title}
${task.detail}
Acceptance: ${task.acceptance}${lastError ? `\nA PREVIOUS ATTEMPT FAILED with this error. Find the real cause and propose a different approach:\n${String(lastError).slice(-900)}` : ''}`;
}

function build(task, context, testCommand, lastError) {
  return `Implement this task in the existing project.
PROJECT CONTEXT (memory):
${context}

TASK ${task.id}: ${task.title}
${task.detail}
Acceptance: ${task.acceptance}
${task.guidance ? 'Guidance from the lead (Opus): ' + task.guidance : ''}
${lastError ? `\nPREVIOUS ATTEMPT FAILED VERIFICATION — fix this:\n${lastError}\n` : ''}
When done, verify with: ${testCommand || '(a quick smoke run of what you changed)'}. Fix failures before finishing. Keep changes focused.
You must change the project files. If a tool call is denied, say so plainly and stop: never write the fix up as a document instead.
Only if the task is ALREADY fully done in the code (no change needed), end with "SUMMARY: ALREADY DONE — <file:line evidence>".`;
}

function review(context, testCommand, plannedTasks = []) {
  return `You are the reviewer (lead engineer). Review this project for correctness, broken features vs the plan, crashes, security holes, and missing essentials. Run: ${testCommand || 'a smoke check'}.
PROJECT CONTEXT:
${context}
${plannedTasks.length ? `\nPLANNED FEATURES (each must really work, not be stubbed):\n${plannedTasks.map(t => '- ' + t).join('\n')}\n` : ''}
A planned feature that is missing, stubbed ("not implemented"), or only half working is a HIGH severity issue. Also flag README claims the code does not back up.
Return at most 5 issues that matter (skip nitpicks), each with concrete fix guidance for a cheaper model. ready=true only if a user could clone it and EVERY planned feature works as documented; the project will not ship otherwise.`;
}

function polish(idea, runCommand, author) {
  return `Polish this project for its public GitHub launch:
1. README.md: name + tagline, short pitch, feature list, quickstart (exact commands: ${runCommand}), usage examples, configuration, roadmap, "Built autonomously by DaAgent" credit line. Make it crisp and attractive (badges ok).
2. LICENSE: MIT, copyright ${new Date().getFullYear()} ${author}.
3. Make the README truthful and current: describe what really works, and delete any "status", "base scaffold", "work in progress" or "coming soon" wording.
4. assets/logo.svg: a clean futuristic minimal logo (geometric, 2–3 colors) for "${idea.name}" if no logo exists; reference it at the top of the README.
Do not change app code.`;
}

function browserAssets(idea) {
  return `Use the Claude in Chrome browser tools. Open a NEW tab on ChatGPT (chatgpt.com) — or Gemini (gemini.google.com) if ChatGPT is unavailable — and ask it to generate a square, futuristic, minimal logo image for an open-source project named "${idea.name}" (${idea.tagline}). Download the generated image, then copy the downloaded file into ./assets/ as logo-ai.png (look in the user's Downloads folder for the newest image). Close the tab you opened. Do not change any account settings, do not purchase anything, do not type passwords. If anything requires login or fails, stop and report.`;
}

module.exports = { WORKER_SYSTEM, S, research, ideate, architect, scaffold, brief, build, review, polish, browserAssets };
