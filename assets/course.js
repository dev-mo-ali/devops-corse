// Shared behaviour for the course pages (AWS, Git, GitHub): light/dark theme, sidebar,
// slide navigation, keyboard shortcuts.
(() => {
  const root = document.documentElement;
  const body = document.body;
  const lg = matchMedia('(min-width: 64rem)');

  // ---------- theme (same localStorage key as the Linux pages and the course index) ----------
  const themeBtns = document.querySelectorAll('.theme-toggle');
  const paintTheme = () => {
    const dark = root.dataset.theme === 'dark';
    themeBtns.forEach(b => { b.textContent = dark ? '☀ Light' : '☾ Dark'; b.setAttribute('aria-pressed', String(dark)); });
  };
  const toggleTheme = () => {
    const t = root.dataset.theme === 'dark' ? 'light' : 'dark';
    root.dataset.theme = t;
    try { localStorage.setItem('theme', t); } catch (e) {}
    paintTheme();
  };
  themeBtns.forEach(b => b.addEventListener('click', toggleTheme));
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', e => {
    try { if (localStorage.getItem('theme')) return; } catch (err) {}
    root.dataset.theme = e.matches ? 'dark' : 'light';
    paintTheme();
  });
  paintTheme();

  // ---------- sidebar ----------
  const sidebar = document.getElementById('sidebar');
  const scrim = document.getElementById('scrim');
  const openSidebar = () => { sidebar.classList.add('open'); scrim.classList.add('show'); };
  const closeSidebar = () => { sidebar.classList.remove('open'); scrim.classList.remove('show'); };
  const toggleSidebar = () => {
    if (lg.matches) body.classList.toggle('sidebar-collapsed');
    else sidebar.classList.contains('open') ? closeSidebar() : openSidebar();
  };
  document.querySelectorAll('[data-sidebar-toggle]').forEach(b => b.addEventListener('click', toggleSidebar));
  document.querySelectorAll('[data-sidebar-close]').forEach(b => b.addEventListener('click', closeSidebar));
  if (scrim) scrim.addEventListener('click', closeSidebar);
  lg.addEventListener('change', closeSidebar);

  // ---------- slide deck (topic pages only) ----------
  const slides = Array.from(document.querySelectorAll('#deck .slide'));
  const toc = document.getElementById('slide-toc');
  let go = null;
  if (slides.length && toc) {
    const counter = document.getElementById('counter');
    const progress = document.getElementById('progress');
    const hud = document.getElementById('hud');
    const prev = document.getElementById('prev');
    const next = document.getElementById('next');
    const links = [];
    let i = 0;

    slides.forEach((s, n) => {
      if (s.dataset.part) { const h = document.createElement('p'); h.className = 'toc-part'; h.textContent = s.dataset.part; toc.appendChild(h); }
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'toc-link' + (s.dataset.sub ? ' sub' : '');
      const title = s.dataset.title || (s.querySelector('h1,h2')?.textContent || 'Slide ' + (n + 1)).trim();
      b.innerHTML = `<span class="n">${String(n + 1).padStart(2, '0')}</span><span class="t"></span>`;
      b.querySelector('.t').textContent = title;
      b.addEventListener('click', () => { go(n); if (!lg.matches) closeSidebar(); });
      toc.appendChild(b); links.push(b);
    });

    // '#7' is the 7th slide; '#slide-6' is the Git decks' old zero-based form of the same slide.
    const hashIndex = () => { const legacy = location.hash.match(/^#slide-(\d+)$/); return legacy ? Number(legacy[1]) : (parseInt(location.hash.slice(1), 10) || 1) - 1; };
    go = (n) => {
      i = Math.max(0, Math.min(slides.length - 1, n));
      slides.forEach((s, k) => { s.classList.toggle('active', k === i); s.setAttribute('aria-hidden', String(k !== i)); });
      links.forEach((l, k) => { l.classList.toggle('active', k === i); l.classList.toggle('done', k < i); });
      links[i].scrollIntoView({ block: 'nearest' });
      counter.textContent = `${i + 1} / ${slides.length}`;
      progress.style.width = `${((i + 1) / slides.length) * 100}%`;
      prev.disabled = i === 0;
      next.disabled = i === slides.length - 1;
      hud.classList.toggle('at-end', i === slides.length - 1);
      history.replaceState(null, '', `#${i + 1}`);
      window.scrollTo({ top: 0 });
    };
    prev.addEventListener('click', () => go(i - 1));
    next.addEventListener('click', () => go(i + 1));
    document.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => go(Number(b.dataset.go) - 1)));  // data-go is 1-based
    window.addEventListener('hashchange', () => go(hashIndex()));
    go(hashIndex());

    // touch swipe
    let x0 = null;
    document.addEventListener('touchstart', e => { x0 = e.touches[0].clientX; }, { passive: true });
    document.addEventListener('touchend', e => {
      if (x0 === null) return;
      const dx = e.changedTouches[0].clientX - x0; x0 = null;
      if (Math.abs(dx) > 60) go(dx < 0 ? i + 1 : i - 1);
    });

    document.addEventListener('keydown', (e) => {
      if (e.target.closest('input,textarea,button,a')) return;
      switch (e.key) {
        case 'ArrowRight': case 'PageDown': case ' ': e.preventDefault(); go(i + 1); break;
        case 'ArrowLeft': case 'PageUp': e.preventDefault(); go(i - 1); break;
        case 'Home': e.preventDefault(); go(0); break;
        case 'End': e.preventDefault(); go(slides.length - 1); break;
      }
    });
  }

  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input,textarea,button,a')) return;
    if (e.key === 'o' || e.key === 'O') toggleSidebar();
    if (e.key === 't' || e.key === 'T') toggleTheme();
    if (e.key === 'Escape') closeSidebar();
  });
})();
