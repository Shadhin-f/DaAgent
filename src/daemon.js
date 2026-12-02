#!/usr/bin/env node
// Headless mode: `node src/daemon.js [--run-now]`. The Electron app (npm start) embeds the same engine.
const { exec } = require('child_process');
const { Engine } = require('./engine');
const { startServer } = require('./server');
const config = require('./config');

const engine = new Engine();
const url = `http://127.0.0.1:${config.get().port}`;
startServer(engine, {
  openDashboard: () => exec(`start "" "${url}"`),
  openUrl: (u) => exec(`start "" "${u}"`)
});
engine.launchInfo = { cmd: process.execPath, args: [__filename] };
engine.quitApp = () => { engine.stop(); process.exit(0); };
engine.on('event', (e) => { if (e.type === 'log' && e.level !== 'text') console.log(`[${new Date(e.t).toLocaleTimeString()}] ${e.level.padEnd(6)} ${e.text}`); });
engine.start();
if (process.argv.includes('--run-now')) setTimeout(() => engine.runNow(), 1500);
process.on('SIGINT', () => { engine.stop(); process.exit(0); });
