// Whole-page check: node t-full.js [path-to-html]
// Opens every chapter at desktop and phone width, reports script errors, clipped content and index coverage.
const { withPage } = require('./cdp-lib.js');
const D = __dirname.replace(/\\/g, '/');
const file = process.argv[2] || 'c:/Users/dev/.codex/.chatgpt-projects/g-p-68e1ffe8692881919e8b60e391fdd228/k8s/cka-ckad.html';
withPage(file, { width: 1366, height: 1000, wait: 6000, timeout: 420000 }, async p => {
  const t0 = Date.now();
  console.log('style ok:', await p.eval('getComputedStyle(document.querySelector(".ch-title")).fontSize'), '| chapters:', await p.eval('document.querySelectorAll("main .ch").length'), '| lessons:', await p.eval('document.querySelectorAll("main .lesson").length'), '| sims:', await p.eval('document.querySelectorAll("main .sim").length'), '| figures:', await p.eval('document.querySelectorAll("main figure.dg").length'), '| steppers:', await p.eval('document.querySelectorAll("[data-stepper]").length'));
  console.log('index:', await p.eval('document.getElementById("idx-count").textContent'), '| missing rows:', await p.eval('[...document.querySelectorAll(".idx-row.missing")].map(r => r.textContent).slice(0, 20)'));
  const ids = await p.eval('[...document.querySelectorAll("main .ch")].map(c => c.id)');
  for (const id of ids) {
    const before = p.logs.length;
    await p.size(1366, 1000);
    await p.hash(id); await p.sleep(900);
    const info = await p.eval(`(() => { const c = document.getElementById(${JSON.stringify(id)}); return { open: c.classList.contains('is-open'), h: c.scrollHeight, lessons: c.querySelectorAll('.lesson').length, sims: c.querySelectorAll('.sim').length, figs: c.querySelectorAll('figure.dg').length, emptySims: [...c.querySelectorAll('.sim')].filter(s => s.querySelector('.sim-body') && s.querySelector('.sim-body').innerText.trim().length < 20).map(s => s.id), pre: c.querySelectorAll('pre.code').length }; })()`);
    const wide = await p.pageOverflow(), o1 = await p.overflow('#' + id);
    await p.size(390, 800); await p.sleep(500);
    const narrow = await p.pageOverflow(), o2 = await p.overflow('#' + id);
    const errs = p.logs.slice(before).filter(l => !/Tailwind CSS should not be used/.test(l));
    console.log(`${id}: lessons ${info.lessons}, sims ${info.sims}, diagrams ${info.figs}, code ${info.pre}, height ${info.h}` + (info.open ? '' : ' NOT OPEN') + (info.emptySims.length ? ' EMPTY SIMS ' + info.emptySims.join(',') : '') + (wide > 0 ? ` | PAGE OVERFLOW 1366: ${wide}` : '') + (narrow > 0 ? ` | PAGE OVERFLOW 390: ${narrow}` : ''));
    const big = o => o.filter(x => { const m = x.match(/(\d+)>(\d+)$/); return m && +m[1] - +m[2] > 12; });
    if (big(o1).length) console.log('   clipped at 1366:', big(o1).slice(0, 5));
    if (big(o2).length) console.log('   clipped at 390:', big(o2).slice(0, 5));
    if (errs.length) console.log('   ERRORS:', errs.slice(0, 6));
    if (process.argv.includes('--shots')) { await p.size(1366, 1000); await p.shot(`${D}/full-${id}.png`); }
  }
  console.log('done in', Math.round((Date.now() - t0) / 1000), 's');
});
