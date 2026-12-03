// DaAgent mobile remote — pairs once, then streams live state over SSE through the Cloudflare tunnel.
const $ = (s) => document.querySelector(s);
const MC = { opus: '#b77bff', sonnet: '#00e5ff', haiku: '#b6ff3b', git: '#ffb020' };
const PHASES = ['research', 'ideate', 'architect', 'scaffold', 'build', 'review', 'fix', 'polish', 'publish'];
let S = null, es = null, filter = 'all';
const logs = [];
const ls = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { } } };

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmt = (ms) => { if (ms == null || !isFinite(ms)) return '--:--'; ms = Math.max(0, ms); const h = Math.floor(ms / 36e5), m = Math.floor(ms / 6e4) % 60, s = Math.floor(ms / 1e3) % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`; };
const tm = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const k = (n) => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(Math.round(n || 0));
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('on'), 2200); }
async function post(p, body) {
  try {
    const r = await fetch(p, { method: 'POST', credentials: 'same-origin', headers: { 'X-DaAgent': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    if (r.status === 401) { showPair(); return null; }
    return await r.json();
  } catch { toast('Connection lost'); return null; }
}

// ---------- pairing
async function pair(key) {
  const r = await fetch('/api/pair', { method: 'POST', credentials: 'same-origin', headers: { 'X-DaAgent': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) }).catch(() => null);
  if (r && r.ok) return true;
  $('#pairErr').textContent = r ? (await r.json().catch(() => ({}))).error || 'Pairing failed' : 'DaAgent unreachable';
  return false;
}
function showPair() { $('#pair').hidden = false; $('#app').hidden = true; if (es) { es.close(); es = null; } }
$('#pairForm').onsubmit = async (e) => { e.preventDefault(); if (await pair($('#pairKey').value.trim())) start(); };

async function boot() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (h.get('n')) ls.set('da_ntfy', h.get('n'));
  if (h.get('k')) await pair(h.get('k'));
  const go = h.get('go');
  if (location.hash) history.replaceState(null, '', location.pathname); // drop the key from the address bar
  const r = await fetch('/api/state', { credentials: 'same-origin' }).catch(() => null);
  if (!r || r.status === 401) return showPair();
  start(go);
}

function start(go) {
  $('#pair').hidden = true; $('#app').hidden = false;
  if (go) nav(go);
  connect();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });
}

// Live updates: Server-Sent Events, with automatic fallback to polling if a proxy buffers the stream.
let gotEvent = false, pollT = null;
function startPolling() {
  if (pollT) return;
  if (es) { es.close(); es = null; }
  const poll = async () => {
    const r = await fetch('/api/state', { credentials: 'same-origin', cache: 'no-store' }).catch(() => null);
    if (r && r.status === 401) { clearInterval(pollT); pollT = null; return showPair(); }
    if (r && r.ok) { $('#conn').classList.add('ok'); const prev = S; S = await r.json(); render(prev); } else $('#conn').classList.remove('ok');
    const lr = await fetch('/api/logs', { credentials: 'same-origin', cache: 'no-store' }).catch(() => null);
    if (lr && lr.ok) { const l = await lr.json(); logs.length = 0; l.forEach(x => logs.push(x)); if ($('#v-feed').classList.contains('on')) renderFeed(); }
  };
  poll(); pollT = setInterval(poll, 3000);
}
function connect() {
  if (es) es.close();
  gotEvent = false;
  setTimeout(() => { if (!gotEvent) startPolling(); }, 6000);
  es = new EventSource('/api/events', { withCredentials: true });
  es.addEventListener('state', (e) => { gotEvent = true; const prev = S; S = JSON.parse(e.data).state; render(prev); });
  es.addEventListener('backlog', (e) => { logs.length = 0; JSON.parse(e.data).logs.forEach(l => logs.push(l)); renderFeed(); });
  es.addEventListener('log', (e) => { logs.push(JSON.parse(e.data)); if (logs.length > 300) logs.shift(); if ($('#v-feed').classList.contains('on')) renderFeed(); });
  es.onopen = () => $('#conn').classList.add('ok');
  es.onerror = async () => {
    $('#conn').classList.remove('ok');
    const r = await fetch('/api/state', { credentials: 'same-origin' }).catch(() => null);
    if (r && r.status === 401) showPair();
  };
}

// ---------- navigation
let curView = 'home';
function nav(v) {
  curView = v;
  document.querySelectorAll('.nav button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
  document.querySelectorAll('.view').forEach(x => x.classList.toggle('on', x.id === 'v-' + v));
  if (v === 'feed') renderFeed();
  scrollTo(0, 0);
}
document.querySelectorAll('.nav button').forEach(b => b.onclick = () => nav(b.dataset.v));

// ---------- render
function render(prev) {
  if (!S) return;
  // reload when DaAgent's UI was updated (never while you're typing)
  if (S.ui && window.__ui && S.ui !== window.__ui && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName || '')) return location.reload();
  window.__ui = window.__ui || S.ui;
  const st = S.status, a = S.activity;
  const color = MC[a?.model] || (st === 'working' ? '#b6ff3b' : S.paused ? '#ffb020' : '#00e5ff');
  $('#hero').className = 'hero ' + (st === 'working' ? 'working' : S.paused ? 'paused' : '');
  $('#hero').style.setProperty('--mc', color);
  document.querySelector('.orb').style.setProperty('--mc', color);
  const mr = S.marketing?.run;
  $('#heroSt').textContent = { working: 'WORKING', waiting: 'STANDBY', paused: 'PAUSED', idle: 'IDLE', marketing: 'MARKETING' }[st] || st.toUpperCase();
  $('#heroSub').textContent = S.run ? S.run.reason : mr ? '📣 ' + (mr.reason || 'marketing') : (S.decision?.reason || '');
  $('#hdrSub').textContent = S.project ? `${S.project.name} · ${S.project.phase} ${S.project.progress}%${S.project.awaitingOwner ? ' · ⚠ needs you' : ''}` : (S.decision?.reason || '');
  $('#bRun').disabled = !!(S.run || mr);
  $('#bPause').textContent = S.paused ? '▶ RESUME' : '⏸ PAUSE';
  $('#bAbort').hidden = !(S.run || mr);
  const nd = promo.count(); $('#mkBadge').hidden = !nd; $('#mkBadge').textContent = nd;
  $('#activityCard').hidden = !a;
  if (a) $('#activity').innerHTML = `<span class="chip m-${a.model}"><i></i>${a.model}</span> ${esc(a.label)}`;

  // project
  const p = S.project;
  $('#pName').textContent = p ? p.name : 'No active project';
  $('#pTag').textContent = p ? (p.idea?.tagline || 'Scouting trends…') : 'The next session scouts trends and invents one.';
  $('#pBar').style.width = (p?.progress || 0) + '%';
  $('#pPct').textContent = p ? `${p.progress}% · ${p.phase.toUpperCase()}` : '';
  $('#repo').hidden = !p?.repoUrl; if (p?.repoUrl) $('#repo').href = p.repoUrl;
  const ci = p ? PHASES.indexOf(p.phase) : -1;
  const SHORT = { research: 'scout', ideate: 'idea', architect: 'plan', scaffold: 'base', build: 'build', review: 'review', fix: 'fix', polish: 'polish', publish: 'ship' };
  $('#pipe').innerHTML = PHASES.map((ph, i) => `<div class="${i < ci ? 'done' : i === ci ? 'act' : ''}">${SHORT[ph]}</div>`).join('');

  if (S.remote?.launcher) ls.set('da_launcher', S.remote.launcher);
  // window
  const w = S.window || {}, now = Date.now();
  if (w.start && w.end > now) {
    const span = w.end - w.start, f = (t) => Math.max(0, Math.min(1, (t - w.start) / span)) * 100;
    $('#winEl').style.width = f(now) + '%';
    const zones = S.config.scheduleMode === 'custom' ? S.config.slots : [[S.config.windowHours * 60 - S.config.lastHourMinutes, S.config.windowHours * 60]];
    $('#winZones').innerHTML = zones.map(([a, b]) => `<div class="win-lh" style="left:${a * 60e3 / span * 100}%;width:${(b - a) * 60e3 / span * 100}%"></div>`).join('');
    $('#winNow').style.left = `calc(${f(now)}% - 1px)`;
    $('#winRuns').innerHTML = (S.runs || []).filter(r => (r.end || now) > w.start).map(r => `<div class="win-run" style="left:${f(r.start)}%;width:${Math.max(1, f(r.end || r.deadline) - f(r.start))}%"></div>`).join('');
    $('#winTxt').textContent = ` ${tm(w.start)} → ${tm(w.end)}`;
  } else { $('#winZones').innerHTML = ''; $('#winEl').style.width = 0; $('#winRuns').innerHTML = ''; $('#winTxt').textContent = ' none open'; }
  const L = S.limits, pct = (v) => v == null ? '—' : Math.round(v * 100) + '%';
  $('#m5').style.width = (L?.fiveHour || 0) * 100 + '%'; $('#m5t').textContent = pct(L?.fiveHour);
  $('#m7').style.width = (L?.sevenDay || 0) * 100 + '%'; $('#m7t').textContent = pct(L?.sevenDay);

  // model mix
  const u = S.usage || {}, tot = ['opus', 'sonnet', 'haiku'].reduce((s, t) => s + (u[t]?.cost || 0), 0);
  $('#mix').innerHTML = ['opus', 'sonnet', 'haiku'].map(t => `<div class="mixrow m-${t}"><span>${t.toUpperCase()}</span><div class="bar"><i style="width:${tot ? (u[t]?.cost || 0) / tot * 100 : 0}%"></i></div><b>${u[t]?.calls || 0} · ${k(u[t]?.output)}</b></div>`).join('');

  renderApprovals(prev); renderBuild(); renderControl(); promo.update(S); cmdBox.update(S); evo.update(S); tick();
}

function renderApprovals(prev) {
  const ps = S.permissions || [];
  $('#badge').hidden = !ps.length; $('#badge').textContent = ps.length;
  const fresh = ps.filter(x => !(prev?.permissions || []).some(y => y.id === x.id));
  if (fresh.length && prev) { navigator.vibrate?.([80, 60, 80]); toast(`🔐 ${fresh[0].tool} needs approval`); }
  $('#modeChip').textContent = S.config.approvalMode === 'remote' ? 'ASK ME' : 'AUTO';
  $('#perms').innerHTML = ps.length ? ps.map(x => `
    <div class="perm" data-id="${x.id}">
      <h3>${esc(x.tool)} <span data-exp="${x.expiresAt}">--:--</span></h3>
      <div class="ctx">${esc(x.project || '')} · <span class="chip m-${x.model}"><i></i>${esc(x.model || '')}</span> ${esc(x.label || '')}</div>
      <pre>${esc(x.summary)}</pre>
      <div class="pa"><button class="btn primary" data-act="allow">ALLOW</button><button class="btn" data-act="always">ALWAYS</button><button class="btn danger" data-act="deny">DENY</button></div>
    </div>`).join('') : `<div class="empty">No pending approvals.<br><br>${S.config.approvalMode === 'remote' ? 'Agents will ask here before any risky action.' : 'Mode is AUTO — Claude\'s safety classifier decides. Switch to <b>ASK ME</b> in Control to approve actions yourself.'}</div>`;
  $('#rules').innerHTML = (S.remote.alwaysAllow || []).map(r => `<span class="rule">${esc(r)}<b data-rule="${esc(r)}">✕</b></span>`).join('') || '<span class="dim">none</span>';
}
$('#perms').onclick = async (e) => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const id = b.closest('.perm').dataset.id, act = b.dataset.act;
  b.closest('.perm').style.opacity = .4;
  await post('/api/permission', { id, decision: act === 'deny' ? 'deny' : 'allow', always: act === 'always' });
  toast(act === 'deny' ? 'Denied' : act === 'always' ? 'Allowed — and remembered' : 'Allowed');
};
$('#rules').onclick = (e) => { const r = e.target.closest('[data-rule]'); if (r) post('/api/always-allow/clear', { key: r.dataset.rule }); };

function renderBuild() {
  const p = S.project;
  const tasks = p?.tasks || [], next = tasks.find(t => t.status === 'pending');
  $('#taskCount').textContent = tasks.length ? `${tasks.filter(t => t.status === 'done').length}/${tasks.length}` : '';
  $('#tasks').innerHTML = tasks.map(t => {
    const m = t.model || (t.difficulty <= 2 ? 'haiku' : 'sonnet');
    return `<li class="${t.status} ${t === next ? 'next' : ''}"><span class="st">${t.status === 'done' ? '✓' : t.status === 'skipped' ? '✗' : t === next ? '▸' : '○'}</span><span class="tt">${esc(t.id)} · ${esc(t.title)}</span><span class="chip m-${m}">d${t.difficulty}</span></li>`;
  }).join('') || '<div class="empty">Tasks appear after Opus architects the project.</div>';
  $('#dirs').innerHTML = (p?.directives || []).map(d => `<div class="item"><p>📣 ${esc(d.text)} <span class="dim">· ${tm(d.t)}</span></p></div>`).join('') || '<div class="dim">none yet — send one from Control</div>';
  $('#notes').innerHTML = (p?.notes || []).slice().reverse().map(n => `<div class="item"><p>${esc(n)}</p></div>`).join('') || '<div class="dim">—</div>';
  $('#shipped').innerHTML = (S.registry || []).map(r => `<div class="item"><h4>${esc(r.name)}<span class="chip ${r.status === 'shipped' ? 'm-haiku' : r.status === 'abandoned' ? 'm-git' : 'm-sonnet'}"><i></i>${esc(r.status)} ${r.progress ?? ''}%</span></h4><p>${esc(r.tagline || '')}</p>${r.repoUrl ? `<p><a href="${esc(r.repoUrl)}" target="_blank" rel="noopener">${esc(r.repoUrl.replace('https://', ''))}</a></p>` : ''}${r.run ? `<p class="mono">$ ${esc(r.run)}</p>` : ''}</div>`).join('') || '<div class="dim">Nothing shipped yet.</div>';
  const tr = S.trends?.trends;
  $('#trends').innerHTML = tr ? [...tr].sort((a, b) => b.heat - a.heat).map(t => `<div class="item"><h4>${esc(t.title)}<span class="chip m-git">${t.heat}/10</span></h4><p>${esc(t.summary)}</p><div class="heat" style="width:${t.heat * 10}%"></div></div>`).join('') : '<div class="dim">No research yet.</div>';
}

const slotEd = SlotEditor($('#slotEditor'), { post, toast });
const promo = PromotePanel($('#promote'), { post, toast });
const cmdBox = CommandBox($('#cmd'), { post, toast, compact: true });
const evo = EvolvePanel($('#evolve'), { post, toast });
function renderControl() {
  const c = S.config;
  slotEd.update(S);
  document.querySelectorAll('#segMode button').forEach(b => b.classList.toggle('on', b.dataset.v === c.approvalMode));
  $('#sWork').textContent = c.workMinutes; $('#sTimeout').textContent = c.permissionTimeoutMinutes;
  const vals = { startWhenIdle: c.startWhenIdle, deferWhileUserActive: c.deferWhileUserActive, useBrowser: c.useBrowser, notify: c.notify, ntfy: S.remote.ntfy };
  document.querySelectorAll('.tog').forEach(t => { if (document.activeElement !== t) t.checked = !!vals[t.dataset.k]; });
  const topic = S.remote.ntfyTopic || ls.get('da_ntfy');
  $('#ntfyLink').href = `https://ntfy.sh/${topic}`; $('#ntfyTopic').textContent = topic ? `topic: ${topic}` : '';
  $('#inbox').innerHTML = (S.inbox || []).map(i => `<div class="item"><p>💡 ${esc(i)}</p></div>`).join('');
}

function renderFeed() {
  const want = (l) => filter === 'all' || (filter === 'agent' ? ['agent', 'tool', 'text', 'result'].includes(l.level) : ['notify', 'warn', 'error'].includes(l.level));
  $('#feed').innerHTML = logs.filter(want).slice(-150).reverse().map(l => {
    const who = l.model || ({ notify: 'daagent', warn: 'warn', error: 'error', info: 'sys', result: 'result' }[l.level] || l.level);
    return `<div class="ln ${l.level} ${l.model ? 'm-' + l.model : ''}"><span class="t">${new Date(l.t).toLocaleTimeString([], { hour12: false })}</span><span class="w">${esc(who).toUpperCase().slice(0, 7)}</span><span class="x">${l.level === 'tool' ? '⟶ ' : ''}${esc(l.text)}</span></div>`;
  }).join('');
}
$('#filters').onclick = (e) => { const b = e.target.closest('.fchip'); if (!b) return; filter = b.dataset.f; document.querySelectorAll('.fchip').forEach(x => x.classList.toggle('on', x === b)); renderFeed(); };

function tick() {
  if (!S) return;
  const now = Date.now();
  const mr = S.marketing?.run;
  $('#heroTime').textContent = S.run ? fmt(S.run.deadline - now) : mr ? fmt(mr.deadline - now) : S.paused ? '— —' : fmt(S.decision?.nextAt ? S.decision.nextAt - now : null);
  document.querySelectorAll('[data-exp]').forEach(el => el.textContent = 'auto-deny ' + fmt(+el.dataset.exp - now));
}
setInterval(tick, 1000);

// ---------- controls
$('#bRun').onclick = async () => { const r = await post('/api/run-now'); toast(r?.ok ? 'Session starting' : (r?.reason || 'Not possible right now')); };
$('#bPause').onclick = () => post(S?.paused ? '/api/resume' : '/api/pause').then(() => toast(S?.paused ? 'Resumed' : 'Pausing after current step'));
$('#bAbort').onclick = () => { if (confirm('Stop the current session now? Work so far is committed.')) post('/api/abort').then(() => toast('Stopping…')); };
$('#bSkip').onclick = async () => { if (!confirm('Shelve the current project? DaAgent will invent a new one next session.')) return; const r = await post('/api/skip-project'); toast(r?.ok ? 'Project shelved' : 'Only possible while no session is running'); };
$('#bUnpair').onclick = async () => { if (!confirm('Unpair this phone?')) return; await post('/api/unpair'); showPair(); };
$('#ideaSend').onclick = async () => { const v = $('#ideaIn').value.trim(); if (!v) return; if (await post('/api/idea', { text: v })) { $('#ideaIn').value = ''; toast('💡 Idea added'); } };
$('#segMode').onclick = (e) => { const b = e.target.closest('button'); if (b) post('/api/config', { approvalMode: b.dataset.v }).then(() => toast(b.dataset.v === 'remote' ? 'Agents will ask you before risky actions' : 'Safety classifier decides automatically')); };
document.querySelectorAll('[data-step]').forEach(b => b.onclick = () => {
  const key = b.dataset.step, cur = key === 'workMinutes' ? S.config.workMinutes : S.config.permissionTimeoutMinutes;
  post('/api/config', { [key]: cur + +b.dataset.d });
});
document.querySelectorAll('.tog').forEach(t => t.onchange = () => post('/api/config', { [t.dataset.k]: t.checked }));

// ---------- link watchdog: when the PC sleeps, its Cloudflare link dies and a new one is created on wake.
// If this page's link stops answering, hand over to the launcher, which waits for the PC and opens the new link.
let lastOk = Date.now(), leaving = false;
async function watchdog() {
  if (document.hidden || leaving || $('#app').hidden) return;
  const ok = await fetch('/healthz', { cache: 'no-store', signal: AbortSignal.timeout(6000) })
    .then(r => r.ok ? r.text() : '').then(t => t === 'daagent-ok').catch(() => false);
  if (ok) { lastOk = Date.now(); $('#lost').hidden = true; return; }
  const gone = Date.now() - lastOk, launcher = ls.get('da_launcher');
  $('#lost').hidden = gone < 8000;
  if (gone > 15000 && launcher && /trycloudflare.com$/.test(location.hostname)) {
    leaving = true; location.replace(launcher + (curView !== 'home' ? '#go=' + curView : ''));
  }
}
setInterval(watchdog, 5000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) watchdog(); });

boot();
