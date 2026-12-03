// Runs one headless Claude Code call (`claude -p`) and streams its activity to the engine.
// Uses your Claude subscription through the official CLI — no API key needed.
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const config = require('./config');

// Resolve the CLI explicitly so DaAgent works even when started without your shell PATH (autostart).
const CLAUDE_BIN = [path.join(os.homedir(), '.local', 'bin', 'claude.exe'), path.join(os.homedir(), '.local', 'bin', 'claude')].find(p => fs.existsSync(p)) || 'claude';
const active = new Set();
function killAll() { for (const c of active) killTree(c.pid); }

// 'remote' approval mode: these run without asking; everything else is sent to you for Allow/Deny.
const SAFE_TOOLS = ['Read', 'Glob', 'Grep', 'Write', 'Edit', 'TodoWrite', 'WebSearch', 'WebFetch',
  'Bash(npm install *)', 'Bash(npm test *)', 'Bash(npm run *)', 'Bash(npm test)', 'Bash(npx tsc *)', 'Bash(npx vitest *)', 'Bash(node *)',
  'Bash(ls *)', 'Bash(mkdir *)', 'Bash(git status *)', 'Bash(git diff *)', 'Bash(python -m pytest *)', 'Bash(pip install *)'];

function approvalArgs(cfg, o) {
  if (cfg.approvalMode !== 'remote' || o.tools === 'none' || o.tools === 'web') {
    // The 'auto' safety classifier is not available for Haiku: under it every Write/Edit/Bash call is silently denied in -p mode,
    // so Haiku "finished" tasks without changing a file. Give Haiku file edits + the same safe command list instead.
    if (cfg.permissionMode === 'auto' && o.model === 'haiku' && o.tools && !['none', 'web', 'read'].includes(o.tools))
      return ['--strict-mcp-config', '--permission-mode', 'acceptEdits', '--allowedTools', SAFE_TOOLS.join(',')];
    return ['--strict-mcp-config', '--permission-mode', cfg.permissionMode];
  }
  const remote = require('./remote');
  const mcp = { mcpServers: { daagent: { command: process.execPath, args: [path.join(__dirname, 'permission-mcp.js')],
    env: { ELECTRON_RUN_AS_NODE: '1', DAAGENT_PORT: String(cfg.port), DAAGENT_INTERNAL_KEY: remote.INTERNAL_KEY, DAAGENT_LABEL: (o.label || '').slice(0, 120), DAAGENT_MODEL: o.model } } } };
  return ['--strict-mcp-config', '--mcp-config', JSON.stringify(mcp), '--permission-prompt-tool', 'mcp__daagent__approve',
    '--permission-mode', 'default', '--allowedTools', SAFE_TOOLS.join(',')];
}

const TOOLSETS = {
  none: '',
  web: 'WebSearch,WebFetch',
  read: 'Read,Glob,Grep',
  review: 'Read,Glob,Grep,Bash',
  write: 'Read,Write,Edit,Glob,Grep',
  build: 'Bash,Read,Write,Edit,Glob,Grep,WebSearch,WebFetch,TodoWrite'
};

function tierOf(modelName = '') {
  const m = modelName.toLowerCase();
  if (m.includes('opus')) return 'opus';
  if (m.includes('haiku')) return 'haiku';
  if (m.includes('sonnet')) return 'sonnet';
  if (m.includes('fable')) return 'opus';
  return 'sonnet';
}

function killTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') execFile('taskkill', ['/pid', String(pid), '/T', '/F'], () => { });
  else try { process.kill(-pid, 'SIGKILL'); } catch { try { process.kill(pid, 'SIGKILL'); } catch { } }
}

function summarizeTool(name, input = {}) {
  const v = input.command || input.file_path || input.pattern || input.query || input.url || input.description || '';
  return `${name}${v ? ' · ' + String(v).replace(/\s+/g, ' ').slice(0, 110) : ''}`;
}

/**
 * @param {object} o
 * @param {string} o.prompt
 * @param {'opus'|'sonnet'|'haiku'} o.model
 * @param {string} o.cwd
 * @param {keyof TOOLSETS} [o.tools]
 * @param {object} [o.schema]   JSON schema -> result.structured
 * @param {string} [o.system]   appended system prompt
 * @param {string} [o.effort]
 * @param {boolean} [o.chrome]
 * @param {number} [o.timeoutMs]
 * @param {string} [o.label]
 * @param {(ev:object)=>void} [o.onEvent]
 */
function runClaude(o) {
  const cfg = config.get();
  const args = ['-p', '--model', cfg.models[o.model] || o.model,
    '--output-format', 'stream-json', '--verbose',
    '--disable-slash-commands', '--exclude-dynamic-system-prompt-sections',
    ...approvalArgs(cfg, o),
    '--tools', TOOLSETS[o.tools || 'none'] ?? o.tools];
  if (o.schema) args.push('--json-schema', JSON.stringify(o.schema));
  if (o.system) args.push('--append-system-prompt', o.system);
  if (o.effort && o.model !== 'haiku') args.push('--effort', o.effort);
  args.push(o.chrome ? '--chrome' : '--no-chrome');

  const emit = o.onEvent || (() => { });
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(CLAUDE_BIN, args, { cwd: o.cwd, windowsHide: true, env: { ...process.env, DAAGENT: '1' } });
    active.add(child);
    child.on('close', () => active.delete(child));
    let buf = '', stderr = '', result = null, timedOut = false, limits = null;
    const timer = o.timeoutMs ? setTimeout(() => { timedOut = true; emit({ kind: 'warn', text: `${o.label || o.model} hit its time budget — stopping` }); killTree(child.pid); }, o.timeoutMs) : null;

    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        let e; try { e = JSON.parse(line); } catch { continue; }
        if (e.type === 'assistant' && e.message?.content) {
          for (const c of e.message.content) {
            if (c.type === 'tool_use' && c.name !== 'StructuredOutput') emit({ kind: 'tool', model: o.model, text: summarizeTool(c.name, c.input) });
            else if (c.type === 'text' && c.text?.trim()) emit({ kind: 'text', model: o.model, text: c.text.trim().slice(0, 240) });
          }
        } else if (e.type === 'rate_limit_event' && e.rate_limit_info) {
          const r = e.rate_limit_info, w = r.unifiedWindows || {};
          limits = {
            at: Date.now(), status: r.status,
            fiveHour: w.five_hour?.utilization ?? null, fiveHourResetsAt: (w.five_hour?.resetsAt || r.resetsAt || 0) * 1000,
            sevenDay: w.seven_day?.utilization ?? null, sevenDayResetsAt: (w.seven_day?.resetsAt || 0) * 1000
          };
          emit({ kind: 'limits', limits });
        } else if (e.type === 'result') result = e;
      }
    });
    child.stderr.on('data', (d) => { stderr += d; if (stderr.length > 20000) stderr = stderr.slice(-10000); });
    child.stdin.on('error', () => { });
    child.stdin.end(o.prompt);

    child.on('error', (err) => { clearTimeout(timer); resolve({ ok: false, error: 'spawn failed: ' + err.message, usage: {} }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const usage = {};
      for (const [name, u] of Object.entries(result?.modelUsage || {})) {
        const t = tierOf(name);
        usage[t] = usage[t] || { input: 0, output: 0, cache: 0, cost: 0, calls: 0 };
        usage[t].input += u.inputTokens || 0;
        usage[t].output += u.outputTokens || 0;
        usage[t].cache += (u.cacheReadInputTokens || 0) + (u.cacheCreationInputTokens || 0);
        usage[t].cost += u.costUSD || 0;
        usage[t].calls += 1;
      }
      const text = result?.result || '';
      const limited = (limits && limits.status === 'rejected') || /usage limit|rate.?limit|limit reached/i.test(result?.is_error ? text : '') || /usage limit/i.test(stderr);
      resolve({
        ok: !!result && !result.is_error && !timedOut,
        timedOut, limited, limits, code,
        text, structured: result?.structured_output ?? tryJson(text),
        summary: (text.match(/SUMMARY:\s*(.+)/i) || [])[1]?.slice(0, 300) || '',
        usage, cost: result?.total_cost_usd || 0, ms: Date.now() - started,
        error: result?.is_error ? text.slice(0, 500) : (!result ? (stderr.slice(-500) || `exit ${code}`) : '')
      });
    });
  });
}

function tryJson(t) {
  if (!t) return null;
  const s = t.indexOf('{'), e = t.lastIndexOf('}');
  if (s < 0 || e <= s) return null;
  try { return JSON.parse(t.slice(s, e + 1)); } catch { return null; }
}

module.exports = { runClaude, approvalArgs, tierOf, killTree, killAll, TOOLSETS, SAFE_TOOLS, CLAUDE_BIN };
