// DaAgent dashboard — live via Server-Sent Events from the local engine.
const $ = (s) => document.querySelector(s);
const NS = 'http://www.w3.org/2000/svg';
const MC = { opus: '#b77bff', sonnet: '#00e5ff', haiku: '#b6ff3b', git: '#ffb020', router: '#00e5ff' };
const ICON = { research: '◎', ideate: '✦', architect: '⌬', scaffold: '▣', build: '⚙', review: '◈', fix: '✚', polish: '✧', publish: '⇪' };
const MODEL_LBL = { opus: 'OPUS', sonnet: 'SONNET', haiku: 'HAIKU', git: 'GIT', router: 'HAIKU·SONNET' };
let S = null;

const post = (p, body) => fetch(p, { method: 'POST', headers: { 'X-DaAgent': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }).then(r => r.json()).catch(() => null);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fmtDur = (ms) => {
  if (ms == null || !isFinite(ms)) return '--:--';
  ms = Math.max(0, ms); const h = Math.floor(ms / 3600e3), m = Math.floor(ms / 60e3) % 60, s = Math.floor(ms / 1e3) % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
};
const tm = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const dm = (t) => new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short' });
const k = (n) => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(Math.round(n || 0));

// ---------- SSE
function connect() {
  const es = new EventSource('/api/events');
  es.addEventListener('state', (e) => { S = JSON.parse(e.data).state; render(); });
  es.addEventListener('backlog', (e) => { $('#console').innerHTML = ''; JSON.parse(e.data).logs.forEach(addLog); });
  es.addEventListener('log', (e) => addLog(JSON.parse(e.data)));
  es.onerror = () => { setStatus('offline', 'OFFLINE'); $('#decision').textContent = 'Engine not reachable — is DaAgent running?'; };
}

// ---------- header
function setStatus(cls, text) { $('#status').className = 'status s-' + cls; $('#statusText').textContent = text; }

function render() {
  if (!S) return;
  // reload when DaAgent's UI was updated (never while you're typing)
  if (S.ui && window.__ui && S.ui !== window.__ui && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName || '')) return location.reload();
  window.__ui = window.__ui || S.ui;
  const st = S.status;
  const mr = S.marketing?.run;
  setStatus(st === 'marketing' ? 'working' : st, { working: 'WORKING', waiting: 'STANDBY', paused: 'PAUSED', idle: 'IDLE', marketing: 'MARKETING' }[st] || st.toUpperCase());
  $('#decision').textContent = S.run ? `${S.run.reason}` : mr ? `📣 Marketing: ${mr.reason || ''}` : (S.decision?.reason || '—');
  $('#btnRun').disabled = !!(S.run || mr);
  promo.update(S); cmdBox.update(S); evo.update(S);
  const ne = evo.count(); $('#evBadge').hidden = !ne; $('#evBadge').textContent = ne;
  const nd = promo.count(); $('#mkBadge').hidden = !nd; $('#mkBadge').textContent = nd;
  $('#btnPause').textContent = S.paused ? '▶ RESUME' : '⏸ PAUSE';
  $('#lgZone').textContent = S.config.scheduleMode === 'custom' ? 'your work slots' : 'last hour zone';
  slotEd.update(S);
  renderFlow(); renderWindow(); renderProject(); renderChart(); renderModels(); renderIntel(); renderFoot(); renderPerms();
  const a = S.activity;
  $('#actHint').innerHTML = a ? `<span class="chip m-${a.model}"><i></i>${a.model} · ${esc(a.label).slice(0, 48)}</span>` : (S.run ? 'between steps' : 'idle');
  document.querySelectorAll('.lane').forEach(l => l.classList.toggle('live', !!a && l.classList.contains('m-' + a.model)));
}

// ---------- flow chart
function el(tag, attrs = {}, parent) { const e = document.createElementNS(NS, tag); for (const [a, v] of Object.entries(attrs)) e.setAttribute(a, v); parent && parent.appendChild(e); return e; }
function hex(cx, cy, r) { return Array.from({ length: 6 }, (_, i) => { const a = Math.PI / 6 + i * Math.PI / 3; return `${cx + r * Math.cos(a)},${cy + r * Math.sin(a)}`; }).join(' '); }

let flowKey = '';
function renderFlow() {
  const phases = S.phases, p = S.project;
  const cur = p ? phases.findIndex(x => x.id === p.phase) : -1;
  const liveModel = S.activity?.model;
  const key = `${cur}|${!!S.run}|${liveModel}|${phases.length}|${p?.progress}|${p?.awaitingOwner}`;
  if (key === flowKey) return; flowKey = key;
  const svg = $('#flowSvg'); svg.innerHTML = '';
  const defs = el('defs', {}, svg);
  const f = el('filter', { id: 'glow', x: '-50%', y: '-50%', width: '200%', height: '200%' }, defs);
  el('feGaussianBlur', { stdDeviation: '4', result: 'b' }, f);
  const m = el('feMerge', {}, f); el('feMergeNode', { in: 'b' }, m); el('feMergeNode', { in: 'SourceGraphic' }, m);
  const g = el('linearGradient', { id: 'edgeGrad' }, defs);
  el('stop', { offset: '0', 'stop-color': '#00e5ff' }, g); el('stop', { offset: '1', 'stop-color': '#ff2bd6' }, g);

  const n = phases.length, pos = phases.map((_, i) => ({ x: 60 + i * (880 / (n - 1)), y: i % 2 ? 182 : 92 }));
  // edges
  for (let i = 0; i < n - 1; i++) {
    const a = pos[i], b = pos[i + 1], mx = (a.x + b.x) / 2;
    const d = `M${a.x},${a.y} C${mx},${a.y} ${mx},${b.y} ${b.x},${b.y}`;
    const cls = i < cur - 1 || (i === cur - 1 && !S.run) ? 'edge done' : i === cur - 1 ? 'edge flowing' : 'edge';
    const path = el('path', { d, class: i < cur ? (i === cur - 1 && S.run ? 'edge flowing' : 'edge done') : cls }, svg);
    if (i === cur - 1 && S.run) {
      const c = el('circle', { r: 3.5, class: 'spark' }, svg);
      const am = el('animateMotion', { dur: '1.4s', repeatCount: 'indefinite', path: d }, c);
    }
  }
  // review <-> fix loop & opus guidance arc
  const rv = phases.findIndex(x => x.id === 'review'), fx = phases.findIndex(x => x.id === 'fix'), bd = phases.findIndex(x => x.id === 'build'), ar = phases.findIndex(x => x.id === 'architect');
  if (rv >= 0 && fx >= 0) {
    const lowY = (y) => y + (y > 140 ? 74 : 60);
    el('path', { d: `M${pos[fx].x},${lowY(pos[fx].y)} C${pos[fx].x},274 ${pos[rv].x},274 ${pos[rv].x},${lowY(pos[rv].y)}`, class: 'loop' }, svg);
    const t = el('text', { x: (pos[fx].x + pos[rv].x) / 2, y: 276, class: 'loop-lbl', 'text-anchor': 'middle' }, svg); t.textContent = '↺ RE-REVIEW';
  }
  if (ar >= 0 && bd >= 0) {
    el('path', { d: `M${pos[ar].x},${pos[ar].y - 34} Q${(pos[ar].x + pos[bd].x) / 2},${pos[ar].y - 86} ${pos[bd].x},${pos[bd].y - 34}`, class: 'loop', style: 'stroke:#b77bff' }, svg);
    const t = el('text', { x: (pos[ar].x + pos[bd].x) / 2 - 40, y: pos[ar].y - 66, class: 'loop-lbl', style: 'fill:#b77bff' }, svg); t.textContent = 'OPUS GUIDES';
  }
  // nodes
  phases.forEach((ph, i) => {
    const { x, y } = pos[i];
    let model = ph.model;
    if ((ph.id === 'build' || ph.id === 'fix') && i === cur && liveModel) model = liveModel;
    const state = i < cur ? 'done' : i === cur ? 'active' : '';
    const grp = el('g', { class: `node ${state}`, style: `--nc:${MC[model] || '#00e5ff'}` }, svg);
    el('polygon', { points: hex(x, y, 38), class: 'node-ring' }, grp);
    el('polygon', { points: hex(x, y, 44), class: 'node-ring node-ring2' }, grp);
    el('polygon', { points: hex(x, y, 30), class: 'node-hex' }, grp);
    const ic = el('text', { x, y, class: 'node-ico' }, grp); ic.textContent = ICON[ph.id] || '•';
    const top = i % 2 === 0;
    const lb = el('text', { x, y: top ? y + 52 : y + 52, class: 'node-lbl' }, grp); lb.textContent = ph.id;
    const md = el('text', { x, y: top ? y - 44 : y + 66, class: 'node-mdl' }, grp); md.textContent = MODEL_LBL[model] || model;
    const title = el('title', {}, grp); title.textContent = `${ph.id} — ${MODEL_LBL[ph.model] || ph.model}`;
  });
  $('#flowHint').textContent = p ? `${p.phase.toUpperCase()} · ${p.progress}%${p.awaitingOwner ? ' · ⚠ NEEDS YOU' : ''}` : 'awaiting next session';
  $('#flowHint').title = p?.blocked?.reason || '';
}

// ---------- window ring
function arc(cx, cy, r, a0, a1) {
  a1 = Math.min(a1, a0 + 0.99999);
  const p = (a) => [cx + r * Math.sin(a * 2 * Math.PI), cy - r * Math.cos(a * 2 * Math.PI)];
  const [x0, y0] = p(a0), [x1, y1] = p(a1);
  return `M${x0},${y0} A${r},${r} 0 ${a1 - a0 > .5 ? 1 : 0} 1 ${x1},${y1}`;
}
function renderWindow() {
  const svg = $('#ring'); svg.innerHTML = '';
  const w = S.window || {}, now = Date.now(), H = 3600e3;
  const has = w.start && w.end && w.end > now;
  el('circle', { cx: 120, cy: 120, r: 100, fill: 'none', stroke: 'rgba(255,255,255,.06)', 'stroke-width': 10 }, svg);
  el('circle', { cx: 120, cy: 120, r: 84, fill: 'none', stroke: 'rgba(0,229,255,.12)', 'stroke-width': 1, 'stroke-dasharray': '2 6' }, svg);
  for (let i = 0; i < 5; i++) { const a = i / 5 * 2 * Math.PI; el('line', { x1: 120 + 108 * Math.sin(a), y1: 120 - 108 * Math.cos(a), x2: 120 + 114 * Math.sin(a), y2: 120 - 114 * Math.cos(a), stroke: '#34465c', 'stroke-width': 2 }, svg); }
  if (has) {
    const span = w.end - w.start, f = (t) => Math.max(0, Math.min(1, (t - w.start) / span));
    const zones = S.config.scheduleMode === 'custom' ? S.config.slots.map(([a, b]) => [a * 60e3 / span, b * 60e3 / span]) : [[1 - (S.config.lastHourMinutes * 60e3) / span, 1]];
    for (const [z0, z1] of zones) el('path', { d: arc(120, 120, 113, z0 + .003, z1 - .003), fill: 'none', stroke: '#ff2bd6', 'stroke-width': 4, 'stroke-linecap': 'round', style: 'filter:drop-shadow(0 0 5px #ff2bd6)' }, svg);
    el('path', { d: arc(120, 120, 100, 0, f(now)), fill: 'none', stroke: '#00e5ff', 'stroke-width': 10, 'stroke-linecap': 'round', style: 'filter:drop-shadow(0 0 6px #00e5ff)' }, svg);
    for (const r of (S.runs || [])) {
      if (r.start > w.end || (r.end || now) < w.start) continue;
      el('path', { d: arc(120, 120, 88, f(r.start), Math.max(f(r.start) + .004, f(r.end || r.deadline))), fill: 'none', stroke: '#b6ff3b', 'stroke-width': 6, 'stroke-linecap': 'round', opacity: r.end ? .5 : 1 }, svg);
    }
    const a = f(now) * 2 * Math.PI;
    el('circle', { cx: 120 + 100 * Math.sin(a), cy: 120 - 100 * Math.cos(a), r: 6, fill: '#fff', style: 'filter:drop-shadow(0 0 8px #00e5ff)' }, svg);
    $('#winHint').textContent = `${tm(w.start)} → ${tm(w.end)}`;
  } else $('#winHint').textContent = 'no active window';

  if (S.run) {
    $('#rcLabel').textContent = 'WORKING · LEFT';
    $('#rcTime').textContent = fmtDur(S.run.deadline - now);
    $('#rcSub').textContent = S.project ? S.project.name : 'starting…';
  } else if (S.paused) {
    $('#rcLabel').textContent = 'PAUSED'; $('#rcTime').textContent = '— —'; $('#rcSub').textContent = 'resume to continue';
  } else {
    const at = S.decision?.nextAt;
    $('#rcLabel').textContent = 'NEXT SESSION IN';
    $('#rcTime').textContent = at ? fmtDur(at - now) : '--:--';
    $('#rcSub').textContent = has ? `window resets ${tm(w.end)}` : 'opens a window when idle';
  }
  const L = S.limits;
  const pct = (v) => v == null ? '—' : Math.round(v * 100) + '%';
  $('#m5').style.width = L?.fiveHour != null ? L.fiveHour * 100 + '%' : '0'; $('#m5t').textContent = pct(L?.fiveHour);
  $('#m7').style.width = L?.sevenDay != null ? L.sevenDay * 100 + '%' : '0'; $('#m7t').textContent = pct(L?.sevenDay);
}

// ---------- project
function renderProject() {
  const p = S.project;
  $('#projEmpty').hidden = !!p; $('#proj').hidden = !p;
  const rl = $('#repoLink');
  if (!p) { rl.hidden = true; return; }
  $('#pName').textContent = p.name; $('#pTag').textContent = p.idea?.tagline || 'Scouting the internet for what is trending…';
  $('#pBar').style.width = p.progress + '%'; $('#pPct').textContent = `${p.progress}% · ${p.phase.toUpperCase()}`;
  rl.hidden = !p.repoUrl; if (p.repoUrl) { rl.href = p.repoUrl; rl.onclick = (e) => { e.preventDefault(); post('/api/open-url', { url: p.repoUrl }); }; }
  const meta = [];
  if (p.idea?.stack) meta.push(`<span class="chip"><i></i>${esc(p.idea.stack).slice(0, 40)}</span>`);
  if (p.lastReview) meta.push(`<span class="chip m-opus"><i></i>review ${p.lastReview.score}/10</span>`);
  if (p.cost) meta.push(`<span class="chip m-git"><i></i>≈$${p.cost.toFixed(2)} api-eq</span>`);
  $('#pMeta').innerHTML = meta.join('');
  const next = p.tasks.find(t => t.status === 'pending');
  $('#tasks').innerHTML = p.tasks.map(t => {
    const m = t.model || (t.difficulty <= 2 ? 'haiku' : 'sonnet');
    const st = t.status === 'done' ? '✓' : t.status === 'skipped' ? '✗' : t === next ? '▸' : '○';
    return `<li class="${t.status} ${t === next ? 'next' : ''}"><span class="st">${st}</span><span class="tt" title="${esc(t.title)}">${esc(t.id)} · ${esc(t.title)}</span><span class="chip m-${m}">d${t.difficulty} ${m}</span></li>`;
  }).join('') || (p.notes || []).map(n => `<li><span class="st">›</span><span class="tt">${esc(n)}</span><span></span></li>`).join('');
}

// ---------- progress chart
function renderChart() {
  const cv = $('#chart'), dpr = devicePixelRatio || 1;
  const W = cv.clientWidth, H = cv.clientHeight;
  if (!W) return;
  cv.width = W * dpr; cv.height = H * dpr;
  const c = cv.getContext('2d'); c.scale(dpr, dpr); c.clearRect(0, 0, W, H);
  const pad = { l: 34, r: 10, t: 10, b: 22 };
  const slug = S.project?.slug || S.project?.id || S.series.at(-1)?.slug;
  const pts = S.series.filter(s => s.slug === slug);
  c.font = '10px JetBrains Mono'; c.fillStyle = '#34465c'; c.strokeStyle = 'rgba(0,229,255,.08)';
  for (let v = 0; v <= 100; v += 25) {
    const y = pad.t + (H - pad.t - pad.b) * (1 - v / 100);
    c.beginPath(); c.moveTo(pad.l, y); c.lineTo(W - pad.r, y); c.stroke(); c.fillText(v + '%', 2, y + 3);
  }
  $('#progHint').textContent = pts.length ? `${S.project?.name || slug} · ${pts.length} checkpoints` : 'no data yet';
  if (pts.length < 1) return;
  const t0 = pts[0].t, t1 = Math.max(pts.at(-1).t, t0 + 60e3);
  const X = (t) => pad.l + (W - pad.l - pad.r) * (t - t0) / (t1 - t0), Y = (v) => pad.t + (H - pad.t - pad.b) * (1 - v / 100);
  const grad = c.createLinearGradient(0, pad.t, 0, H - pad.b);
  grad.addColorStop(0, 'rgba(0,229,255,.35)'); grad.addColorStop(1, 'rgba(255,43,214,0)');
  c.beginPath(); c.moveTo(X(pts[0].t), Y(0));
  pts.forEach(p => c.lineTo(X(p.t), Y(p.pct))); c.lineTo(X(pts.at(-1).t), Y(0)); c.closePath(); c.fillStyle = grad; c.fill();
  c.beginPath(); pts.forEach((p, i) => i ? c.lineTo(X(p.t), Y(p.pct)) : c.moveTo(X(p.t), Y(p.pct)));
  c.strokeStyle = '#00e5ff'; c.lineWidth = 2; c.shadowColor = '#00e5ff'; c.shadowBlur = 10; c.stroke(); c.shadowBlur = 0;
  let prevDone = 0;
  pts.forEach(p => { if (p.done > prevDone) { c.fillStyle = '#b6ff3b'; c.beginPath(); c.arc(X(p.t), Y(p.pct), 3.5, 0, 7); c.fill(); } prevDone = p.done; });
  c.fillStyle = '#6b87a3'; c.fillText(tm(t0), pad.l, H - 6); const lbl = tm(t1); c.fillText(lbl, W - pad.r - c.measureText(lbl).width, H - 6);
}

// ---------- model donut
function renderModels() {
  const u = S.usage || {}, tiers = ['opus', 'sonnet', 'haiku'];
  const vals = tiers.map(t => (u[t]?.cost || 0)), total = vals.reduce((a, b) => a + b, 0);
  const calls = tiers.reduce((a, t) => a + (u[t]?.calls || 0), 0);
  const svg = $('#donut'); svg.innerHTML = '';
  el('circle', { cx: 80, cy: 80, r: 62, fill: 'none', stroke: 'rgba(255,255,255,.06)', 'stroke-width': 14 }, svg);
  let a = 0;
  tiers.forEach((t, i) => {
    if (!total || !vals[i]) return;
    const f = vals[i] / total;
    el('path', { d: arc(80, 80, 62, a + .004, a + f - .004), fill: 'none', stroke: MC[t], 'stroke-width': 14, style: `filter:drop-shadow(0 0 6px ${MC[t]})` }, svg);
    a += f;
  });
  $('#dTotal').textContent = calls;
  $('#mrows').innerHTML = tiers.map((t, i) => `<div class="mrow m-${t}"><i></i><span>${t.toUpperCase()} · ${u[t]?.calls || 0} calls</span><b>${total ? Math.round(vals[i] / total * 100) : 0}% · ${k((u[t]?.output || 0))} out</b></div>`).join('')
    + `<div class="mval">≈ $${total.toFixed(2)} API-equivalent · covered by your plan</div>`;
}

// ---------- intel tabs
function renderIntel() {
  const tr = S.trends;
  $('#trends').innerHTML = tr?.trends ? [...tr.trends].sort((a, b) => b.heat - a.heat).map(t =>
    `<div class="card"><h4>${esc(t.title)}<span class="chip m-git">${t.heat}/10</span></h4><p>${esc(t.summary)}</p><div class="heat" style="width:${t.heat * 10}%"></div></div>`).join('')
    + `<div class="hint">scanned ${new Date(tr.at).toLocaleString()}</div>` : '<div class="empty">The first session scans GitHub, HN, Product Hunt & Reddit for trends.</div>';
  const sc = S.scout;
  $('#viral').innerHTML = sc && (sc.platforms.length || sc.viral.length || sc.sourceCount)
    ? (sc.platforms.length ? '<div class="hint">Platforms making projects go viral now</div>' + sc.platforms.map(p => `<div class="card"><h4>${esc(p.platform)}<span class="chip m-git">${p.score}/10</span></h4><p>${esc(p.best_format || '')}${p.tip ? ' · ' + esc(p.tip) : ''}</p><div class="heat" style="width:${p.score * 10}%"></div></div>`).join('') : '')
      + (sc.viral.length ? '<div class="hint">Going viral recently</div>' + sc.viral.map(v => `<div class="card"><h4>${esc(v.title)}<span class="chip m-git">${esc(v.platform)}</span></h4><p>${esc(v.why || '')}${v.metric ? ' · ' + esc(v.metric) : ''}</p>${v.url ? `<p><a class="link" href="#" data-url="${esc(v.url)}">${esc(v.url)}</a></p>` : ''}</div>`).join('') : '')
      + `<div class="hint">${sc.sourceCount} trend sources tracked${sc.updatedAt ? ' · researched ' + new Date(sc.updatedAt).toLocaleString() : ''}</div>`
    : '<div class="empty">The daily 15-minute virality research fills this in.</div>';
  $('#shipped').innerHTML = (S.registry || []).map(r => `<div class="card"><h4>${esc(r.name)}<span class="chip ${r.status === 'shipped' ? 'm-haiku' : r.status === 'abandoned' ? 'm-git' : 'm-sonnet'}"><i></i>${r.status} ${r.progress ?? ''}%</span></h4><p>${esc(r.tagline || '')}</p>${r.repoUrl ? `<p><a class="link" href="#" data-url="${esc(r.repoUrl)}">${esc(r.repoUrl)}</a></p>` : `<p class="hint">${esc(r.dir || '')}</p>`}${r.run ? `<p class="hint">run: ${esc(r.run)}</p>` : ''}</div>`).join('') || '<div class="empty">Nothing shipped yet.</div>';
  $('#inbox').innerHTML = (S.inbox || []).map(i => `<div class="card"><p>💡 ${esc(i)}</p></div>`).join('') || '<div class="empty">Seed ideas here — Opus prefers them when inventing the next project.</div>';
  $('#alerts').innerHTML = (S.notifications || []).map(n => `<div class="card"><h4>${esc(n.title)}<span class="hint">${tm(n.t)}</span></h4><p>${esc(n.body).replace(/\n/g, '<br>')}</p></div>`).join('') || '<div class="empty">No alerts yet.</div>';
}

function renderFoot() {
  const g = S.github;
  $('#ghStatus').innerHTML = !g ? 'GitHub: checking…' : g.ready ? `<span class="ok">● GitHub: ${esc(g.login)}${g.matches ? '' : ' (≠ ' + esc(S.config.owner) + ')'}</span>` : `<span class="bad">● GitHub: ${esc(g.reason)}</span>`;
  $('#permMode').textContent = `approvals: ${S.config.approvalMode === 'remote' ? 'ask me (phone)' : 'auto classifier'}`;
  $('#btnRemote').textContent = S.remote?.url ? (S.remote.paired ? '📱 REMOTE ●' : '📱 REMOTE') : '📱 …';
  $('#browserMode').textContent = `browser assets: ${S.config.useBrowser ? 'on' : 'off'}`;
  const applied = (S.self?.jobs || []).find(j => j.status === 'applied');
  $('#buildVer').textContent = applied ? `build: ${applied.title} · ${dm(applied.appliedAt || applied.t)}` : 'build: original';
}

// ---------- console
function addLog(e) {
  if (e.level === 'text' && e.text.length < 3) return;
  const box = $('#console'), stick = box.scrollTop + box.clientHeight >= box.scrollHeight - 30;
  const d = document.createElement('div');
  const who = e.model || ({ notify: 'daagent', warn: 'warn', error: 'error', info: 'sys', result: 'result' }[e.level] || e.level);
  d.className = `ln ${e.level} ${e.model ? 'm-' + e.model : ''}`;
  d.innerHTML = `<span class="t">${new Date(e.t).toLocaleTimeString([], { hour12: false })}</span><span class="w">${esc(who).toUpperCase().slice(0, 7)}</span><span class="x">${e.level === 'tool' ? '⟶ ' : ''}${esc(e.text)}</span>`;
  box.appendChild(d);
  while (box.children.length > 400) box.firstChild.remove();
  if (stick) box.scrollTop = box.scrollHeight;
}

// ---------- phone remote pairing
// Opening shows the dialog once. While it stays open and the link isn't ready, it refreshes itself in place;
// it never re-opens after you close it.
let rmTimer = null;
function openRemote() { $('#remoteModal').hidden = false; refreshRemote(); }
async function refreshRemote() {
  clearTimeout(rmTimer); rmTimer = null;
  if ($('#remoteModal').hidden) return;
  const r = await fetch('/api/remote/info').then(x => x.json()).catch(() => null);
  if ($('#remoteModal').hidden) return;
  if (!r) { rmTimer = setTimeout(refreshRemote, 3000); return; }
  $('#rmQr').innerHTML = r.qr || `<div style="padding:20px">${r.status === 'connecting' || r.status === 'reconnecting' ? 'Opening the phone link…' : 'Tunnel ' + esc(r.status)}</div>`;
  $('#rmTopic').textContent = r.ntfyTopic; $('#rmUrl').textContent = r.url ? r.url + (r.permanent ? '  ✓ permanent' : '  (temporary)') : '—'; $('#rmLauncher').textContent = r.permanent ? 'not needed (permanent link)' : r.launcher;
  $('#rmStep2').innerHTML = r.permanent ? '<b>2.</b> Add it to your home screen. This link never changes, so it keeps working after restarts, sleep and reboots.'
    : '<b>2.</b> Add it to your home screen. The launcher link always finds DaAgent, even after the tunnel link changes.';
  const perm = $('#rmPerm');
  perm.hidden = !!r.permanent && !r.setupUrl;
  perm.innerHTML = r.setupUrl ? `<b>One step left for your permanent link:</b> <a href="${esc(r.setupUrl)}" target="_blank" rel="noopener">allow Tailscale Funnel</a> (click Enable). The phone link then never changes.`
    : r.permanent ? '' : `<b>Want one permanent link?</b> ${esc(r.hint || 'Install Tailscale and sign in.')} <a href="https://tailscale.com/download/windows" target="_blank" rel="noopener">Get Tailscale</a>. DaAgent switches over by itself.`;
  $('#rmStatus').textContent = `${r.status}${r.paired ? ' · phone paired ✓' : ' · not paired yet'}`;
  if (!r.qr || r.setupUrl || r.status !== 'online') rmTimer = setTimeout(refreshRemote, 3000);
}
$('#btnRemote').onclick = openRemote;
const slotEd = SlotEditor($('#slotEditor'), { post });
const promo = PromotePanel($('#promote'), { post });
const cmdBox = CommandBox($('#cmd'), { post, compact: false });
const evo = EvolvePanel($('#evolve'), { post });
$('#btnEv').onclick = () => { $('#evView').hidden = !$('#evView').hidden; };
$('#evClose').onclick = () => { $('#evView').hidden = true; };
$('#evView').onclick = (e) => { if (e.target.id === 'evView') $('#evView').hidden = true; };
const openMk = () => { $('#mkView').hidden = false; try { localStorage.setItem('da_mk', '1'); } catch { } };
const closeMk = () => { $('#mkView').hidden = true; try { localStorage.removeItem('da_mk'); } catch { } };
$('#btnMk').onclick = () => ($('#mkView').hidden ? openMk() : closeMk());
$('#mkClose').onclick = closeMk;
$('#mkView').onclick = (e) => { if (e.target.id === 'mkView') closeMk(); };
try { if (localStorage.getItem('da_mk')) openMk(); } catch { }
$('#btnSched').onclick = () => { $('#schedModal').hidden = false; };
$('#schedClose').onclick = () => { $('#schedModal').hidden = true; };
$('#schedModal').onclick = (e) => { if (e.target.id === 'schedModal') $('#schedModal').hidden = true; };
const closeRemote = () => { $('#remoteModal').hidden = true; clearTimeout(rmTimer); rmTimer = null; };
$('#rmClose').onclick = closeRemote;
$('#remoteModal').onclick = (e) => { if (e.target.id === 'remoteModal') closeRemote(); };   // click outside
addEventListener('keydown', (e) => { if (e.key === 'Escape' && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName)) { closeRemote(); $('#schedModal').hidden = true; closeMk(); $('#evView').hidden = true; } });
$('#rmRotate').onclick = async () => { if (confirm('Create a new pairing key? Paired phones will need to scan again.')) { await post('/api/remote/rotate'); refreshRemote(); } };

// approvals also pop up on the PC
function renderPerms() {
  const ps = S.permissions || [];
  const box = $('#permToast'); box.hidden = !ps.length;
  box.innerHTML = ps.map(p => `<div class="perm-card" data-id="${p.id}"><h4>🔐 ${esc(p.tool)} <span class="hint">${esc(p.model || '')}</span></h4><pre>${esc(p.summary)}</pre>
    <div class="pa"><button class="btn primary" data-act="allow">ALLOW</button><button class="btn" data-act="always">ALWAYS</button><button class="btn" data-act="deny" style="color:var(--red)">DENY</button></div></div>`).join('');
}
$('#permToast').onclick = (e) => { const b = e.target.closest('[data-act]'); if (!b) return; post('/api/permission', { id: b.closest('.perm-card').dataset.id, decision: b.dataset.act === 'deny' ? 'deny' : 'allow', always: b.dataset.act === 'always' }); };

// ---------- controls
$('#btnRun').onclick = async () => { const r = await post('/api/run-now'); if (r && !r.ok && r.reason) $('#decision').textContent = '⚠ ' + r.reason; };
$('#btnPause').onclick = () => post(S?.paused ? '/api/resume' : '/api/pause');
$('#btnWidget').onclick = () => post('/api/toggle-widget');
$('#ideaForm').onsubmit = (e) => { e.preventDefault(); const v = $('#ideaIn').value.trim(); if (v) post('/api/idea', { text: v }); $('#ideaIn').value = ''; };
document.querySelectorAll('.tab').forEach(t => t.onclick = () => {
  document.querySelectorAll('.tab,.tabp').forEach(x => x.classList.remove('on'));
  t.classList.add('on'); $('#tab-' + t.dataset.tab).classList.add('on');
});
document.addEventListener('click', (e) => { const a = e.target.closest('[data-url]'); if (a) { e.preventDefault(); post('/api/open-url', { url: a.dataset.url }); } });
setInterval(() => { $('#clock').textContent = new Date().toLocaleTimeString([], { hour12: false }); if (S) renderWindow(); }, 1000);
addEventListener('resize', () => S && renderChart());
connect();
