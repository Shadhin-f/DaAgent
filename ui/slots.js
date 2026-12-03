// DaAgent schedule editor — choose which parts of each 5-hour Claude window the agents work in.
// Shared by the dashboard (modal) and the phone remote (Control tab). Pure DOM, no dependencies.
(function () {
  const CELL = 30;                       // minutes per cell
  const hm = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;
  const clock = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const PRESETS = [
    ['Last hour', [[240, 300]]],
    ['First 30m', [[0, 30]]],
    ['Start + end', [[0, 30], [270, 300]]],
    ['Every 2h', [[0, 30], [120, 150], [240, 270]]],
    ['Clear', []]
  ];

  function toCells(slots, n) { const on = Array(n).fill(false); for (const [a, b] of slots || []) for (let i = 0; i < n; i++) if (i * CELL >= a && (i + 1) * CELL <= b) on[i] = true; return on; }
  function toSlots(on) { const out = []; on.forEach((v, i) => { if (!v) return; const l = out.at(-1); if (l && l[1] === i * CELL) l[1] += CELL; else out.push([i * CELL, (i + 1) * CELL]); }); return out; }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  window.SlotEditor = function (root, { post, toast }) {
    let S = null, draft = null, dirty = false, paint = null, base = '';
    root.classList.add('se');
    root.innerHTML = `
      <div class="se-mode"><button data-m="auto">AUTO <small>smart timing</small></button><button data-m="custom">MY SLOTS <small>times I pick</small></button></div>
      <p class="se-desc" data-desc></p>
      <div class="se-body">
        <div class="se-cells" data-cells></div>
        <div class="se-ticks" data-ticks></div>
        <div class="se-pre" data-pre>${PRESETS.map(([l], i) => `<button data-p="${i}">${l}</button>`).join('')}</div>
        <div class="se-sum" data-sum></div>
        <div class="se-foot"><span class="se-dirty" data-dirty></span><button class="se-save" data-save>SAVE SLOTS</button></div>
      </div>`;
    const q = (s) => root.querySelector(s);
    const n = () => ((S?.config.windowHours || 5) * 60) / CELL;

    function set(i, v) { if (draft[i] === v) return; draft[i] = v; dirty = !same(toSlots(draft), S.config.slots); draw(); }
    q('[data-cells]').addEventListener('pointerdown', (e) => {
      const c = e.target.closest('[data-i]'); if (!c || !draft) return;
      const i = +c.dataset.i; paint = !draft[i]; set(i, paint);
      if (e.pointerType === 'mouse') e.preventDefault(); else paint = null;   // drag-paint with a mouse; touch = tap to toggle
    });
    q('[data-cells]').addEventListener('pointerover', (e) => { if (paint == null) return; const c = e.target.closest('[data-i]'); if (c) set(+c.dataset.i, paint); });
    addEventListener('pointerup', () => { paint = null; });
    q('[data-pre]').onclick = (e) => { const b = e.target.closest('[data-p]'); if (!b || !draft) return; draft = toCells(PRESETS[+b.dataset.p][1], n()); dirty = !same(toSlots(draft), S.config.slots); draw(); };
    q('[data-save]').onclick = async () => {
      const slots = toSlots(draft);
      if (!slots.length) { toast?.('Pick at least one slot'); return; }
      dirty = false;   // the state push for this save may arrive before the reply
      const r = await post('/api/config', { scheduleMode: 'custom', slots });
      if (r?.ok) { toast?.('Schedule saved — DaAgent follows your slots'); } else { draft = toCells(slots, n()); dirty = !same(slots, S.config.slots); draw(); toast?.('Not saved — is DaAgent reachable?'); }
    };
    q('.se-mode').onclick = async (e) => {
      const b = e.target.closest('[data-m]'); if (!b || !S || b.dataset.m === S.config.scheduleMode) return;
      const body = { scheduleMode: b.dataset.m };
      if (b.dataset.m === 'custom') { const s = toSlots(draft); if (s.length) body.slots = s; }
      if (await post('/api/config', body)) { dirty = false; toast?.(b.dataset.m === 'auto' ? 'Auto timing on' : 'Following your slots'); }
    };

    function draw() {
      if (!S) return;
      const c = S.config, N = n(), w = S.window || {}, now = Date.now();
      const open = w.start && w.end > now;
      const custom = c.scheduleMode === 'custom';
      root.querySelectorAll('[data-m]').forEach(b => b.classList.toggle('on', b.dataset.m === c.scheduleMode));
      q('[data-desc]').innerHTML = custom
        ? 'DaAgent works <b>only inside the slots you pick</b>, measured from the start of each 5-hour window, and stops at the end of each slot. If no window is open, it starts one with a tiny ping so the slots line up.'
        : `Smart timing: if you're idle it starts right away. If you opened the window, it works <b>${c.workMinutes} min in the last hour</b>. Switch to <b>MY SLOTS</b> to pick your own times.`;
      q('.se-body').toggleAttribute('data-off', !custom);
      const ranCells = new Set();
      if (open) for (const r of S.runs || []) {
        if (r.start < w.start - 10 * 60e3 || r.start >= w.end) continue;
        const a = Math.max(0, Math.floor((r.start - w.start) / 60e3 / CELL)), b = Math.min(N - 1, Math.floor(((r.end || now) - w.start - 1) / 60e3 / CELL));
        for (let i = a; i <= b; i++) ranCells.add(i);
      }
      const nowCell = open ? Math.floor((now - w.start) / 60e3 / CELL) : -1;
      q('[data-cells]').innerHTML = draft.map((on, i) => {
        const cls = [on && 'on', open && i < nowCell && 'past', i === nowCell && 'now', ranCells.has(i) && 'ran'].filter(Boolean).join(' ');
        const tip = `+${hm(i * CELL)}–${hm((i + 1) * CELL)}${open ? ` · ${clock(w.start + i * CELL * 60e3)}–${clock(w.start + (i + 1) * CELL * 60e3)}` : ''}`;
        return `<div class="se-cell ${cls}" data-i="${i}" title="${tip}">${i % 2 ? '' : '+' + (i * CELL / 60) + 'h'}</div>`;
      }).join('');
      const hrs = N * CELL / 60;
      q('[data-ticks]').innerHTML = Array.from({ length: hrs + 1 }, (_, h) => `<div>${h}h${open ? `<small>${clock(w.start + h * 3600e3)}</small>` : ''}</div>`).join('');
      q('[data-ticks]').style.gridTemplateColumns = `repeat(${hrs}, 1fr) 0`;
      const sl = toSlots(draft), mins = sl.reduce((t, [a, b]) => t + b - a, 0);
      q('[data-sum]').innerHTML = sl.length
        ? `<b>${sl.length} slot${sl.length > 1 ? 's' : ''}</b> · ${hm(mins)} h of work per window<br>` + sl.map(([a, b]) => `+${hm(a)}–${hm(b)}${open ? ` (${clock(w.start + a * 60e3)}–${clock(w.start + b * 60e3)})` : ''}`).join(' · ')
        : 'No slots picked: tap cells, or drag across them with a mouse.';
      q('[data-dirty]').textContent = dirty ? '● unsaved changes' : (custom ? '✓ saved' : '');
      q('[data-save]').disabled = !dirty && custom;
    }

    return {
      update(state) {
        S = state;
        const saved = JSON.stringify(S.config.slots);
        // reload the grid when nothing is being edited, when the slots were saved elsewhere (phone ↔ desktop, Tell DaAgent),
        // or when the edit now matches what is saved
        if (!dirty || !draft || draft.length !== n() || saved !== base || same(toSlots(draft), S.config.slots)) {
          if (dirty && saved !== base && base) toast?.('Schedule was changed on another device — showing the saved slots');
          draft = toCells(S.config.slots, n()); dirty = false;
        }
        base = saved;
        draw();
      }
    };
  };
})();
