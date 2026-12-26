// node tests/t-additions.js : checks the lessons added after the first build
const { withPage } = require('./cdp-lib.js');
const path = require('path');
const OUT = process.env.TEMP ? path.join(process.env.TEMP, 'claude') : __dirname;
const PAGE = path.join(__dirname, '..', '..', 'cka-ckad.html');
const shot = n => path.join(OUT, 'add-' + n + '.png');
withPage(PAGE, { width: 1366, height: 1000, wait: 4000 }, async p => {
  const ev = s => p.eval(s), sel = (id, v) => ev(`(() => { const e = document.getElementById('${id}'); e.value = '${v}'; e.dispatchEvent(new Event('change')); e.dispatchEvent(new Event('input')); })()`);
  // chapter 4: placement simulator
  await p.hash('sched-spread'); await p.sleep(800);
  const run = async (rule, n, cordon) => { await sel('spr-n', n); await sel('spr-cordon', cordon); await sel('spr-rule', rule); await p.click('#spr-all'); return ev(`[...document.querySelectorAll('#spr-log li')].map(l => l.textContent).join(' | ')`); };
  const cases = [['anti-req', 5, 0, /web-5 stays Pending: .*4 node\(s\) didn't match pod anti-affinity rules/], ['aff-host', 3, 0, /web-3 → node03/], ['spread-zone', 4, 0, /a=2, b=2/], ['spread-host', 4, 1, /web-4 stays Pending[\s\S]*nodeTaintsPolicy/], ['anti-pref', 6, 0, /web-6 → node0/], ['aff-zone', 2, 1, /web-2 → node03/]];
  for (const [r, n, c, re] of cases) { const out = await run(r, n, c); console.log(re.test(out) ? 'ok  ' : 'FAIL', r, re.test(out) ? '' : out); }
  await p.shot(shot('spread'), '#sched-sim-spread');
  // chapter 5: downward API lab
  await p.hash('cfg-downward'); await p.sleep(1500);
  const yaml = 'apiVersion: v1\\nkind: Pod\\nmetadata:\\n  name: podinfo\\nspec:\\n  containers:\\n  - name: podinfo\\n    image: nginx\\n    env:\\n    - name: MY_POD_NAME\\n      valueFrom:\\n        fieldRef:\\n          fieldPath: metadata.name\\n    - name: MY_NODE\\n      valueFrom:\\n        fieldRef:\\n          fieldPath: spec.nodeName\\n    - name: MY_POD_IP\\n      valueFrom:\\n        fieldRef:\\n          fieldPath: status.podIP\\n';
  await p.type('#cfg-downward-host .term-inp', 'kubectl run podinfo --image=nginx --dry-run=client -o yaml > podinfo.yaml\n');
  await p.sleep(500);
  await ev(`(() => { const host = document.getElementById('cfg-downward-host'); const ta = host.querySelector('textarea'); const sel = host.querySelector('select'); sel.value = [...sel.options].find(o => o.textContent.includes('podinfo.yaml')).value; sel.dispatchEvent(new Event('change')); ta.value = "${yaml}"; [...host.querySelectorAll('button')].find(b => b.textContent === 'Save').click(); })()`);
  await p.type('#cfg-downward-host .term-inp', 'kubectl apply -f podinfo.yaml\n'); await p.sleep(4000);
  await p.type('#cfg-downward-host .term-inp', 'kubectl exec podinfo -- env\n'); await p.sleep(1500);
  console.log('downward tasks done:', await ev(`[...document.querySelectorAll('#cfg-downward-host ol > li')].filter(l => l.textContent.startsWith('✓')).length`), 'of 4');
  console.log('env output:', await ev(`[...document.querySelectorAll('#cfg-downward-host .term-out > div')].map(d => d.textContent).filter(t => t.startsWith('MY_')).join(' ')`));
  // chapter 6: shutdown timeline presets
  await p.hash('life-hooks'); await p.sleep(800);
  for (const k of ['good', 'slow', 'shell', 'nohook']) { await p.click(`[data-term-preset="${k}"]`); console.log(k, '->', await ev(`document.querySelector('#term-out .verdict').textContent.slice(0, 110)`)); }
  await p.click('[data-term-preset="good"]'); await p.shot(shot('term'), '#life-sim-term');
  await p.hash('stor-snapshots'); await p.sleep(800); await p.shot(shot('snap'), '#stor-snapshots figure');
  await p.hash('wl-imp-tips'); await p.sleep(500);
  console.log('ch03 has wait/cp:', await ev(`document.getElementById('wl-imp-tips').textContent.includes('kubectl cp web:')`));
  await p.size(390, 800);
  for (const id of ['sched-spread', 'cfg-downward', 'life-hooks', 'stor-snapshots']) { await p.hash(id); await p.sleep(500); console.log('390px', id, 'page overflow', await p.pageOverflow()); }
  await p.hash('life-hooks'); await p.sleep(400); await p.shot(shot('term-phone'), '#life-sim-term');
  console.log('errors:', p.logs.filter(l => !/production/.test(l)).join('\n') || 'none');
  console.log('screenshots in', OUT);
});
