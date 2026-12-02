// DaAgent self-improvement panel: request changes to DaAgent itself, review proposals, approve / roll back updates.
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const when = (t) => t ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
  const ST = { queued: 'queued', building: 'building…', verifying: 'testing…', reviewing: 'reviewing…', ready: 'applying when idle', needs_approval: 'needs your approval',
    applying: 'applying…', applied: 'applied', failed: 'failed', rolled_back: 'rolled back', discarded: 'discarded' };
  const LIVE = ['queued', 'building', 'verifying', 'reviewing', 'applying'];

  window.EvolvePanel = function (root, { post, toast }) {
    let S = null, key = '';
    root.classList.add('ev');
    root.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-a]'); if (!b) return;
      const a = b.dataset.a, id = b.closest('[data-id]')?.dataset.id;
      const call = async (path, body, ok) => { b.disabled = true; const r = await post(path, body); b.disabled = false; toast?.(r?.ok ? ok : 'Not possible right now'); };
      if (a === 'ask') {
        const inp = root.querySelector('.ev-in'), text = inp.value.trim(); if (!text) return;
        const r = await post('/api/self/request', { text }); if (r?.ok) { inp.value = ''; toast?.('🧬 Building it in a sandbox…'); }
      }
      if (a === 'approve') call('/api/self/approve', { id }, 'Approved — applying when idle');
      if (a === 'discard') { if (confirm('Discard this update?')) call('/api/self/discard', { id }, 'Discarded'); }
      if (a === 'retry') call('/api/self/retry', { id }, 'Retrying');
      if (a === 'rollback') { if (confirm('Roll back this update? DaAgent restarts on the previous version.')) call('/api/self/rollback', { id }, 'Rolling back — restarting'); }
      if (a === 'review') call('/api/self/review', {}, '🧬 Self-review started');
      if (a === 'accept') call('/api/self/proposal', { id, accept: true }, 'Accepted — building it');
      if (a === 'dismiss') call('/api/self/proposal', { id, accept: false }, 'Dismissed');
    });
    root.addEventListener('change', (e) => { const t = e.target; if (t.dataset.tog) post('/api/config', { [t.dataset.tog]: t.checked }); });
    root.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && e.target.classList.contains('ev-in')) { e.preventDefault(); root.querySelector('[data-a="ask"]').click(); } });

    function job(j) {
      const acts = [];
      if (j.status === 'needs_approval') acts.push('<button class="pm-btn primary" data-a="approve">APPLY UPDATE</button>', '<button class="pm-btn ghost" data-a="discard">DISCARD</button>');
      if (j.status === 'failed') acts.push('<button class="pm-btn" data-a="retry">RETRY</button>', '<button class="pm-btn ghost" data-a="discard">DISCARD</button>');
      if (j.status === 'ready' || j.status === 'queued') acts.push('<button class="pm-btn ghost" data-a="discard">CANCEL</button>');
      if (j.id === S.self.lastApplied) acts.push('<button class="pm-btn ghost" data-a="rollback">ROLL BACK</button>');
      const files = (j.files || []).map(f => `<span class="${(j.protectedTouched || []).includes(f.f) ? 'prot' : ''}">${esc(f.f)} <i>+${f.add} −${f.del}</i></span>`).join('');
      return `<div class="ev-job st-${j.status}" data-id="${j.id}">
        <div class="ev-h"><b>${esc(j.title)}</b><span class="ev-st">${LIVE.includes(j.status) ? '<i class="ev-spin"></i>' : ''}${ST[j.status] || j.status}</span></div>
        <div class="ev-sub">${j.source === 'owner' ? 'your request' : 'from self-review'} · ${when(j.t)}${j.cost ? ` · ≈$${j.cost.toFixed(2)}` : ''}${j.tests ? ` · tests ${j.tests.before} → ${j.tests.after} ✓` : ''}</div>
        ${j.risk ? `<div class="ev-risk r-${j.risk}">${j.risk} risk${(j.protectedTouched || []).length ? ' · touches protected files' : ''} — ${esc(j.review || '')}</div>` : ''}
        ${(j.concerns || []).length ? `<ul class="ev-con">${j.concerns.map(c => `<li>${esc(c)}</li>`).join('')}</ul>` : ''}
        ${j.summary ? `<div class="ev-sum">${esc(j.summary)}</div>` : ''}
        ${j.note ? `<div class="pm-note">${esc(j.note)}</div>` : ''}${j.error ? `<div class="ev-err">${esc(j.error)}</div>` : ''}
        ${files ? `<div class="ev-files">${files}</div>` : ''}
        ${j.diff ? `<details class="ev-diff"><summary>show the code change</summary><pre>${esc(j.diff)}</pre></details>` : ''}
        <details class="ev-steps"><summary>${esc(j.steps?.at(-1)?.text || '')}</summary>${(j.steps || []).map(s => `<div><i>${new Date(s.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</i> ${esc(s.text)}</div>`).join('')}</details>
        ${acts.length ? `<div class="pm-acts">${acts.join('')}</div>` : ''}
      </div>`;
    }

    function render() {
      const X = S.self; if (!X) { root.innerHTML = '<div class="pm-empty">Self-improvement not loaded.</div>'; return; }
      const c = X.config;
      const props = (X.proposals || []).map(p => `<div class="ev-prop" data-id="${p.id}"><div class="ev-h"><b>${esc(p.title)}</b><span class="ev-area">${esc(p.area)}${p.risk ? ' · ' + esc(p.risk) + ' risk' : ''}</span></div>
        <p><b>Why:</b> ${esc(p.why)}</p><p><b>Change:</b> ${esc(p.change)}</p>${p.benefit ? `<p><b>Benefit:</b> ${esc(p.benefit)}</p>` : ''}
        <div class="pm-acts"><button class="pm-btn primary" data-a="accept">BUILD IT</button><button class="pm-btn ghost" data-a="dismiss">DISMISS</button></div></div>`).join('');
      const input = root.querySelector('.ev-in'), draft = input ? input.value : '';
      root.innerHTML = `
        <div class="ev-ask"><textarea class="ev-in" rows="2" maxlength="3000" placeholder="Change DaAgent itself… e.g. “make the widget bigger and show the current task”, “add a daily token-cost chart”, “use Haiku for commit messages”"></textarea>
          <button class="pm-btn primary" data-a="ask">BUILD</button></div>
        <p class="pm-hint">Built in a sandbox copy of DaAgent → full tests + boot check → Opus risk review → applied with an automatic restart. If the new version isn't healthy it rolls back by itself. Changes to security-critical files always wait for your OK.</p>
        ${props ? `<div class="pm-sec">Ideas from self-review</div>${X.assessment ? `<p class="pm-hint">${esc(X.assessment)}</p>` : ''}${props}` : ''}
        <div class="pm-sec">Updates</div>${(X.jobs || []).map(job).join('') || '<div class="pm-empty">No updates yet. Ask for a change above, or let the weekly self-review suggest some.</div>'}
        <div class="pm-sec">Settings</div>
        <div class="pm-set">
          <label><span>Self-improvement on</span><input type="checkbox" class="tog" data-tog="selfEnabled" ${c.enabled ? 'checked' : ''}></label>
          <label><span>Apply my requests automatically (when tests pass + low risk)</span><input type="checkbox" class="tog" data-tog="selfAutoApply" ${c.autoApplyOwnerRequests ? 'checked' : ''}></label>
          <label><span>Also auto-apply self-review ideas</span><input type="checkbox" class="tog" data-tog="selfAutoProposals" ${c.autoApplyProposals ? 'checked' : ''}></label>
          <div><span>Self-review every ${c.reviewEveryDays} days · last ${when(X.lastReviewAt)}</span><button class="pm-btn" data-a="review" ${X.busy ? 'disabled' : ''}>REVIEW NOW</button></div>
        </div>`;
      root.querySelector('.ev-in').value = draft;
    }
    return {
      update(state) {
        S = state;
        const k = JSON.stringify([S.self?.jobs?.map(j => [j.id, j.status, j.steps?.length, j.note]), S.self?.proposals?.map(p => p.id), S.self?.config, S.self?.busy, S.self?.lastReviewAt]);
        if (k === key) return;
        const a = document.activeElement; if (a && root.contains(a) && (a.tagName === 'TEXTAREA' || a.tagName === 'SUMMARY')) return;
        key = k; const open = [...root.querySelectorAll('details[open]')].map(d => d.closest('[data-id]')?.dataset.id + d.className);
        render();
        root.querySelectorAll('details').forEach(d => { if (open.includes(d.closest('[data-id]')?.dataset.id + d.className)) d.open = true; });
      },
      count() { return (S?.self?.jobs || []).filter(j => j.status === 'needs_approval').length + (S?.self?.proposals || []).length; }
    };
  };
})();
