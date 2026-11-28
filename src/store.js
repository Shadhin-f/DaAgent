// Tiny JSON persistence with atomic writes. Everything DaAgent remembers lives in data/.
const fs = require('fs');
const path = require('path');
const { DATA } = require('./config');

fs.mkdirSync(DATA, { recursive: true });

function file(name) { return path.join(DATA, name + '.json'); }

function load(name, fallback) {
  try { return JSON.parse(fs.readFileSync(file(name), 'utf8')); } catch { return structuredClone(fallback); }
}

function save(name, obj) {
  const f = file(name);
  const tmp = f + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, f);
}

function appendLog(line) {
  try { fs.appendFileSync(path.join(DATA, 'events.log'), line + '\n'); } catch { }
}

module.exports = { load, save, appendLog };
