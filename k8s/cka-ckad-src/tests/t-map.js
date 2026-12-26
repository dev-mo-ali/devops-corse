// node tests/t-map.js : the object map
const { withPage } = require('./cdp-lib.js');
const path = require('path');
const OUT = path.join(process.env.TEMP || __dirname, 'claude');
withPage(path.join(__dirname, '..', '..', 'cka-ckad.html') + '#ch-map', { width: 1366, height: 1000, wait: 4000 }, async p => {
  await p.sleep(2000);
  console.log('objects', await p.eval('document.querySelectorAll(".map-ob").length'), 'lines', await p.eval('document.querySelectorAll("#map-svg path").length'), 'height', await p.eval('document.getElementById("ch-map").scrollHeight'));
  await p.shot(path.join(OUT, 'map-1.png'));
  await p.click('.map-ob[data-id="pvc"]'); await p.sleep(600);
  console.log('pvc info:', await p.eval('document.getElementById("map-info").innerText.replace(/\\n+/g, " | ").slice(0, 300)'));
  await p.click('#map-clear'); await p.sleep(300); await p.shot(path.join(OUT, 'map-2.png'));
  await p.click('#map-tour'); await p.sleep(5600); console.log('tour at:', await p.eval('document.querySelector(".map-ob.is-sel").textContent')); await p.click('#map-tour');
  await p.size(390, 800); await p.sleep(600); console.log('390 overflow', await p.pageOverflow()); await p.shot(path.join(OUT, 'map-3.png'));
  console.log('errors:', p.logs.filter(l => !/production/.test(l)).join('\n') || 'none');
});
