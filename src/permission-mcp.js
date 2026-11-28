#!/usr/bin/env node
// Minimal stdio MCP server used as Claude Code's --permission-prompt-tool.
// Each permission request is forwarded to the DaAgent engine, which asks you on your phone/dashboard
// and answers allow/deny (or denies on timeout). Zero dependencies.
const http = require('http');

const PORT = +process.env.DAAGENT_PORT || 7777;
const KEY = process.env.DAAGENT_INTERNAL_KEY || '';
const LABEL = process.env.DAAGENT_LABEL || '';
const MODEL = process.env.DAAGENT_MODEL || '';

function send(msg) { process.stdout.write(JSON.stringify(msg) + '\n'); }

function ask(payload) {
  if (process.env.DAAGENT_PERM_TEST) return Promise.resolve({ behavior: process.env.DAAGENT_PERM_TEST });
  return new Promise((resolve) => {
    const body = JSON.stringify(payload);
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/internal/permission', method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Internal-Key': KEY, 'Content-Length': Buffer.byteLength(body) }, timeout: 0 }, (res) => {
      let b = ''; res.on('data', d => b += d);
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch { resolve({ behavior: 'deny', message: 'DaAgent returned an invalid decision' }); } });
    });
    req.on('error', (e) => resolve({ behavior: 'deny', message: 'DaAgent engine unreachable: ' + e.message }));
    req.end(body);
  });
}

let buf = '';
process.stdin.on('data', async (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    if (m.method === 'initialize') {
      send({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: m.params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'daagent', version: '0.2.0' } } });
    } else if (m.method === 'tools/list') {
      send({ jsonrpc: '2.0', id: m.id, result: { tools: [{ name: 'approve', description: 'Ask the DaAgent owner to approve a tool use',
        inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } }, required: ['tool_name', 'input'] } }] } });
    } else if (m.method === 'tools/call') {
      const a = m.params?.arguments || {};
      const d = await ask({ tool: a.tool_name, input: a.input, label: LABEL, model: MODEL, cwd: process.cwd() });
      const out = d.behavior === 'allow' ? { behavior: 'allow', updatedInput: a.input } : { behavior: 'deny', message: d.message || 'Denied by owner' };
      send({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: JSON.stringify(out) }] } });
    } else if (m.id !== undefined) {
      send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } });
    }
  }
});
