// node tests/t-exam-live.js : opens the first on-demand simulators of the exam chapter
const { withPage } = require('./cdp-lib.js');
const path = require('path');
withPage(path.join(__dirname, '..', '..', 'cka-ckad.html') + '#ch-exam', { width: 1366, height: 1000, wait: 4000 }, async p => {
  const n = await p.eval(`[...document.querySelectorAll('#ch-exam .sim')].filter(s => s.innerText.trim().length < 400).length`);
  const btns = await p.eval(`[...document.querySelectorAll('#ch-exam .sim button')].map(b => b.textContent.trim()).filter((t, i, a) => a.indexOf(t) === i).slice(0, 8)`);
  console.log('compact sims:', n, '| button labels:', btns);
  const opened = await p.eval(`(() => { let k = 0; [...document.querySelectorAll('#ch-exam .sim')].slice(0, 40).forEach(s => { const b = [...s.querySelectorAll('button')].find(x => /simulator|try|start|open/i.test(x.textContent)); if (b && !s.querySelector('.term')) { b.click(); k++; } }); return k; })()`);
  await p.sleep(2500);
  console.log('clicked:', opened, '| terminals now:', await p.eval(`document.querySelectorAll('#ch-exam .term').length`));
  console.log('errors:', p.logs.filter(l => !/production/.test(l)).slice(0, 5).join('\n') || 'none');
});
