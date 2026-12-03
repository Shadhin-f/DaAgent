// Phone link manager.
//  - Tailscale Funnel (preferred): one permanent https://<pc>.<tailnet>.ts.net link that survives restarts, sleep and reboots.
//    Free, no domain needed. The funnel setting lives in the Tailscale service, so the link is back as soon as the PC is.
//  - Cloudflare quick tunnel (fallback, no account): a random https://*.trycloudflare.com link that changes on every start;
//    the GitHub Pages launcher finds the current one through the ntfy beacon.
// provider 'auto' uses Tailscale as soon as it is installed and signed in (checked every few minutes, no restart needed).
const { spawn, execFile } = require('child_process');
const fs = require('fs');
const config = require('./config');
const { killTree } = require('./claude');

const MIN = 60_000;
const TS_PATHS = ['C:\\Program Files\\Tailscale\\tailscale.exe', '/usr/bin/tailscale', '/usr/local/bin/tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale'];

function exec(bin, args, timeout = 20_000) {
  return new Promise((resolve) => execFile(bin, args, { timeout, windowsHide: true }, (err, out, errOut) =>
    resolve({ ok: !err, out: String(out || ''), err: String(errOut || '') + (err && !errOut ? err.message : '') })));
}

/** Tailscale state on this PC: installed? signed in? its permanent https name. */
async function tailscaleInfo() {
  const c = config.get().remote.tailscale;
  const bin = [c, ...TS_PATHS].find(p => p && fs.existsSync(p)) || null;
  if (!bin) return { installed: false };
  const r = await exec(bin, ['status', '--json']);
  let j = null; try { j = JSON.parse(r.out); } catch { }
  const dns = String(j?.Self?.DNSName || '').replace(/\.$/, '');
  return { installed: true, bin, running: j?.BackendState === 'Running', state: j?.BackendState || 'not running', dns, url: dns ? `https://${dns}` : null };
}

class Tunnel {
  constructor(engine) {
    this.engine = engine; this.url = null; this.child = null; this.restarts = 0; this.stopped = true;
    this.status = 'off'; this.provider = null; this.static = false; this.setupUrl = null; this.hint = null; this.ts = null;
  }

  cfBin() {
    const c = config.get().remote.cloudflared;
    return c && fs.existsSync(c) ? c : 'cloudflared';
  }

  async start() {
    if (!config.get().remote.enabled) return;
    this.stopped = false;
    const want = config.get().remote.provider || 'auto';
    if (want !== 'cloudflare') {
      this.ts = await tailscaleInfo();
      if (this.ts.running && this.ts.url) return this.startTailscale();
      this.hint = !this.ts.installed ? 'Install Tailscale and sign in for a permanent link (it switches over by itself).'
        : `Tailscale is ${this.ts.state} — open Tailscale and sign in for the permanent link.`;
    }
    this.startQuick();
    clearInterval(this.watchT);   // switch to the permanent link once Tailscale is ready
    if (want !== 'cloudflare') this.watchT = setInterval(() => this.upgrade(), 3 * MIN);
  }

  async upgrade() {
    if (this.stopped || this.provider === 'tailscale' || this.busy) return;
    const ts = await tailscaleInfo();
    this.ts = ts;
    if (!(ts.running && ts.url)) return;
    this.engine.log('Tailscale is ready — moving the phone remote to its permanent link', 'notify');
    clearInterval(this.watchT); this.watchT = null;
    this.killQuick();
    this.url = null; this.engine.onTunnel(null);   // the temporary link is gone; don't health-check or show it
    this.startTailscale();
  }

  // ---------- Tailscale Funnel
  async startTailscale() {
    if (this.busy) return; this.busy = true;
    this.provider = 'tailscale'; this.static = true; this.hint = null;
    this.status = 'connecting';
    const port = config.get().port;
    // `funnel --bg` stores the setting in the Tailscale service and returns. The first time, Funnel must be enabled
    // for the tailnet: the CLI prints an approval link and waits until you open it and click Enable.
    const child = spawn(this.ts.bin, ['funnel', '--bg', `http://127.0.0.1:${port}`], { windowsHide: true });
    let out = '';
    const onData = (d) => {
      out += d;
      const m = out.match(/https:\/\/login\.tailscale\.com\/\S+/);
      if (m && this.setupUrl !== m[0]) {
        this.setupUrl = m[0]; this.status = 'needs approval';
        this.engine.log(`📱 One-time step: allow Tailscale Funnel for your permanent phone link → ${m[0]}`, 'notify');
        this.engine.broadcast();
      }
    };
    child.stdout.on('data', onData); child.stderr.on('data', onData);
    child.stdin.end();
    const timer = setTimeout(() => killTree(child.pid), 30 * MIN);   // stop waiting for the approval after 30 min; retried later
    child.on('error', (e) => { out += e.message; });
    child.on('close', (code) => {
      clearTimeout(timer); this.busy = false;
      if (this.stopped) return;
      if (code === 0) {
        this.setupUrl = null; this.url = this.ts.url; this.status = 'online'; this.restarts = 0;
        this.engine.onTunnel(this.url);
      } else {
        const why = out.trim().split('\n').filter(Boolean).slice(-2).join(' ').slice(0, 300) || `exit ${code}`;
        this.engine.log(`Tailscale Funnel did not start: ${why}`, 'warn');
        this.status = 'error: ' + why.slice(0, 120);
        if (!this.url) { this.provider = null; this.static = false; this.startQuick(); this.watchT = setInterval(() => this.upgrade(), 10 * MIN); }   // keep the phone working meanwhile
      }
      this.engine.broadcast();
    });
  }

  // ---------- Cloudflare quick tunnel (fallback)
  startQuick() {
    if (this.child || this.stopped) return;
    this.provider = 'cloudflare'; this.static = false;
    this.status = 'connecting';
    const port = config.get().port;
    const child = this.child = spawn(this.cfBin(), ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${port}`], { windowsHide: true });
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
      if (this.child !== child) return;
      this.child = null;
      if (this.stopped || this.provider !== 'cloudflare') return;
      this.url = null;
      this.status = 'reconnecting';
      this.engine.onTunnel(null);
      const wait = Math.min(300_000, 5_000 * 2 ** this.restarts++);
      setTimeout(() => this.startQuick(), wait);
    });
  }
  killQuick() { const c = this.child; this.child = null; if (c) killTree(c.pid); }

  /** The link stopped answering. */
  async restart() {
    this.restarts = 0;
    if (this.provider === 'tailscale') {
      const ts = this.ts = await tailscaleInfo();
      if (ts.running && ts.url) return this.startTailscale();   // re-apply the funnel setting; same link
      this.engine.log(`Tailscale is ${ts.installed ? ts.state : 'not installed'} — using a temporary link until it is back`, 'warn');
      this.url = null; this.engine.onTunnel(null);
      this.startQuick(); clearInterval(this.watchT); this.watchT = setInterval(() => this.upgrade(), 3 * MIN);
      return;
    }
    if (this.child) killTree(this.child.pid); else this.startQuick();   // close handler reconnects
  }

  stop() { this.stopped = true; clearInterval(this.watchT); this.killQuick(); }   // a Tailscale funnel stays configured: the link is back with DaAgent
}

module.exports = { Tunnel, tailscaleInfo };
