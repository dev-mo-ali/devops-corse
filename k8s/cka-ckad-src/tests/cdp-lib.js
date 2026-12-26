// Drive headless Chrome over CDP in real time. No npm packages (Node 24 has WebSocket and fetch).
//   const { withPage } = require('./cdp-lib.js');
//   withPage('C:/path/page.html#ch-sched', { width: 1366, height: 900 }, async p => {
//     await p.sleep(1500); console.log(await p.eval('document.title')); await p.shot('C:/path/out.png');
//     await p.hash('sched-taints'); await p.type('#some input', 'kubectl get pods\n'); console.log(p.logs);
//   });
const { spawn } = require('child_process');
const fs = require('fs'), os = require('os'), path = require('path');
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

async function withPage(file, opt, fn) {
  const port = 9300 + Math.floor(Math.random() * 600);
  const profile = path.join(os.tmpdir(), 'claude', 'cdp-' + process.pid + '-' + Date.now());
  fs.mkdirSync(profile, { recursive: true });
  const url = /^(file|https?):/.test(file) ? file : 'file:///' + file.replace(/\\/g, '/');
  const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', '--no-first-run', '--allow-file-access-from-files', `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, `--window-size=${opt.width || 1366},${opt.height || 900}`, 'about:blank'], { stdio: 'ignore' });
  const kill = () => { try { chrome.kill(); } catch {} };
  const dog = setTimeout(() => { console.error('WATCHDOG: timed out'); kill(); process.exit(2); }, opt.timeout || 90000);
  let ws;
  try {
    let target = null;
    for (let i = 0; i < 60 && !target; i++) { await new Promise(r => setTimeout(r, 250)); try { const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); target = list.find(t => t.type === 'page'); } catch {} }
    if (!target) throw new Error('Chrome did not start');
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    let id = 0; const waiting = new Map(), logs = [];
    ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id && waiting.has(m.id)) { const { res, rej } = waiting.get(m.id); waiting.delete(m.id); m.error ? rej(new Error(m.error.message)) : res(m.result); return; }
      if (m.method === 'Runtime.consoleAPICalled') logs.push(m.params.type + ': ' + m.params.args.map(a => a.value !== undefined ? a.value : a.description || a.type).join(' '));
      if (m.method === 'Runtime.exceptionThrown') logs.push('EXCEPTION: ' + (m.params.exceptionDetails.exception && m.params.exceptionDetails.exception.description || m.params.exceptionDetails.text));
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') logs.push('LOG ERROR: ' + m.params.entry.text + ' ' + (m.params.entry.url || ''));
    };
    const send = (method, params = {}) => new Promise((res, rej) => { const n = ++id; waiting.set(n, { res, rej }); ws.send(JSON.stringify({ id: n, method, params })); });
    await send('Runtime.enable'); await send('Page.enable'); await send('Log.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: opt.width || 1366, height: opt.height || 900, deviceScaleFactor: 1, mobile: (opt.width || 1366) < 600 });
    const p = {
      logs, send,
      sleep: ms => new Promise(r => setTimeout(r, ms)),
      async eval(expr) { const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error('eval: ' + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text)); return r.result.value; },
      async hash(h) { await p.eval(`location.hash = ${JSON.stringify(h)}`); await p.sleep(500); },
      async size(w, h) { await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: w < 600 }); await p.sleep(400); },
      /* screenshot of the viewport, or of an element (scrolled into view first) */
      async shot(out, selector) {
        let clip;
        if (selector) {
          const box = await p.eval(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return null; e.scrollIntoView({ behavior: 'instant', block: 'start' }); const r = e.getBoundingClientRect(); return { x: Math.max(0, r.x) + scrollX, y: Math.max(0, r.y) + scrollY, width: Math.min(r.width, innerWidth), height: Math.min(r.height, innerHeight - Math.max(0, r.y)) }; })()`);
          if (!box) throw new Error('no element ' + selector);
          await p.sleep(250);
          clip = { ...box, scale: 1 };
        }
        const r = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip } : {}) });
        fs.writeFileSync(out, Buffer.from(r.data, 'base64'));
      },
      /* type into an input matched by selector; "\n" presses Enter */
      async type(selector, text) {
        await p.eval(`document.querySelector(${JSON.stringify(selector)}).focus()`);
        for (const part of text.split(/(\n)/)) {
          if (part === '\n') { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 }); await p.sleep(120); }
          else if (part) await send('Input.insertText', { text: part });
        }
      },
      async click(selector) { await p.eval(`document.querySelector(${JSON.stringify(selector)}).click()`); await p.sleep(150); },
      /* elements wider than their box inside root (clipped text); ignores scroll containers */
      overflow: (root = 'main') => p.eval(`[...document.querySelectorAll(${JSON.stringify(root)} + ' *')].filter(e => e.offsetParent && e.scrollWidth > e.clientWidth + 6 && !['auto','scroll','hidden'].includes(getComputedStyle(e).overflowX) && !e.closest('pre, .tbl-wrap, .term-out, svg')).slice(0, 12).map(e => e.tagName + '.' + String(e.className).slice(0, 60) + ' ' + e.scrollWidth + '>' + e.clientWidth)`),
      pageOverflow: () => p.eval(`document.documentElement.scrollWidth - innerWidth`),
    };
    await send('Page.navigate', { url });
    await p.sleep(opt.wait || 2500);
    for (let i = 0; i < 60; i++) { let ok = false; try { ok = await p.eval('!!(document.body && document.readyState === "complete" && window.K && document.querySelector(".ch.is-open"))'); } catch {} if (ok) break; await p.sleep(500); }
    await fn(p);
  } finally {
    clearTimeout(dog);
    try { ws && ws.close(); } catch {}
    kill();
    await new Promise(r => setTimeout(r, 300));
    try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  }
}
module.exports = { withPage };
