// Cloudflare quick tunnel manager: exposes the local DaAgent server at a random https://*.trycloudflare.com URL.
// No Cloudflare account needed. Restarts automatically; every new URL is published to your phone.
const { spawn } = require('child_process');
const fs = require('fs');
const config = require('./config');
const { killTree } = require('./claude');

class Tunnel {
  constructor(engine) { this.engine = engine; this.url = null; this.child = null; this.restarts = 0; this.stopped = false; this.status = 'off'; }

  bin() {
    const c = config.get().remote.cloudflared;
    return c && fs.existsSync(c) ? c : 'cloudflared';
  }

  start() {
    if (!config.get().remote.enabled || this.child) return;
    this.stopped = false;
    this.status = 'connecting';
    const port = config.get().port;
    const child = this.child = spawn(this.bin(), ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { windowsHide: true });
    let found = false;
    const onData = (d) => {
      const m = String(d).match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
      if (m && !found) {
        found = true; this.url = m[0]; this.status = 'online'; this.restarts = 0;
        this.engine.onTunnel(this.url);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (e) => { this.status = 'error: ' + e.message; this.engine.log('Tunnel failed to start: ' + e.message, 'warn'); });
    child.on('close', () => {
      this.child = null; this.url = null;
      if (this.stopped) { this.status = 'off'; return; }
      this.status = 'reconnecting';
      this.engine.onTunnel(null);
      const wait = Math.min(300_000, 5_000 * 2 ** this.restarts++);
      setTimeout(() => this.start(), wait);
    });
  }

  restart() { this.restarts = 0; if (this.child) killTree(this.child.pid); else this.start(); } // close handler reconnects

  stop() { this.stopped = true; if (this.child) killTree(this.child.pid); }
}

module.exports = { Tunnel };
