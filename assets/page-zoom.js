// Page zoom (− 100% +), shared by every page of the site.
// The controls go at the bottom of the page's sidebar. A page without a sidebar, or whose sidebar is hidden
// (on a small screen, for example), gets a small floating pill in the bottom-right corner instead.
// Keys: + (or =) zooms in, - zooms out, 0 resets. The level is remembered across pages and visits.
(() => {
  if (window.__pageZoom) return; window.__pageZoom = true;
  const STEPS = [0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.6];
  const KEY = 'page-zoom';
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const css = document.createElement('style');
  css.textContent = `
    body { zoom: var(--page-zoom, 1); }
    @media print { body { zoom: 1; } .pz-ctl { display: none !important; } }
    .pz-ctl { display: flex; align-items: center; gap: .25rem; font: 600 .75rem/1.2 ui-sans-serif, system-ui, sans-serif; }
    .pz-ctl button { all: unset; box-sizing: border-box; display: inline-grid; place-items: center; height: 1.75rem; min-width: 1.75rem;
      border-radius: 999px; cursor: pointer; opacity: .85; transition: opacity .15s, background-color .15s, transform .15s; }
    .pz-ctl button:hover { opacity: 1; background: color-mix(in srgb, currentColor 10%, transparent); }
    .pz-ctl button:active { transform: scale(.92); }
    .pz-ctl button:focus-visible { outline: 2px solid currentColor; outline-offset: 1px; }
    .pz-ctl button:disabled { opacity: .35; cursor: default; background: none; transform: none; }
    .pz-ctl .pz-step { font-size: 1rem; font-weight: 700; }
    .pz-ctl .pz-level { min-width: 3.25rem; padding: 0 .35rem; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .7rem; }
    .pz-ctl .pz-label { flex: 1 1 auto; opacity: .7; font-size: .7rem; letter-spacing: .12em; text-transform: uppercase; }
    .pz-group { display: inline-flex; align-items: center; padding: .125rem; border-radius: 999px; border: 1px solid color-mix(in srgb, currentColor 22%, transparent); }
    .pz-side { margin-top: auto; padding: .625rem 1rem; border-top: 1px solid color-mix(in srgb, currentColor 14%, transparent); flex: none; }
    .pz-float { position: fixed; right: 1rem; bottom: 1rem; z-index: 60; padding: .125rem; border-radius: 999px;
      background: color-mix(in srgb, Canvas 88%, transparent); color: CanvasText; backdrop-filter: blur(8px);
      box-shadow: 0 6px 24px rgb(0 0 0 / .25); border: 1px solid color-mix(in srgb, CanvasText 18%, transparent); }
    .pz-float .pz-group { border: 0; }
    .pz-float[hidden] { display: none; }
    .pz-in { animation: pz-in .3s ease-out both; }
    .pz-pulse { animation: pz-pulse .35s ease-out; }
    @keyframes pz-in { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
    @keyframes pz-pulse { 50% { transform: scale(1.12); } }
    @media (prefers-reduced-motion: reduce) { .pz-in, .pz-pulse { animation: none; } }
  `;
  document.head.appendChild(css);

  const root = document.documentElement;
  let i = STEPS.indexOf(1);
  try { const s = STEPS.indexOf(Number(localStorage.getItem(KEY))); if (s >= 0) i = s; } catch (e) {}

  const make = cls => {
    const el = document.createElement('div');
    el.className = `pz-ctl pz-in ${cls}`;
    el.setAttribute('role', 'group'); el.setAttribute('aria-label', 'Page zoom');
    el.innerHTML = (cls === 'pz-side' ? '<span class="pz-label">Zoom</span>' : '') +
      '<span class="pz-group">' +
      '<button type="button" class="pz-step" data-pz="-1" title="Zoom out (-)" aria-label="Zoom out">−</button>' +
      '<button type="button" class="pz-level" data-pz="0" title="Reset zoom (0)" aria-label="Reset zoom">100%</button>' +
      '<button type="button" class="pz-step" data-pz="1" title="Zoom in (+)" aria-label="Zoom in">+</button></span>';
    el.addEventListener('click', e => { const b = e.target.closest('[data-pz]'); if (b) set(Number(b.dataset.pz)); });
    return el;
  };

  // The sidebar: #sidebar (or the <aside> around it), else the first <aside> that holds navigation.
  const findSidebar = () => {
    const s = document.getElementById('sidebar');
    if (s) return s.closest('aside') || s;
    return [...document.querySelectorAll('aside')].find(a => a.querySelectorAll('a[href], button').length >= 4) || null;
  };
  const side = findSidebar();
  let sideCtl = null;
  if (side) {
    sideCtl = make('pz-side');
    // Pin it to the bottom when the sidebar scrolls as a whole, so it stays in reach.
    const cs = getComputedStyle(side);
    if (/(auto|scroll)/.test(cs.overflowY) && cs.display !== 'flex') {
      let bg = 'transparent', n = side;
      while (n && n !== document && (bg === 'transparent' || bg === 'rgba(0, 0, 0, 0)')) { bg = getComputedStyle(n).backgroundColor; n = n.parentElement; }
      Object.assign(sideCtl.style, { position: 'sticky', bottom: '0', background: bg });
    }
    side.appendChild(sideCtl);
  }
  const floatCtl = make('pz-float');
  document.body.appendChild(floatCtl);
  const placeFloat = () => { floatCtl.hidden = !!sideCtl && sideCtl.checkVisibility({ visibilityProperty: true }); };

  function set(d) {
    const old = STEPS[i];
    if (d !== null) i = d === 0 ? STEPS.indexOf(1) : Math.min(STEPS.length - 1, Math.max(0, i + d));
    const z = STEPS[i];
    root.style.setProperty('--page-zoom', z);
    floatCtl.style.zoom = 1 / z; // the pill keeps its size
    try { localStorage.setItem(KEY, z); } catch (e) {}
    document.querySelectorAll('.pz-level').forEach(b => {
      b.textContent = Math.round(z * 100) + '%';
      if (d !== null && !reduce) { b.classList.remove('pz-pulse'); void b.offsetWidth; b.classList.add('pz-pulse'); }
    });
    document.querySelectorAll('[data-pz="-1"]').forEach(b => { b.disabled = i === 0; });
    document.querySelectorAll('[data-pz="1"]').forEach(b => { b.disabled = i === STEPS.length - 1; });
    if (d !== null && z !== old) scrollTo({ top: scrollY * z / old, behavior: 'instant' }); // keep your place
    placeFloat();
  }
  set(null);
  addEventListener('resize', placeFloat);

  document.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target.closest && e.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
    const d = { '+': 1, '=': 1, '-': -1, '_': -1, '0': 0 }[e.key];
    if (d === undefined) return;
    e.preventDefault(); set(d);
  });
})();
