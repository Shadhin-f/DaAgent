// Remote access: pairing secret, request authentication, ntfy push and the tunnel-URL beacon.
//
// Security model
// - Requests that arrive through the Cloudflare tunnel carry CF headers / a non-local Host and MUST be
//   authenticated (cookie `da_s` or `Authorization: Bearer`). Direct localhost requests are trusted (as before).
// - The pairing key (256-bit) only ever travels in URL *fragments* (never sent to servers) or the HttpOnly cookie.
// - ntfy only receives notification text, the public launcher link and the (non-secret) tunnel URL.
const crypto = require('crypto');
const config = require('./config');
const store = require('./store');

const rnd = (n) => crypto.randomBytes(n).toString('base64url');

let R = store.load('remote', null);
if (!R || !R.token) {
  R = { token: rnd(32), ntfyTopic: 'daagent-' + rnd(15).replace(/[-_]/g, 'x').toLowerCase(), beaconTopic: 'daagent-b-' + rnd(15).replace(/[-_]/g, 'x').toLowerCase(), pairedAt: null, alwaysAllow: [] };
  store.save('remote', R);
}
const INTERNAL_KEY = rnd(24); // per-process secret for the permission MCP bridge

function save() { store.save('remote', R); }
function rotateToken() { R.token = rnd(32); R.pairedAt = null; save(); return R.token; }

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();
function safeEq(a, b) { return crypto.timingSafeEqual(sha(a), sha(b)); }

function isRemote(req) {
  if (req.headers['cf-connecting-ip'] || req.headers['cf-ray'] || req.headers['x-forwarded-for']) return true;
  const host = String(req.headers.host || '').toLowerCase();
  const port = config.get().port;
  return !(host === `127.0.0.1:${port}` || host === `localhost:${port}`);
}

function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function isAuthed(req) {
  const c = cookies(req).da_s;
  const h = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  return (c && safeEq(c, R.token)) || (h && safeEq(h, R.token));
}

// brute-force protection for pairing (keys are 256-bit, this is defence in depth)
const fails = new Map();
function clientIp(req) { return String(req.headers['cf-connecting-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '?'); }
function pairAllowed(req) {
  const f = fails.get(clientIp(req));
  return !f || f.count < 8 || Date.now() - f.at > 15 * 60_000;
}
function tryPair(req, key) {
  const ip = clientIp(req);
  if (key && safeEq(key, R.token)) {
    fails.delete(ip);
    R.pairedAt = Date.now(); save();
    return true;
  }
  const f = fails.get(ip) || { count: 0, at: 0 };
  f.count++; f.at = Date.now(); fails.set(ip, f);
  return false;
}
const pairCookie = () => `da_s=${encodeURIComponent(R.token)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=31536000`;

// ---------- launcher / pairing links
function launcherUrl() { const o = config.get().github.owner; return config.get().remote.launcherUrl || `https://${o.toLowerCase()}.github.io/DaAgent/remote/`; }
function pairingLink(tunnelUrl, permanent = false) {
  const frag = `k=${R.token}&b=${R.beaconTopic}&n=${R.ntfyTopic}`;
  // a permanent link needs no launcher: the phone opens DaAgent directly and stays signed in on that address
  return config.get().remote.useLauncher && !permanent ? `${launcherUrl()}#${frag}` : `${tunnelUrl}/m#${frag}`;
}

// ---------- ntfy
async function ntfy(topic, { title, message, priority = 3, tags = [], click } = {}) {
  if (!config.get().remote.ntfy) return false;
  try {
    const r = await fetch('https://ntfy.sh/', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ topic, title, message: String(message || '').slice(0, 900), priority, tags, ...(click ? { click } : {}) }),
      signal: AbortSignal.timeout(10_000)
    });
    return r.ok;
  } catch { return false; }
}
function push(title, body, { priority = 3, tags = [], route = '' } = {}) {
  const click = config.get().remote.useLauncher ? `${launcherUrl()}${route ? '#go=' + route : ''}` : undefined;
  return ntfy(R.ntfyTopic, { title, message: body, priority, tags, click });
}
function beacon(url) { return ntfy(R.beaconTopic, { title: 'daagent-url', message: url, priority: 1 }); }

module.exports = { get state() { return R; }, INTERNAL_KEY, isRemote, isAuthed, pairAllowed, tryPair, pairCookie, pairingLink, launcherUrl, push, beacon, rotateToken, save, safeEq };
