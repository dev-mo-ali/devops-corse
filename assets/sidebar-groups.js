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
    @media (prefers-reduced-motion: reduce) { .sg-chev { transition: none; } .sg-in { animation: none; } }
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
  const holdsActive = (items) => items.some(el => el.matches(ACTIVE) || el.querySelector(ACTIVE));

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

  const setOpen = (head, open, animate) => { head.dataset.open = String(open); paint(head, animate); };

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

  // Decide the starting state once per heading: with many groups, open only the one holding the current
  // item (or the first one); with three or fewer, open them all.
  const init = (root) => {
    // A heading with nothing under it (its list is still being built, or holds groups) stays plain text.
    const heads = Array.from(root.querySelectorAll(HEAD)).filter(h => h.classList.contains('sg-head') || itemsOf(h).length);
    if (!heads.length) return;
    heads.forEach(enhance);
    const fresh = heads.filter(h => !h.dataset.open);
    if (fresh.length) {
      const many = heads.length > 3;
      let anyOpen = false;
      fresh.forEach(h => { const open = !many || holdsActive(itemsOf(h)); h.dataset.open = String(open); anyOpen ||= open; });
      if (many && !anyOpen && !heads.some(h => h.dataset.open === 'true')) heads[0].dataset.open = 'true';
    }
    heads.forEach(h => paint(h, false));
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
          if (Array.from(m.addedNodes).some(n => n.nodeType === 1 && !n.matches('.sg-btn, .sg-label, .sg-count, svg') )) rescan = true;
        } else if (m.type === 'attributes' && m.target.nodeType === 1) {
          const root = Array.from(roots).find(r => r.contains(m.target));
          if (root) follow(root, m.target);
        }
      }
      if (rescan) queue();
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'aria-current'] });

    document.addEventListener('input', (e) => {
      if (e.target.matches('input[type="search"]') && e.target.closest(ROOTS)) roots.forEach(r => r.querySelectorAll('.sg-head').forEach(h => paint(h, false)));
    });
    let t;
    addEventListener('resize', () => { clearTimeout(t); t = setTimeout(() => roots.forEach(r => r.querySelectorAll('.sg-head').forEach(h => paint(h, false))), 150); });
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
