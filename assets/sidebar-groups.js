// Collapsible sidebar groups, shared by every course page.
// Each group heading in a sidebar (".toc-part", ".nav-h", ".toc-group", "nav > .group") becomes a toggle
// that shows or hides the items listed under it, up to the next heading. Works with headings written in
// the HTML and with headings a page builds in JavaScript (watched with a MutationObserver).
(() => {
  const HEAD = '.toc-part, .nav-h, .toc-group, nav > .group';
  const ROOTS = '#sidebar, #toc, aside';
  const ACTIVE = '.active, .current-topic, [aria-current]:not([aria-current="false"])';
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const css = document.createElement('style');
  css.textContent = `
    .sg-head { position: relative; }
    .sg-btn { all: unset; box-sizing: border-box; display: flex; width: 100%; align-items: center; gap: .5rem; cursor: pointer; border-radius: .375rem; }
    .sg-btn:hover { opacity: .8; }
    .sg-btn:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
    .sg-label { flex: 1 1 auto; min-width: 0; }
    .sg-count { flex: none; font-size: .9em; opacity: .7; font-variant-numeric: tabular-nums; }
    .sg-chev { flex: none; width: .9em; height: .9em; transition: transform .25s ease; }
    .sg-head[data-open="false"] .sg-chev { transform: rotate(-90deg); }
    .sg-hide { display: none !important; }
    .sg-in { animation: sg-in .25s ease-out both; }
    @keyframes sg-in { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: none; } }
    .sg-bar { display: flex; gap: .375rem; margin: .625rem 0 .5rem; animation: sg-in .25s ease-out both; }
    .sg-bar button { all: unset; box-sizing: border-box; flex: 1 1 0; display: inline-flex; align-items: center; justify-content: center; gap: .35rem;
      padding: .3rem .5rem; border: 1px solid color-mix(in srgb, currentColor 22%, transparent); border-radius: .375rem;
      font-size: .75rem; font-weight: 600; line-height: 1.2; cursor: pointer; opacity: .85; transition: opacity .15s, background-color .15s, transform .15s; }
    .sg-bar button:hover { opacity: 1; background: color-mix(in srgb, currentColor 8%, transparent); }
    .sg-bar button:active { transform: scale(.97); }
    .sg-bar button:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
    .sg-bar button[aria-disabled="true"] { opacity: .4; cursor: default; background: none; transform: none; }
    .sg-bar svg { width: .85em; height: .85em; flex: none; }
    .sg-bar[hidden] { display: none; }
    @media (prefers-reduced-motion: reduce) { .sg-chev { transition: none; } .sg-in, .sg-bar { animation: none; } }
  `;
  document.head.appendChild(css);

  const CHEV = '<svg class="sg-chev" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6l4 4 4-4"/></svg>';
  let uid = 0;
  const lastGroup = new WeakMap(); // root -> heading of the group that last held the active item

  // The items that belong to a heading: its following siblings, up to the next heading or up to a block
  // that holds headings of its own (those groups sit beside this one, not inside it).
  const itemsOf = (head) => {
    const out = [];
    for (let el = head.nextElementSibling; el && !el.matches(HEAD) && !el.querySelector(HEAD); el = el.nextElementSibling) out.push(el);
    return out;
  };
  const headOf = (el) => {
    for (let p = el; p; p = p.parentElement) {
      for (let s = p.previousElementSibling; s; s = s.previousElementSibling) if (s.matches('.sg-head')) return s;
      if (p.matches(ROOTS)) return null;
    }
    return null;
  };

  // A search box in the sidebar (or a heading the page hides, e.g. on small screens) turns collapsing off.
  const searching = (head) => { const box = head.closest(ROOTS)?.querySelector('input[type="search"]'); return !!(box && box.value.trim()); };

  const paint = (head, animate) => {
    const open = head.dataset.open !== 'false';
    const off = searching(head) || getComputedStyle(head).display === 'none';
    head.querySelector('.sg-btn')?.setAttribute('aria-expanded', String(open));
    itemsOf(head).forEach(el => {
      const hide = !open && !off;
      if (!hide && el.classList.contains('sg-hide') && animate && !reduce) {
        el.classList.remove('sg-in'); void el.offsetWidth; el.classList.add('sg-in');
      }
      el.classList.toggle('sg-hide', hide);
    });
    const count = head.querySelector('.sg-count');
    if (count) {
      const n = itemsOf(head).reduce((t, el) => t + (el.matches('a,button') ? 1 : el.querySelectorAll('a,button').length), 0);
      count.textContent = n ? String(n) : '';
    }
  };

  // "Expand all" / "Collapse all" bar, placed above the groups of a sidebar that has two or more.
  const EXPAND = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 3l4 4 4-4M4 9l4 4 4-4"/></svg>';
  const COLLAPSE = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7l4-4 4 4M4 13l4-4 4 4"/></svg>';
  const bars = new WeakMap(); // root -> bar

  const headsIn = (root) => Array.from(root.querySelectorAll('.sg-head'));

  const syncBar = (root) => {
    const bar = bars.get(root);
    if (!bar) return;
    const heads = headsIn(root).filter(h => getComputedStyle(h).display !== 'none');
    bar.hidden = heads.length < 2 || searching(heads[0] || root);
    const anyOpen = heads.some(h => h.dataset.open !== 'false');
    const anyClosed = heads.some(h => h.dataset.open === 'false');
    bar.querySelector('[data-sg-all="open"]').setAttribute('aria-disabled', String(!anyClosed));
    bar.querySelector('[data-sg-all="close"]').setAttribute('aria-disabled', String(!anyOpen));
  };

  const setAll = (root, open) => {
    headsIn(root).forEach(h => { if ((h.dataset.open !== 'false') !== open) { h.dataset.open = String(open); paint(h, open); } });
    syncBar(root);
  };

  const ensureBar = (root, first) => {
    let bar = bars.get(root);
    if (bar && bar.isConnected) return;
    bar = document.createElement('div');
    bar.className = 'sg-bar';
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', 'Sidebar groups');
    bar.innerHTML = `<button type="button" data-sg-all="open" title="Expand all groups">${EXPAND}<span>Expand all</span></button>`
                  + `<button type="button" data-sg-all="close" title="Collapse all groups">${COLLAPSE}<span>Collapse all</span></button>`;
    bar.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-sg-all]');
      if (!btn || btn.getAttribute('aria-disabled') === 'true') return;
      e.stopPropagation();
      setAll(root, btn.dataset.sgAll === 'open');
    });
    // Put it beside the block that holds the first heading, not inside it: pages rebuild those blocks.
    let anchor = first;
    while (anchor.parentElement && anchor.parentElement !== root) anchor = anchor.parentElement;
    root.insertBefore(bar, anchor);
    bars.set(root, bar);
  };

  const setOpen = (head, open, animate) => {
    head.dataset.open = String(open);
    paint(head, animate);
    roots.forEach(r => { if (r.contains(head)) syncBar(r); });
  };

  const enhance = (head) => {
    if (head.classList.contains('sg-head')) return;
    head.classList.add('sg-head');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sg-btn';
    btn.id = 'sg-' + (++uid);
    const label = document.createElement('span');
    label.className = 'sg-label';
    while (head.firstChild) label.appendChild(head.firstChild);
    btn.append(label);
    btn.insertAdjacentHTML('beforeend', '<span class="sg-count"></span>' + CHEV);
    head.appendChild(btn);
    btn.addEventListener('click', (e) => { e.stopPropagation(); setOpen(head, head.dataset.open === 'false', true); });
  };

  // Every group starts expanded; the reader collapses the ones they do not need, one at a time or all at once.
  const init = (root) => {
    // A heading with nothing under it (its list is still being built, or holds groups) stays plain text.
    const heads = Array.from(root.querySelectorAll(HEAD)).filter(h => h.classList.contains('sg-head') || itemsOf(h).length);
    if (!heads.length) return;
    heads.forEach(enhance);
    heads.forEach(h => { if (!h.dataset.open) h.dataset.open = 'true'; });
    heads.forEach(h => paint(h, false));
    ensureBar(root, heads[0]);
    syncBar(root);
    const act = root.querySelector(ACTIVE);
    if (act) lastGroup.set(root, headOf(act));
  };

  // When the page marks a new current item (slide change, scroll spy), open its group if it moved to
  // another group. A group the reader closed stays closed while they stay inside it.
  const follow = (root, el) => {
    if (!el.matches(ACTIVE)) return;
    const head = headOf(el);
    if (!head || head === lastGroup.get(root)) return;
    lastGroup.set(root, head);
    if (head.dataset.open === 'false') setOpen(head, true, true);
  };

  const roots = new Set();
  const scan = () => {
    document.querySelectorAll(HEAD).forEach(h => {
      const root = h.closest('#sidebar, #toc') || h.closest('aside');
      if (root) roots.add(root);
    });
    // Keep only outermost roots so a heading is handled once.
    Array.from(roots).forEach(r => { if (Array.from(roots).some(o => o !== r && o.contains(r))) roots.delete(r); });
    roots.forEach(init);
  };

  let queued = false;
  const queue = () => { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; scan(); }); } };

  const start = () => {
    scan();
    new MutationObserver((muts) => {
      let rescan = false;
      for (const m of muts) {
        if (m.type === 'childList') {
          if (Array.from(m.addedNodes).some(n => n.nodeType === 1 && !n.matches('.sg-btn, .sg-label, .sg-count, .sg-bar, svg'))) rescan = true;
        } else if (m.type === 'attributes' && m.target.nodeType === 1) {
          const root = Array.from(roots).find(r => r.contains(m.target));
          if (root) follow(root, m.target);
        }
      }
      if (rescan) queue();
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'aria-current'] });

    document.addEventListener('input', (e) => {
      if (e.target.matches('input[type="search"]') && e.target.closest(ROOTS)) roots.forEach(r => { r.querySelectorAll('.sg-head').forEach(h => paint(h, false)); syncBar(r); });
    });
    let t;
    addEventListener('resize', () => { clearTimeout(t); t = setTimeout(() => roots.forEach(r => { r.querySelectorAll('.sg-head').forEach(h => paint(h, false)); syncBar(r); }), 150); });
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
