// DaAgent marketing panel — review, edit and approve posts; see campaigns and results. Shared by dashboard + phone.
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const when = (t) => t ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
  const PL = { reddit: 'Reddit', x: 'X', hackernews: 'Hacker News', devto: 'dev.to', hashnode: 'Hashnode', producthunt: 'Product Hunt', github: 'GitHub', linkedin: 'LinkedIn', mastodon: 'Mastodon', bluesky: 'Bluesky', indiehackers: 'Indie Hackers', lobsters: 'Lobsters', forum: 'Forum', other: 'Web' };
  const ST = { draft: 'needs approval', approved: 'queued', posting: 'publishing…', posted: 'published', failed: 'failed', blocked: 'blocked by rules', skipped: 'skipped', login: 'log in needed', manual: 'post it yourself', removed: 'deleted' };
  const enc = encodeURIComponent;
  // one-tap compose links (text pre-filled where the site supports it)
  function shareUrl(p) {
    if ((p.kind === 'edit' || p.kind === 'delete') && p.parentUrl) return p.parentUrl;
    const sub = (/r\/([A-Za-z0-9_]+)/.exec(p.target || '') || [])[1];
    const first = String(p.body || '').split(/\n-{3,}\n/)[0];
    switch (p.platform) {
      case 'reddit': return sub ? `https://www.reddit.com/r/${sub}/submit?type=TEXT&title=${enc(p.title || '')}&text=${enc(p.body || '')}` : 'https://www.reddit.com/submit';
      case 'x': return `https://x.com/intent/post?text=${enc(first.slice(0, 280))}`;
      case 'hackernews': return `https://news.ycombinator.com/submitlink?u=${enc(p.link || '')}&t=${enc(p.title || '')}`;
      case 'bluesky': return `https://bsky.app/intent/compose?text=${enc(first.slice(0, 300))}`;
      case 'linkedin': return `https://www.linkedin.com/sharing/share-offsite/?url=${enc(p.link || '')}`;
      case 'mastodon': return `https://mastodonshare.com/?text=${enc(first.slice(0, 480))}`;
      case 'devto': return 'https://dev.to/new';
      case 'hashnode': return 'https://hashnode.com/draft';
      case 'producthunt': return 'https://www.producthunt.com/posts/new';
      case 'indiehackers': return 'https://www.indiehackers.com/new-post';
      case 'github': return /^[\w.-]+\/[\w.-]+$/.test(p.target || '') ? `https://github.com/${p.target}` : 'https://github.com';
      default: return p.link || '';
    }
  }
  const LOGIN = { reddit: 'https://www.reddit.com/login', x: 'https://x.com/login', hackernews: 'https://news.ycombinator.com/login', devto: 'https://dev.to/enter', github: 'https://github.com/login', linkedin: 'https://www.linkedin.com/login', producthunt: 'https://www.producthunt.com/login', hashnode: 'https://hashnode.com/onboard', indiehackers: 'https://www.indiehackers.com/sign-in', bluesky: 'https://bsky.app' };
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); return true; } catch { }
    const t = document.createElement('textarea'); t.value = text; t.style.position = 'fixed'; t.style.opacity = '0'; document.body.appendChild(t); t.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch { } t.remove(); return ok;
  }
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
      const P = (S?.marketing?.posts || []).find(x => x.id === id);
      if (a === 'copy' && P) { const ed = edits[id] || {}; const txt = [ed.title ?? P.title, ed.body ?? P.body].filter(Boolean).join('\n\n'); toast?.((await copy(txt)) ? '📋 Text copied' : 'Copy failed — select the text manually'); }
      if (a === 'open' && P) { const ed = edits[id] || {}; copy([ed.title ?? P.title, ed.body ?? P.body].filter(Boolean).join('\n\n')); }
      if (a === 'posted') { const url = card.querySelector('[data-f="url"]')?.value || ''; const r = await post('/api/mk/posted', { id, url }); if (r?.ok) { delete edits[id]; toast?.('✅ Marked as published'); } }
    });
    root.addEventListener('change', (e) => { const t = e.target; if (t.dataset.tog) post('/api/config', { [t.dataset.tog]: t.checked }); });

    function card(p) {
      const ed = edits[p.id] || {}, editable = ['draft', 'failed', 'blocked', 'login', 'manual'].includes(p.status);
      const title = ed.title ?? p.title, body = ed.body ?? p.body;
      const head = `<div class="pm-h"><span class="pm-pl pl-${esc(p.platform)}">${esc(PL[p.platform] || p.platform)}</span><b>${esc(p.target)}</b><span class="pm-st st-${p.status}">${p.kind === 'reply' ? 'reply · ' : p.kind === 'edit' ? 'edit · ' : p.kind === 'delete' ? 'DELETE · ' : ''}${ST[p.status] || p.status}</span></div>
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
      const share = shareUrl({ ...p, title, body });
      const acts = p.status === 'manual'
        ? `<div class="pm-acts">${share ? `<a class="pm-btn primary" data-a="open" href="${esc(share)}" target="_blank" rel="noopener">OPEN & POST ↗</a>` : ''}<button class="pm-btn" data-a="copy">COPY TEXT</button><button class="pm-btn ghost" data-a="skip">SKIP</button></div>
           <div class="pm-acts"><input class="pm-in pm-url" data-f="url" placeholder="Post URL after publishing (optional)" value="${esc(ed.url || '')}"><button class="pm-btn primary" data-a="posted">I POSTED IT</button></div>`
        : p.status === 'login'
        ? `<div class="pm-acts">${LOGIN[p.platform] ? `<a class="pm-btn" href="${LOGIN[p.platform]}" target="_blank" rel="noopener">LOG IN ↗</a>` : ''}<button class="pm-btn primary" data-a="approve">RETRY</button><button class="pm-btn" data-a="copy">COPY</button><button class="pm-btn ghost" data-a="skip">SKIP</button></div>`
        : `<div class="pm-acts"><button class="pm-btn primary" data-a="approve">${p.status !== 'draft' ? 'RETRY' : p.kind === 'edit' ? 'APPROVE EDIT' : p.kind === 'delete' ? 'APPROVE DELETE' : 'APPROVE & PUBLISH'}</button><button class="pm-btn" data-a="save">SAVE</button><button class="pm-btn ghost" data-a="skip">SKIP</button></div>`;
      return `<div class="pm-card edit st-card-${p.status}" data-id="${p.id}">${head}${ctx}
        ${p.kind !== 'reply' && (p.title || ['reddit', 'hackernews', 'devto', 'hashnode', 'github', 'producthunt', 'indiehackers', 'lobsters', 'forum'].includes(p.platform)) ? `<input class="pm-in" data-f="title" value="${esc(title)}" placeholder="Title" maxlength="300">` : ''}
        <textarea class="pm-in" data-f="body" rows="${rows}">${esc(body)}</textarea>
        ${p.flair ? `<div class="pm-note">🏷 Flair: <b>${esc(p.flair)}</b> — select it on the site when posting</div>` : ''}
        ${p.link ? `<div class="pm-link">🔗 ${esc(p.link)}</div>` : ''}${p.image ? `<img class="pm-img" src="/mk/card/${encodeURIComponent(p.image)}" alt="social card">` : ''}${note}
        ${acts}</div>`;
    }

    function render() {
      const M = S.marketing; if (!M) { root.innerHTML = '<div class="pm-empty">Marketing engine not loaded.</div>'; return; }
      const c = M.config, posts = M.posts || [];
      const todo = posts.filter(p => ['manual', 'login', 'draft', 'failed', 'blocked'].includes(p.status));
      const queued = posts.filter(p => p.status === 'approved' || p.status === 'posting');
      const done = posts.filter(p => p.status === 'posted' || p.status === 'removed');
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
        <div class="pm-sec">Needs you <i>${todo.length}</i></div>${todo.map(card).join('') || '<div class="pm-empty">No drafts waiting. The daily session researches channels and writes new ones.</div>'}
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
      count() { return (S?.marketing?.posts || []).filter(p => ['draft', 'manual', 'login'].includes(p.status)).length; }
    };
  };
})();
