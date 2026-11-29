// "Tell DaAgent…" command box — plain-words control of everything. Shared by dashboard + phone.
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const tm = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const EXAMPLES = [
    'Work only in the first 30 min and the last hour of each window',
    'Make the X thread shorter and punchier',
    'Change my published dev.to article title to …',
    'Add dark mode to the current project',
    'Pause marketing until tomorrow',
    'Move the daily marketing hour to 9 pm'
  ];

  window.CommandBox = function (root, { post, toast, compact }) {
    let S = null, key = '';
    root.classList.add('cb');
    root.innerHTML = `
      <form class="cb-row"><textarea class="cb-in" rows="1" maxlength="2000" placeholder="Tell DaAgent anything… e.g. “make the X post shorter”, “work in the first hour”, “add a --json flag to the project”"></textarea><button class="cb-send" title="Send (Enter)">➤</button></form>
      <div class="cb-ex">${EXAMPLES.map(x => `<button type="button" data-ex="${esc(x)}">${esc(x)}</button>`).join('')}</div>
      <div class="cb-log"></div>`;
    const inp = root.querySelector('.cb-in'), log = root.querySelector('.cb-log');
    const grow = () => { inp.style.height = 'auto'; inp.style.height = Math.min(160, inp.scrollHeight) + 'px'; };
    inp.addEventListener('input', grow);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); root.querySelector('form').requestSubmit(); } });
    root.querySelector('form').onsubmit = async (e) => {
      e.preventDefault();
      const text = inp.value.trim(); if (!text) return;
      inp.disabled = true;
      const r = await post('/api/command', { text });
      inp.disabled = false;
      if (r?.ok) { inp.value = ''; grow(); toast?.('🤖 On it…'); } else toast?.('Could not send');
      inp.focus();
    };
    root.querySelector('.cb-ex').onclick = (e) => { const b = e.target.closest('[data-ex]'); if (!b) return; inp.value = b.dataset.ex.replace(' …', ' '); grow(); inp.focus(); };

    function render() {
      const cs = (S.commands || []).slice(0, compact ? 3 : 6);
      root.querySelector('.cb-ex').hidden = cs.length > 0 && compact;
      log.innerHTML = cs.map(c => `
        <div class="cb-item">
          <div class="cb-you"><span>${tm(c.t)}${c.from === 'phone' ? ' · 📱' : ''}</span>${esc(c.text)}</div>
          <div class="cb-bot ${c.status}"><span class="cb-txt">${c.status === 'thinking' ? '<i class="cb-dots"><b></b><b></b><b></b></i> working it out (may check the web)…' : esc(c.reply || (c.status === 'error' ? 'Failed.' : 'Done.'))}</span>
            ${(c.done || []).length ? `<div class="cb-done">${c.done.map(d => `<span class="${/^⚠/.test(d) ? 'bad' : ''}">${esc(d)}</span>`).join('')}</div>` : ''}</div>
        </div>`).join('');
    }
    return {
      update(state) {
        S = state;
        const k = JSON.stringify((S.commands || []).map(c => [c.id, c.status, c.done?.length]));
        if (k !== key) { key = k; render(); }
      },
      focus() { inp.focus(); }
    };
  };
})();
