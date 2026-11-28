// Installs the DaAgent skill into ~/.claude/skills so every Claude Code session can use /daagent.
const fs = require('fs');
const os = require('os');
const path = require('path');

const src = path.join(__dirname, '..', 'skill', 'daagent');
const dst = path.join(os.homedir(), '.claude', 'skills', 'daagent');
fs.mkdirSync(dst, { recursive: true });
for (const f of fs.readdirSync(src)) fs.copyFileSync(path.join(src, f), path.join(dst, f));
console.log('DaAgent skill installed →', dst);
