// DaAgent marketing panel — review, edit and approve posts; see campaigns and results. Shared by dashboard + phone.
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const when = (t) => t ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  const PL = { reddit: 'Reddit', x: 'X', hackernews: 'Hacker News', devto: 'dev.to', hashnode: 'Hashnode', producthunt: 'Product Hunt', github: 'GitHub', linkedin: 'LinkedIn', mastodon: 'Mastodon', bluesky: 'Bluesky', indiehackers: 'Indie Hackers', lobsters: 'Lobsters', forum: 'Forum', other: 'Web' };
  const ST = { draft: 'needs approval', approved: 'queued', posting: 'publishing…', posted: 'published', failed: 'failed', blocked: 'blocked by rules', skipped: 'skipped' };
  const safeUrl = (u) => /^https?:\/\//i.test(u || '') ? u : '';

  window.PromotePanel = function (root, { post, toast }) {
    let S = null, key = '';
    const edits = {};               // unsaved edits survive live re-renders
    root.classList.add('pm');
    root.addEventListener('input', (e) => { const c = e.target.closest('[data-id]'); if (c && e.target.dataset.f) (edits[c.dataset.id] ||= {})[e.target.dataset.f] = e.target.value; });
    root.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-a]'); if (!b) return;
      const a = b.dataset.a, card = b.closest('[data-id]'), id = card?.dataset.id;
      if (a === 'run') { const r = await post('/api/mk/run'); toast?.(r?.ok ? '📣 Marketing session starting' : 'Busy — a session is already running'); return; }
      if (a === 'research') { await post('/api/mk/research', { projectId: b.dataset.p }); toast?.('Fresh market research next session'); return; }
      if (a === 'approve') {
        const ed = edits[id] || {};
        b.disabled = true;
        const r = await post('/api/mk/approve', { id, ...ed });
        if (r?.ok) { delete edits[id]; toast?.('👍 Approved — it will be published shortly'); } else { b.disabled = false; toast?.('Could not approve'); }
      }
      if (a === 'skip') { await post('/api/mk/skip', { id }); delete edits[id]; toast?.('Skipped'); }
      if (a === 'save') { const r = await post('/api/mk/edit', { id, ...(edits[id] || {}) }); if (r?.ok) { delete edits[id]; toast?.('Saved'); } }
      if (a === 'cfg') post('/api/config', { [b.dataset.k]: +b.dataset.v });
    });
    root.addEventListener('change', (e) => { const t = e.target; if (t.dataset.tog) post('/api/config', { [t.dataset.tog]: t.checked }); });

    function card(p) {
      const ed = edits[p.id] || {}, editable = ['draft', 'failed', 'blocked'].includes(p.status);
      const title = ed.title ?? p.title, body = ed.body ?? p.body;
      const head = `<div class="pm-h"><span class="pm-pl pl-${esc(p.platform)}">${esc(PL[p.platform] || p.platform)}</span><b>${esc(p.target)}</b><span class="pm-st st-${p.status}">${p.kind === 'reply' ? 'reply · ' : ''}${ST[p.status] || p.status}</span></div>
        <div class="pm-sub">${esc(p.project)}${p.why ? ' · ' + esc(p.why) : ''}</div>`;
      const ctx = p.kind === 'reply' && p.inReplyTo ? `<div class="pm-quote"><b>${esc(p.inReplyTo.author || 'someone')}:</b> ${esc(p.inReplyTo.comment)}</div>` : '';
      const note = p.note && p.status !== 'posted' ? `<div class="pm-note">${esc(p.note)}</div>` : '';
      if (!editable) {
        const u = safeUrl(p.url);
        return `<div class="pm-card" data-id="${p.id}">${head}${ctx}${p.title ? `<div class="pm-title">${esc(p.title)}</div>` : ''}<div class="pm-body">${esc(p.body).slice(0, 600)}${p.body.length > 600 ? '…' : ''}</div>${note}
          <div class="pm-foot">${u ? `<a href="${esc(u)}" target="_blank" rel="noopener">open post ↗</a>` : ''}<span>${p.status === 'posted' ? when(p.postedAt) : p.status === 'approved' ? 'approved ' + when(p.approvedAt) : ''}</span>
          ${p.status === 'approved' ? '<button class="pm-btn ghost" data-a="skip">CANCEL</button>' : ''}</div></div>`;
      }
      const rows = Math.min(14, Math.max(4, Math.ceil(body.length / 60)));
      return `<div class="pm-card edit" data-id="${p.id}">${head}${ctx}
        ${p.kind !== 'reply' && (p.title || ['reddit', 'hackernews', 'devto', 'hashnode', 'github', 'producthunt', 'indiehackers', 'lobsters', 'forum'].includes(p.platform)) ? `<input class="pm-in" data-f="title" value="${esc(title)}" placeholder="Title" maxlength="300">` : ''}
        <textarea class="pm-in" data-f="body" rows="${rows}">${esc(body)}</textarea>
        ${p.link ? `<div class="pm-link">🔗 ${esc(p.link)}</div>` : ''}${p.image ? `<img class="pm-img" src="/mk/card/${encodeURIComponent(p.image)}" alt="social card">` : ''}${note}
        <div class="pm-acts"><button class="pm-btn primary" data-a="approve">${p.status === 'draft' ? 'APPROVE & PUBLISH' : 'RETRY'}</button><button class="pm-btn" data-a="save">SAVE</button><button class="pm-btn ghost" data-a="skip">SKIP</button></div></div>`;
    }

    function render() {
      const M = S.marketing; if (!M) { root.innerHTML = '<div class="pm-empty">Marketing engine not loaded.</div>'; return; }
      const c = M.config, posts = M.posts || [];
      const todo = posts.filter(p => ['draft', 'failed', 'blocked'].includes(p.status));
      const queued = posts.filter(p => p.status === 'approved' || p.status === 'posting');
      const done = posts.filter(p => p.status === 'posted');
      const status = M.run ? `<b class="on">● LIVE</b> ${esc(M.run.reason || M.run.kind)} — until ${new Date(M.run.deadline).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
        : `${esc(M.decision?.reason || '—')}${M.decision?.nextAt ? ' · ' + when(M.decision.nextAt) : ''}`;
      const camp = (M.campaigns || []).map(k => {
        const st = k.stats?.at(-1);
        return `<div class="pm-camp">${k.card ? `<img src="/mk/card/${encodeURIComponent(k.card)}" alt="">` : ''}<div class="pm-h"><b>${esc(k.name)}</b><span class="pm-st">${k.posted} published</span></div>
          <p>${esc(k.positioning?.one_liner || 'research pending')}</p>${k.positioning?.audience ? `<p class="dim">for: ${esc(k.positioning.audience)}</p>` : ''}
          <div class="pm-chips">${(k.channels || []).map(ch => `<span title="${esc(ch.why || '')}">${esc(ch.target)} <i>${ch.fit}</i></span>`).join('')}</div>
          <div class="pm-foot">${st ? `<span>★ ${st.stars ?? '–'} · forks ${st.forks ?? '–'} · views 14d ${st.views ?? '–'} (${st.uniques ?? '–'} unique)</span>` : '<span>stats after first session</span>'}<button class="pm-btn ghost" data-a="research" data-p="${esc(k.id)}">RE-RESEARCH</button></div></div>`;
      }).join('');
      root.innerHTML = `
        <div class="pm-top"><div><div class="pm-lbl">MARKETING</div><div class="pm-stat">${status}</div><div class="pm-stat dim">${M.postedToday} published today · daily hour at ${String(c.startHour).padStart(2, '0')}:00 for ${c.minutes} min</div></div>
          <button class="pm-btn primary" data-a="run" ${M.run || S.run ? 'disabled' : ''}>▶ RUN NOW</button></div>
        <p class="pm-hint">Nothing is published until you approve it. Approved posts go out from your logged-in browser — one per community, following each one's rules.</p>
        <div class="pm-sec">To approve <i>${todo.length}</i></div>${todo.map(card).join('') || '<div class="pm-empty">No drafts waiting. The daily session researches channels and writes new ones.</div>'}
        ${queued.length ? `<div class="pm-sec">Queued <i>${queued.length}</i></div>${queued.map(card).join('')}` : ''}
        <div class="pm-sec">Campaigns</div>${camp || '<div class="pm-empty">Starts once a project is shipped.</div>'}
        <div class="pm-sec">Published <i>${done.length}</i></div>${done.map(card).join('') || '<div class="pm-empty">Nothing published yet.</div>'}
        <div class="pm-sec">Settings</div>
        <div class="pm-set"><label><span>Marketing on</span><input type="checkbox" class="tog" data-tog="mkEnabled" ${c.enabled ? 'checked' : ''}></label>
          <label><span>Publish soon after I approve</span><input type="checkbox" class="tog" data-tog="mkPostWhenApproved" ${c.postWhenApproved ? 'checked' : ''}></label>
          <div><span>Daily start hour</span><div class="pm-step"><button data-a="cfg" data-k="mkStartHour" data-v="${(c.startHour + 23) % 24}">−</button><b>${String(c.startHour).padStart(2, '0')}:00</b><button data-a="cfg" data-k="mkStartHour" data-v="${(c.startHour + 1) % 24}">+</button></div></div>
          <div><span>Minutes per day</span><div class="pm-step"><button data-a="cfg" data-k="mkMinutes" data-v="${c.minutes - 15}">−</button><b>${c.minutes}</b><button data-a="cfg" data-k="mkMinutes" data-v="${c.minutes + 15}">+</button></div></div>
          <div><span>Max posts per day</span><div class="pm-step"><button data-a="cfg" data-k="mkMaxPosts" data-v="${c.maxPostsPerDay - 1}">−</button><b>${c.maxPostsPerDay}</b><button data-a="cfg" data-k="mkMaxPosts" data-v="${c.maxPostsPerDay + 1}">+</button></div></div></div>`;
    }

    return {
      update(state) {
        S = state;
        const M = S.marketing;
        const k = JSON.stringify([M?.posts?.map(p => [p.id, p.status, p.url, p.note, p.body.length, p.image]), M?.campaigns?.map(c => [c.researchedAt, c.card, c.posted, c.stats?.length]), M?.config, M?.run?.id, M?.decision?.reason, M?.postedToday, !!S.run]);
        if (k === key) return;
        // never wipe what the owner is typing
        const a = document.activeElement;
        if (a && root.contains(a) && a.dataset.f) return;
        key = k; render();
      },
      count() { return (S?.marketing?.posts || []).filter(p => p.status === 'draft').length; }
    };
  };
})();
