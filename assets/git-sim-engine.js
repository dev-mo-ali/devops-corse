/* Git simulator engine, used by git/git-simulator.html.
   An in-memory model of how Git stores and moves data: a content-addressed object store (blob, tree,
   commit, tag) hashed exactly like Git does, an index, refs, HEAD, a reflog and one remote.
   No DOM in here, so it also runs under Node for testing. */
(function (root) {
  'use strict';

  const enc = new TextEncoder();
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const span = c => s => `<span class="${c}">${s}</span>`;
  const G = span('t-g'), R = span('t-r'), Y = span('t-y'), C = span('t-c'), D = span('t-d'), B = span('t-b');
  const short = sha => sha.slice(0, 7);
  const obj = sha => `<button type="button" class="obj" data-obj="${sha}">${short(sha)}</button>`;
  const code = s => `<code>${esc(s)}</code>`;
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  // ---------- SHA-1 over bytes (Git object ids) ----------
  function sha1(bytes) {
    const ml = bytes.length, p = new Uint8Array(((ml + 72) >> 6) << 6), w = new Uint32Array(80);
    p.set(bytes); p[ml] = 0x80;
    const dv = new DataView(p.buffer);
    dv.setUint32(p.length - 8, Math.floor(ml / 0x20000000)); dv.setUint32(p.length - 4, (ml * 8) >>> 0);
    let h0 = 0x67452301, h1 = 0xEFCDAB89, h2 = 0x98BADCFE, h3 = 0x10325476, h4 = 0xC3D2E1F0;
    for (let i = 0; i < p.length; i += 64) {
      for (let t = 0; t < 16; t++) w[t] = dv.getUint32(i + t * 4);
      for (let t = 16; t < 80; t++) { const x = w[t - 3] ^ w[t - 8] ^ w[t - 14] ^ w[t - 16]; w[t] = (x << 1) | (x >>> 31); }
      let a = h0, b = h1, c = h2, d = h3, e = h4;
      for (let t = 0; t < 80; t++) {
        const f = t < 20 ? (b & c) | (~b & d) : t < 40 ? b ^ c ^ d : t < 60 ? (b & c) | (b & d) | (c & d) : b ^ c ^ d;
        const k = t < 20 ? 0x5A827999 : t < 40 ? 0x6ED9EBA1 : t < 60 ? 0x8F1BBCDC : 0xCA62C1D6;
        const tmp = (((a << 5) | (a >>> 27)) + f + e + k + w[t]) | 0;
        e = d; d = c; c = (b << 30) | (b >>> 2); b = a; a = tmp;
      }
      h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0; h4 = (h4 + e) | 0;
    }
    return [h0, h1, h2, h3, h4].map(x => (x >>> 0).toString(16).padStart(8, '0')).join('');
  }
  const hexBytes = h => Uint8Array.from(h.match(/../g), x => parseInt(x, 16));
  const cat = arrs => { const o = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0)); let p = 0; for (const a of arrs) { o.set(a, p); p += a.length; } return o; };

  // ---------- line diff and three-way merge ----------
  const lines = s => { if (!s) return []; const l = s.split('\n'); if (l[l.length - 1] === '') l.pop(); return l; };
  function lcs(a, b) {                                   // matched [i, j] pairs of the longest common subsequence
    const n = a.length, m = b.length, t = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
    const pairs = []; let i = 0, j = 0;
    while (i < n && j < m) { if (a[i] === b[j]) { pairs.push([i, j]); i++; j++; } else if (t[i + 1][j] >= t[i][j + 1]) i++; else j++; }
    return pairs;
  }
  function diffOps(a, b) {
    const ops = []; let i = 0, j = 0;
    for (const [x, y] of [...lcs(a, b), [a.length, b.length]]) {
      while (i < x) ops.push({ t: '-', s: a[i++] });
      while (j < y) ops.push({ t: '+', s: b[j++] });
      if (x < a.length) { ops.push({ t: ' ', s: a[x] }); i++; j++; }
    }
    return ops;
  }
  function unified(aText, bText) {                       // hunks of a unified diff, 3 lines of context
    const ops = diffOps(lines(aText), lines(bText)), keep = ops.map(() => false), out = [];
    ops.forEach((o, k) => { if (o.t !== ' ') for (let d = -3; d <= 3; d++) if (ops[k + d]) keep[k + d] = true; });
    let k = 0, al = 1, bl = 1;
    while (k < ops.length) {
      if (!keep[k]) { al++; bl++; k++; continue; }
      const a0 = al, b0 = bl, body = []; let ac = 0, bc = 0;
      while (k < ops.length && keep[k]) { const o = ops[k++]; if (o.t !== '+') { ac++; al++; } if (o.t !== '-') { bc++; bl++; } body.push(o); }
      out.push(C(`@@ -${ac ? a0 : a0 - 1}${ac === 1 ? '' : ',' + ac} +${bc ? b0 : b0 - 1}${bc === 1 ? '' : ',' + bc} @@`));
      body.forEach(o => out.push(o.t === '+' ? G('+' + esc(o.s)) : o.t === '-' ? R('-' + esc(o.s)) : ' ' + esc(o.s)));
    }
    return out;
  }
  function merge3(base, ours, theirs, lo, lt) {          // diff3: take each side's change, conflict where both changed
    const b = lines(base), o = lines(ours), t = lines(theirs), mo = new Array(b.length).fill(-1), mt = mo.slice();
    lcs(b, o).forEach(([i, j]) => { mo[i] = j; }); lcs(b, t).forEach(([i, j]) => { mt[i] = j; });
    const same = (x, y) => x.length === y.length && x.every((l, k) => l === y[k]);
    const out = []; let conflict = false, ib = 0, io = 0, it = 0;
    for (;;) {
      let i = ib; while (i < b.length && (mo[i] < 0 || mt[i] < 0)) i++;
      const eo = i < b.length ? mo[i] : o.length, et = i < b.length ? mt[i] : t.length;
      const cb = b.slice(ib, i), co = o.slice(io, eo), ct = t.slice(it, et);
      if (same(co, ct) || same(ct, cb)) out.push(...co);
      else if (same(co, cb)) out.push(...ct);
      else { conflict = true; out.push('<<<<<<< ' + lo, ...co, '=======', ...ct, '>>>>>>> ' + lt); }
      if (i >= b.length) break;
      out.push(b[i]); ib = i + 1; io = eo + 1; it = et + 1;
    }
    return { text: out.length ? out.join('\n') + '\n' : '', conflict };
  }

  class GitErr extends Error {}
  const die = html => { throw new GitErr(html); };
  const DIR = '/home/you/my-project', URL0 = 'https://github.com/you/my-project.git';

  function createGitSim(opts = {}) {
    const now = opts.now || (() => Math.floor(Date.now() / 1000));
    const tz = opts.tz || (() => { const o = -new Date().getTimezoneOffset(), a = Math.abs(o); return (o < 0 ? '-' : '+') + String(Math.floor(a / 60)).padStart(2, '0') + String(a % 60).padStart(2, '0'); })();
    const blobMemo = new Map();
    let S, res = null, target = null;                    // state, result of the running command, object set being written to
    const fresh = () => ({
      init: false, wd: {}, index: {}, objects: {}, local: {}, heads: {}, tags: {}, remotes: {}, HEAD: { ref: 'main' },
      reflog: [], orig: null, op: null, stash: [], upstream: {}, remote: null, seq: 0, mates: 0, prev: null,
      config: { 'user.name': 'You', 'user.email': 'you@example.com' },
    });
    S = fresh();
    const out = (...l) => { for (const x of l) res.out.push(...String(x).split('\n')); };
    const ex = (area, html) => { res.explain.push({ area, html }); };
    const flow = (...names) => { res.flows.push(...names); };

    // ---------- object store ----------
    const hashOf = (type, body) => sha1(cat([enc.encode(`${type} ${body.length}\0`), body]));
    function put(type, body, o) {
      const sha = hashOf(type, body), set = target || S.local;
      if (!S.objects[sha]) S.objects[sha] = Object.assign(o, { type, size: body.length });
      if (!set[sha]) { set[sha] = 1; if (res && !target) res.created.push(sha); }
      return sha;
    }
    const blobSha = text => { let h = blobMemo.get(text); if (!h) blobMemo.set(text, h = hashOf('blob', enc.encode(text))); return h; };
    const writeBlob = text => put('blob', enc.encode(text), { content: text });
    function writeTree(files) {                          // {path: blob sha} -> root tree sha (sub-trees written on the way)
      const dirs = {}, entries = [];
      for (const p of Object.keys(files)) {
        const i = p.indexOf('/');
        if (i < 0) entries.push({ mode: '100644', name: p, sha: files[p] }); else (dirs[p.slice(0, i)] = dirs[p.slice(0, i)] || {})[p.slice(i + 1)] = files[p];
      }
      for (const d of Object.keys(dirs)) entries.push({ mode: '40000', name: d, sha: writeTree(dirs[d]) });
      const key = e => e.name + (e.mode === '40000' ? '/' : '');
      entries.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
      return put('tree', cat(entries.map(e => cat([enc.encode(`${e.mode} ${e.name}\0`), hexBytes(e.sha)]))), { entries });
    }
    const ident = () => ({ name: S.config['user.name'], email: S.config['user.email'], time: now(), tz });
    const who = p => `${p.name} <${p.email}> ${p.time} ${p.tz}`;
    function writeCommit({ tree, parents, message, author, committer, raw }) {
      author = author || ident(); committer = committer || ident();
      if (!raw && !message.endsWith('\n')) message += '\n';
      const text = `tree ${tree}\n` + parents.map(p => `parent ${p}\n`).join('') + `author ${who(author)}\ncommitter ${who(committer)}\n\n${message}`;
      const sha = put('commit', enc.encode(text), { tree, parents, author, committer, message, text });
      if (S.objects[sha].seq == null) S.objects[sha].seq = ++S.seq;
      return sha;
    }
    function writeTag(name, object, message) {
      const text = `object ${object}\ntype commit\ntag ${name}\ntagger ${who(ident())}\n\n${message.endsWith('\n') ? message : message + '\n'}`;
      return put('tag', enc.encode(text), { object, name, message, text });
    }
    function treeFiles(sha, prefix = '', acc = {}) {
      for (const e of S.objects[sha].entries) { if (e.mode === '40000') treeFiles(e.sha, prefix + e.name + '/', acc); else acc[prefix + e.name] = e.sha; }
      return acc;
    }
    const filesOf = c => (c ? treeFiles(S.objects[c].tree) : {});
    const content = sha => S.objects[sha].content;
    const subject = c => S.objects[c].message.split('\n')[0];
    const peel = sha => { while (sha && S.objects[sha] && S.objects[sha].type === 'tag') sha = S.objects[sha].object; return sha; };
    function closure(tips, acc = {}) {                   // every object reachable from the given ids
      const q = tips.filter(Boolean);
      while (q.length) {
        const s = q.pop(); if (acc[s]) continue; acc[s] = 1;
        const o = S.objects[s];
        if (o.type === 'commit') q.push(o.tree, ...o.parents); else if (o.type === 'tree') q.push(...o.entries.map(e => e.sha)); else if (o.type === 'tag') q.push(o.object);
      }
      return acc;
    }

    // ---------- refs and revisions ----------
    const headSha = () => (S.HEAD.ref ? S.heads[S.HEAD.ref] || null : S.HEAD.sha);
    const branch = () => S.HEAD.ref || null;
    function lookup(name) {
      let m;
      if (name === 'HEAD' || name === '@') return headSha();
      if (name === 'ORIG_HEAD') return S.orig;
      if (name === 'MERGE_HEAD') return S.op && S.op.kind === 'merge' ? S.op.theirs : null;
      if ((m = name.match(/^(?:HEAD|@)@\{(\d+)\}$/))) return (S.reflog[+m[1]] || {}).sha || null;
      if ((m = name.match(/^stash(?:@\{(\d+)\})?$/))) return S.stash[+(m[1] || 0)] || null;
      const n = name.replace(/^refs\/(heads|tags|remotes)\//, '');
      if (S.heads[n]) return S.heads[n];
      if (S.tags[n]) return S.tags[n];
      if (S.remotes[n]) return S.remotes[n];
      if (/^[0-9a-f]{4,40}$/.test(name)) {
        const hit = Object.keys(S.local).filter(s => s.startsWith(name));
        if (hit.length > 1) die(`error: short object ID ${name} is ambiguous`);
        if (hit.length) return hit[0];
      }
      return null;
    }
    function revObj(rev) {                               // id of any object named by a revision expression, or null
      let m = rev.match(/^([^:]+):(.+)$/);
      if (m) { const c = peel(revObj(m[1])); return c && S.objects[c].type === 'commit' ? filesOf(c)[m[2]] || null : null; }
      m = rev.match(/^([^~^]+)((?:\^\{tree\}|[~^]\d*)*)$/); if (!m) return null;
      let sha = lookup(m[1]);
      for (const op of m[2].match(/\^\{tree\}|[~^]\d*/g) || []) {
        sha = peel(sha); if (!sha || S.objects[sha].type !== 'commit') return null;
        const n = op.length > 1 ? +op.slice(1) : 1;
        if (op === '^{tree}') sha = S.objects[sha].tree;
        else if (op[0] === '~') { for (let k = n; k > 0 && sha; k--) sha = S.objects[sha].parents[0] || null; }
        else if (n > 0) sha = S.objects[sha].parents[n - 1] || null;
      }
      return sha || null;
    }
    const tryResolve = rev => { const sha = peel(revObj(rev)); return sha && S.objects[sha].type === 'commit' ? sha : null; };
    const resolve = rev => tryResolve(rev) || die(`fatal: ambiguous argument '${esc(rev)}': unknown revision or path not in the working tree.\nUse '--' to separate paths from revisions, like this:\n'git &lt;command&gt; [&lt;revision&gt;...] -- [&lt;file&gt;...]'`);
    function ancestors(sha) { const seen = new Set(), q = sha ? [sha] : []; while (q.length) { const c = q.pop(); if (seen.has(c)) continue; seen.add(c); q.push(...S.objects[c].parents); } return seen; }
    const isAnc = (a, b) => ancestors(b).has(a);
    const bySeq = arr => [...arr].sort((a, b) => S.objects[b].seq - S.objects[a].seq);
    function mergeBase(a, b) { const x = ancestors(a); let best = null; for (const c of ancestors(b)) if (x.has(c) && (!best || S.objects[c].seq > S.objects[best].seq)) best = c; return best; }
    function moveHead(sha, msg) {                        // a commit-like move: the current branch (or a detached HEAD) goes to sha
      const prev = headSha();
      if (S.HEAD.ref) S.heads[S.HEAD.ref] = sha; else S.HEAD = { sha };
      S.reflog.unshift({ sha, prev, msg });
    }
    function tracking(b) {
      const up = S.upstream[b], u = up && S.remotes[up]; if (!up || !u || !S.heads[b]) return null;
      const A = ancestors(S.heads[b]), U = ancestors(u);
      return { up, ahead: [...A].filter(c => !U.has(c)).length, behind: [...U].filter(c => !A.has(c)).length };
    }
    function trackLines(b) {
      const t = tracking(b); if (!t) return [];
      if (!t.ahead && !t.behind) return [`Your branch is up to date with '${t.up}'.`];
      if (!t.behind) return [`Your branch is ahead of '${t.up}' by ${plural(t.ahead, 'commit')}.`, '  (use "git push" to publish your local commits)'];
      if (!t.ahead) return [`Your branch is behind '${t.up}' by ${plural(t.behind, 'commit')}, and can be fast-forwarded.`, '  (use "git pull" to update your local branch)'];
      return [`Your branch and '${t.up}' have diverged,`, `and have ${t.ahead} and ${t.behind} different commits each, respectively.`, '  (use "git pull" if you want to integrate the remote branch with yours)'];
    }

    // ---------- working directory, index, status ----------
    const idx = () => { const f = {}; for (const p of Object.keys(S.index)) if (typeof S.index[p] === 'string') f[p] = S.index[p]; return f; };
    const unmerged = () => Object.keys(S.index).filter(p => typeof S.index[p] !== 'string').sort();
    function ignored(p) {
      const src = S.wd['.gitignore']; if (!src) return false;
      const parts = p.split('/');
      return src.split('\n').map(l => l.trim()).filter(l => l && l[0] !== '#' && l[0] !== '!').some(raw => {
        const dir = raw.endsWith('/'), pat = raw.replace(/\/$/, ''), anchored = pat.includes('/');
        const re = new RegExp('^' + pat.replace(/^\//, '').split('*').map(x => x.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*') + '$');
        if (anchored) return parts.some((_, n) => (!dir || n < parts.length - 1) && re.test(parts.slice(0, n + 1).join('/')));
        return parts.some((seg, n) => (!dir || n < parts.length - 1) && re.test(seg));
      });
    }
    function status() {
      const head = filesOf(headSha()), st = { staged: [], unstaged: [], untracked: [], unmerged: [] };
      for (const p of Object.keys(S.index)) {
        const e = S.index[p];
        if (typeof e !== 'string') { st.unmerged.push({ path: p, kind: e.kind }); continue; }
        if (!(p in head)) st.staged.push({ path: p, kind: 'new file' }); else if (head[p] !== e) st.staged.push({ path: p, kind: 'modified' });
        if (!(p in S.wd)) st.unstaged.push({ path: p, kind: 'deleted' }); else if (blobSha(S.wd[p]) !== e) st.unstaged.push({ path: p, kind: 'modified' });
      }
      for (const p of Object.keys(head)) if (!(p in S.index)) st.staged.push({ path: p, kind: 'deleted' });
      for (const d of st.staged.filter(x => x.kind === 'deleted')) {             // same content under a new name: shown as a rename
        const a = st.staged.find(x => x.kind === 'new file' && S.index[x.path] === head[d.path]);
        if (a) { st.staged.splice(st.staged.indexOf(d), 1); Object.assign(a, { kind: 'renamed', from: d.path, to: a.path, path: `${d.path} -> ${a.path}` }); }
      }
      for (const p of Object.keys(S.wd)) if (!(p in S.index) && !ignored(p)) st.untracked.push(p);
      const by = (a, b) => ((a.path || a) < (b.path || b) ? -1 : 1);
      st.staged.sort(by); st.unstaged.sort(by); st.unmerged.sort(by); st.untracked.sort(by);
      return st;
    }
    function guard(paths, from, to, verb) {              // refuse to overwrite local work, the way checkout and merge do
      const dirty = [], inWay = [];
      for (const p of paths) {
        const e = S.index[p], inWd = p in S.wd;
        if (e === undefined && from[p] === undefined) { if (inWd && to[p] && blobSha(S.wd[p]) !== to[p]) inWay.push(p); continue; }
        if (e !== from[p] || !inWd || blobSha(S.wd[p]) !== e) dirty.push(p);
      }
      const tail = verb === 'checkout' ? 'you switch branches' : 'you merge';
      if (dirty.length) die(`error: Your local changes to the following files would be overwritten by ${verb}:\n${dirty.sort().map(p => '\t' + esc(p)).join('\n')}\nPlease commit your changes or stash them before ${tail}.\nAborting`);
      if (inWay.length) die(`error: The following untracked working tree files would be overwritten by ${verb}:\n${inWay.sort().map(p => '\t' + esc(p)).join('\n')}\nPlease move or remove them before ${tail}.\nAborting`);
    }
    const setFile = (p, sha) => { if (sha) { S.index[p] = sha; S.wd[p] = content(sha); } else { delete S.index[p]; delete S.wd[p]; } };
    function checkoutFiles(from, to, verb) {             // move index + working directory from one snapshot to another
      const changed = [...new Set([...Object.keys(from), ...Object.keys(to)])].filter(p => from[p] !== to[p]);
      guard(changed, from, to, verb);
      changed.forEach(p => setFile(p, to[p]));
      return changed;
    }
    function hardTo(files) {
      for (const p of Object.keys(S.index)) if (!(p in files)) delete S.wd[p];
      for (const p of Object.keys(files)) S.wd[p] = content(files[p]);
      S.index = { ...files };
    }
    function mergeTrees(base, ours, theirs, lo, lt) {    // three-way merge of two snapshots against their common ancestor
      const files = {}, conflicts = [], auto = [];
      for (const p of [...new Set([...Object.keys(base), ...Object.keys(ours), ...Object.keys(theirs)])].sort()) {
        const b = base[p], o = ours[p], t = theirs[p];
        if (o === t || t === b) { if (o) files[p] = o; continue; }
        if (o === b) { if (t) files[p] = t; continue; }
        if (o && t) {
          const m = merge3(b ? content(b) : '', content(o), content(t), lo, lt);
          if (!m.conflict) { files[p] = writeBlob(m.text); auto.push(p); } else conflicts.push({ path: p, kind: b ? 'both modified' : 'both added', label: b ? 'content' : 'add/add', base: b, ours: o, theirs: t, text: m.text });
        } else conflicts.push({ path: p, kind: o ? 'deleted by them' : 'deleted by us', label: 'modify/delete', base: b, ours: o, theirs: t, text: content(o || t) });
      }
      return { files, conflicts, auto, lo, lt };
    }
    function applyMerge(m, ours, verb) {
      const to = { ...m.files }; m.conflicts.forEach(c => { to[c.path] = 'conflict'; });
      const changed = [...new Set([...Object.keys(ours), ...Object.keys(to)])].filter(p => ours[p] !== to[p]);
      guard(changed, ours, to, verb);
      changed.forEach(p => { if (to[p] !== 'conflict') setFile(p, to[p]); });
      for (const c of m.conflicts) { S.index[c.path] = { kind: c.kind, base: c.base, ours: c.ours, theirs: c.theirs }; S.wd[c.path] = c.text; }
      return changed;
    }
    function changes(from, to) {                         // per-file line counts between two snapshots
      const ch = [...new Set([...Object.keys(from), ...Object.keys(to)])].sort().filter(p => from[p] !== to[p]).map(p => {
        const ops = diffOps(lines(from[p] ? content(from[p]) : ''), lines(to[p] ? content(to[p]) : ''));
        return { path: p, add: ops.filter(o => o.t === '+').length, del: ops.filter(o => o.t === '-').length, kind: !from[p] ? 'create' : !to[p] ? 'delete' : 'modify' };
      });
      for (const d of ch.filter(c => c.kind === 'delete')) {                     // exact renames: same blob, new path
        const a = ch.find(c => c.kind === 'create' && to[c.path] === from[d.path]);
        if (a) { ch.splice(ch.indexOf(d), 1); Object.assign(a, { kind: 'rename', from: d.path, add: 0, del: 0 }); }
      }
      return ch;
    }
    function summary(ch, perFile) {
      const l = [], ins = ch.reduce((n, c) => n + c.add, 0), del = ch.reduce((n, c) => n + c.del, 0);
      const arrow = c => { const a = c.from.split('/'), z = c.path.split('/'), d = a.slice(0, -1).join('/'); return d && d === z.slice(0, -1).join('/') ? `${d}/{${a.pop()} =&gt; ${z.pop()}}` : `${esc(c.from)} =&gt; ${esc(c.path)}`; };
      if (perFile) { const name = c => (c.kind === 'rename' ? arrow(c) : esc(c.path)), w = Math.max(0, ...ch.map(c => name(c).length)); ch.forEach(c => l.push(` ${name(c).padEnd(w)} | ${c.add + c.del} ${G('+'.repeat(Math.min(c.add, 30)))}${R('-'.repeat(Math.min(c.del, 30)))}`)); }
      if (ch.length) l.push(` ${plural(ch.length, 'file')} changed` + (ins || !del ? `, ${ins} insertion${ins === 1 ? '' : 's'}(+)` : '') + (del || !ins ? `, ${del} deletion${del === 1 ? '' : 's'}(-)` : ''));
      ch.forEach(c => { if (c.kind === 'rename') l.push(` rename ${arrow(c)} (100%)`); else if (c.kind !== 'modify') l.push(` ${c.kind} mode 100644 ${esc(c.path)}`); });
      return l;
    }

    // ---------- command helpers ----------
    function parse(args, valued = [], known = '') {      // -> { f: flags and flag values, pos: positionals }
      const f = {}, pos = [], ok = new Set(known.split(' ')); let rest = false;
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (rest || a[0] !== '-' || a === '-') { pos.push(a); continue; }
        if (a === '--') { rest = true; f['--'] = pos.length; continue; }
        const eq = a.startsWith('--') ? a.indexOf('=') : -1, name = eq > 0 ? a.slice(0, eq) : a;
        if (valued.includes(name)) { const v = eq > 0 ? a.slice(eq + 1) : args[++i]; if (v === undefined) die(`error: option \`${esc(name)}' requires a value`); (f[name] = f[name] || []).push(v); }
        else if (ok.has(a)) f[a] = true;
        else die(`sim: the option ${esc(a)} is not simulated here.`);
      }
      return { f, pos };
    }
    const eq = (a, b) => { const k = Object.keys(a); return k.length === Object.keys(b).length && k.every(p => a[p] === b[p]); };
    const list = paths => paths.map(code).join(', ');
    const validName = (n, what = 'branch') => { if (!/^[\w][\w./-]*$/.test(n) || n === 'HEAD' || n.endsWith('/') || n.includes('..')) die(`fatal: '${esc(n)}' is not a valid ${what} name\nhint: See \`man git check-ref-format\`\nhint: Disable this message with "git config advice.refSyntax false"`); };
    const pick = (spec, pool) => { const s = spec.replace(/\/$/, ''); return pool.filter(p => s === '.' || p === s || p.startsWith(s + '/')); };
    function fmtDate(p) {
      const off = (p.tz[0] === '-' ? -1 : 1) * (+p.tz.slice(1, 3) * 60 + +p.tz.slice(3)), d = new Date((p.time + off * 60) * 1000), z = n => String(n).padStart(2, '0');
      return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][d.getUTCDay()]} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]} ${d.getUTCDate()} ${z(d.getUTCHours())}:${z(d.getUTCMinutes())}:${z(d.getUTCSeconds())} ${d.getUTCFullYear()} ${p.tz}`;
    }
    function decorations() {
      const d = {}, add = (sha, html) => { (d[sha] = d[sha] || []).push(html); }, b = branch(), h = headSha();
      if (h) add(h, b ? `${B(C('HEAD -&gt;'))} ${B(G(esc(b)))}` : B(C('HEAD')));
      Object.keys(S.tags).sort().forEach(t => add(peel(S.tags[t]), B(Y('tag: ' + esc(t)))));
      Object.keys(S.heads).sort().forEach(n => { if (n !== b) add(S.heads[n], B(G(esc(n)))); });
      Object.keys(S.remotes).sort().forEach(n => add(S.remotes[n], B(R(esc(n)))));
      return sha => (d[sha] ? ` ${Y('(')}${d[sha].join(Y(', '))}${Y(')')}` : '');
    }
    function statusLines(raw) {
      const st = status(), b = branch(), h = headSha(), op = S.op, un = st.unmerged.length, l = [];
      if (op && op.kind === 'rebase') l.push(`${R('interactive rebase in progress;')} onto ${short(op.onto)}`);
      else l.push(b ? `On branch ${esc(b)}` : `${R('HEAD detached at')} ${short(h)}`);
      const tl = b ? trackLines(b) : []; if (tl.length) l.push(...tl, '');
      if (op && op.kind === 'merge') l.push(...(un ? ['You have unmerged paths.', '  (fix conflicts and run "git commit")', '  (use "git merge --abort" to abort the merge)', ''] : ['All conflicts fixed but you are still merging.', '  (use "git commit" to conclude merge)', '']));
      else if (op && op.kind === 'rebase') {
        const n = op.done + 1, rest = op.all.slice(n), pk = c => `   pick ${short(c)} ${esc(subject(c))}`;
        l.push(`Last command${n > 1 ? 's' : ''} done (${plural(n, 'command')} done):`, ...op.all.slice(Math.max(0, n - 2), n).map(pk));
        if (rest.length) l.push(`Next command${rest.length > 1 ? 's' : ''} to do (${plural(rest.length, 'remaining command')}):`, ...rest.slice(0, 2).map(pk), '  (use "git rebase --edit-todo" to view and edit)'); else l.push('No commands remaining.');
        l.push(`You are currently rebasing branch '${esc(op.branch)}' on '${short(op.onto)}'.`, ...(un ? ['  (fix conflicts and then run "git rebase --continue")', '  (use "git rebase --skip" to skip this patch)', '  (use "git rebase --abort" to check out the original branch)'] : ['  (all conflicts fixed: run "git rebase --continue")']), '');
      } else if (op) l.push(`You are currently ${op.kind === 'revert' ? 'reverting' : 'cherry-picking'} commit ${short(op.current)}.`, un ? `  (fix conflicts and run "git ${op.kind} --continue")` : `  (all conflicts fixed: run "git ${op.kind} --continue")`, `  (use "git ${op.kind} --skip" to skip this patch)`, `  (use "git ${op.kind} --abort" to cancel the ${op.kind} operation)`, '');
      if (!h) l.push('', 'No commits yet', '');
      const sec = (title, hints, rows) => { if (rows.length) l.push(title, ...hints.map(x => `  (use ${x})`), ...rows, ''); };
      const row = (x, w) => `\t${(x.kind + ':').padEnd(w)}${esc(x.path)}`, plain = !op || op.kind === 'rebase' || op.kind === 'revert', unstage = h ? '"git restore --staged &lt;file&gt;..." to unstage' : '"git rm --cached &lt;file&gt;..." to unstage';
      sec('Changes to be committed:', plain ? [unstage] : [], st.staged.map(x => G(row(x, 12))));
      sec('Unmerged paths:', [...(plain ? [unstage] : []), st.unmerged.some(x => x.kind.startsWith('deleted')) ? '"git add/rm &lt;file&gt;..." as appropriate to mark resolution' : '"git add &lt;file&gt;..." to mark resolution'], st.unmerged.map(x => R(row(x, 17))));
      sec('Changes not staged for commit:', ['"git add &lt;file&gt;..." to update what will be committed', '"git restore &lt;file&gt;..." to discard changes in working directory'], st.unstaged.map(x => R(row(x, 12))));
      sec('Untracked files:', ['"git add &lt;file&gt;..." to include in what will be committed'], st.untracked.map(p => R('\t' + esc(p))));
      const last = st.staged.length ? '' : st.unstaged.length || un ? 'no changes added to commit (use "git add" and/or "git commit -a")'
        : st.untracked.length ? 'nothing added to commit but untracked files present (use "git add" to track)'
        : h ? 'nothing to commit, working tree clean' : 'nothing to commit (create/copy files and use "git add" to track)';
      if (last) l.push(last);
      while (!raw && l[l.length - 1] === '') l.pop();
      return l;
    }
    function leaving() {                                 // commits that no ref will reach once a detached HEAD moves away
      const h = headSha(); if (S.HEAD.ref || !h) return [];
      const kept = new Set(); [...Object.values(S.heads), ...Object.values(S.remotes), ...Object.values(S.tags).map(peel)].forEach(t => ancestors(t).forEach(c => kept.add(c)));
      const lost = bySeq([...ancestors(h)].filter(c => !kept.has(c)));
      return lost.length ? [`Warning: you are leaving ${plural(lost.length, 'commit')} behind, not connected to`, 'any of your branches:', '', ...lost.map(c => `  ${short(c)} ${esc(subject(c))}`), '', `If you want to keep ${lost.length > 1 ? 'them' : 'it'} by creating a new branch, this may be a good time`, 'to do so with:', '', ` git branch &lt;new-branch-name&gt; ${short(h)}`, ''] : [`Previous HEAD position was ${short(h)} ${esc(subject(h))}`];
    }
    function switchTo(dest, typed) {                            // move HEAD to a branch or a commit and bring index + files along
      const from = headSha(), to = dest.ref ? S.heads[dest.ref] : dest.sha, was = branch() || from, warn = leaving();
      const changed = to && from !== to ? checkoutFiles(filesOf(from), filesOf(to), 'checkout') : [];
      S.prev = was; S.HEAD = dest;
      if (to) S.reflog.unshift({ sha: to, prev: from, msg: `checkout: moving from ${was} to ${dest.ref || typed || to}` });
      out(...warn);
      ex('refs', dest.ref ? `Rewrote ${code('.git/HEAD')} to ${code('ref: refs/heads/' + dest.ref)}. No commit was created or changed.`
        : `Wrote the commit id ${obj(to)} straight into ${code('.git/HEAD')}. This is a "detached HEAD": commits made here belong to no branch.`);
      if (changed.length) { flow('unstage', 'restore'); ex('wd', `Replaced ${list(changed)} in the index and the working directory so both match the snapshot of commit ${obj(to)}.`); }
      else ex('wd', from === to ? 'Both point at the same commit, so the index and working directory needed no changes.' : 'The two snapshots hold the same files, so nothing had to be rewritten.');
    }
    function toBranch(name) {
      if (branch() === name) return out(`Already on '${esc(name)}'`, ...trackLines(name));
      switchTo({ ref: name }); out(`Switched to branch '${esc(name)}'`, ...trackLines(name));
    }
    function newBranch(name, start, force) {
      validName(name);
      if (S.heads[name] && !force) die(`fatal: a branch named '${esc(name)}' already exists`);
      const at = start ? resolve(start) : headSha();
      if (!at) { S.HEAD = { ref: name }; ex('refs', `No commits exist yet, so only ${code('.git/HEAD')} changed: it now names the branch ${code(name)}.`); return out(`Switched to a new branch '${esc(name)}'`); }
      S.heads[name] = at;
      ex('refs', `Created ${code('.git/refs/heads/' + name)}: a tiny file containing the commit id ${obj(at)}.`);
      if (start && S.remotes[start]) { S.upstream[name] = start; out(`branch '${esc(name)}' set up to track '${esc(start)}'.`); }
      switchTo({ ref: name }); out(`Switched to a new branch '${esc(name)}'`);
    }
    function tracked(name) {                             // "git switch feature" when only origin/feature exists
      const rb = Object.keys(S.remotes).find(r => r.split('/').slice(1).join('/') === name); if (!rb) return false;
      S.heads[name] = S.remotes[rb]; S.upstream[name] = rb;
      ex('refs', `No local branch ${code(name)} existed, but ${code(rb)} did. Git created ${code(name)} at the same commit and set it to track ${code(rb)}.`);
      switchTo({ ref: name }); out(`branch '${esc(name)}' set up to track '${esc(rb)}'.`, `Switched to a new branch '${esc(name)}'`);
      return true;
    }
    function restorePaths(specs, o) {                    // copy file versions: HEAD/commit -> index and/or index/commit -> working directory
      if (!specs.length) die('fatal: you must specify path(s) to restore');
      const src = o.source ? filesOf(resolve(o.source)) : o.staged ? filesOf(headSha()) : null;
      const pool = [...new Set([...Object.keys(S.index), ...Object.keys(src || {})])].sort(), done = [];
      for (const spec of specs) {
        const m = pick(spec, pool);
        if (!m.length) die(`error: pathspec '${esc(spec)}' did not match any file(s) known to git`);
        for (const p of m) {
          if (o.staged) { if (src[p]) S.index[p] = src[p]; else delete S.index[p]; }
          if (o.worktree) { const e = src ? src[p] : S.index[p]; if (typeof e === 'string') S.wd[p] = content(e); else if (e === undefined) delete S.wd[p]; }
          done.push(p);
        }
      }
      const from = o.source ? `commit ${obj(resolve(o.source))}` : 'the HEAD commit';
      if (o.staged) { flow('unstage'); ex('index', `Copied ${list(done)} from ${from} back into the index. That undoes ${code('git add')} for ${done.length > 1 ? 'these files' : 'this file'}.`); }
      if (o.worktree) { flow('restore'); ex('wd', `Overwrote ${list(done)} in the working directory with the version from ${src ? from : 'the index'}. The edits that were there had never been stored in Git, so they cannot be recovered.`); }
      else ex('wd', 'The working directory was not touched: your edits are still in the files, just no longer staged.');
    }

    // ---------- git commands ----------
    const git = {};
    git.init = () => {
      if (S.init) return out(`Reinitialized existing Git repository in ${DIR}/.git/`);
      S.init = true; S.HEAD = { ref: 'main' };
      out(`Initialized empty Git repository in ${DIR}/.git/`);
      ex('objects', `Created the hidden ${code('.git')} folder. Everything Git knows lives in it: an object database (empty for now), the refs, and a ${code('HEAD')} file.`);
      ex('refs', `${code('.git/HEAD')} contains ${code('ref: refs/heads/main')}. The branch ${code('main')} does not exist yet: the first commit creates it.`);
      ex('wd', 'Your files were not touched. Nothing is tracked until you add it.');
    };
    git.config = args => {
      const { f, pos } = parse(args, [], '--global --local --list -l --get --unset');
      if (f['--list'] || f['-l']) return Object.keys(S.config).sort().forEach(k => out(`${esc(k)}=${esc(S.config[k])}`));
      const [k, v] = pos; if (!k) die('usage: git config [--global] &lt;name&gt; [&lt;value&gt;]');
      if (f['--unset']) { delete S.config[k]; return; }
      if (v === undefined) { if (S.config[k] === undefined) res.ok = false; else out(esc(S.config[k])); return; }
      S.config[k] = v;
      ex('note', `Saved ${code(k + ' = ' + v)} in Git's configuration.${k.startsWith('user.') ? ' Every commit you create from now on records this identity.' : ''}`);
    };
    git.status = args => {
      const { f } = parse(args, [], '-s --short -b --branch');
      if (!(f['-s'] || f['--short'])) return out(...statusLines());
      const st = status(), x = {}, set = (p, i, ch) => { x[p] = x[p] || [' ', ' ']; x[p][i] = ch; };
      st.staged.forEach(e => set(e.path, 0, G(e.kind === 'new file' ? 'A' : e.kind[0].toUpperCase())));
      st.staged.filter(e => e.kind === 'renamed').forEach(e => { const u = x[e.to]; if (u) { x[e.path][1] = u[1]; delete x[e.to]; } });
      st.unstaged.forEach(e => set(e.path, 1, R(e.kind[0].toUpperCase())));
      st.unmerged.forEach(e => { x[e.path] = [R('U'), R('U')]; });
      Object.keys(x).sort().forEach(p => out(`${x[p][0]}${x[p][1]} ${esc(p)}`));
      st.untracked.forEach(p => out(`${R('??')} ${esc(p)}`));
    };
    git.add = args => {
      const { f, pos } = parse(args, [], '-A --all -u --update -f --force -v');
      const all = f['-A'] || f['--all'] || f['-u'] || f['--update'], force = f['-f'] || f['--force'];
      if (!pos.length && !all) die("Nothing specified, nothing added.\nhint: Maybe you wanted to say 'git add .'?");
      const pool = [...new Set([...Object.keys(S.wd), ...Object.keys(S.index)])].sort(), hit = new Set();
      for (const spec of pos.length ? pos : ['.']) {
        const m = pick(spec, pool);
        if (!m.length) die(`fatal: pathspec '${esc(spec)}' did not match any files`);
        if (m.length === 1 && m[0] === spec && !(spec in S.index) && ignored(spec) && !force) die(`The following paths are ignored by one of your .gitignore files:\n${esc(spec)}\nhint: Use -f if you really want to add them.`);
        m.forEach(p => hit.add(p));
      }
      const made = [], reused = [], gone = [];
      for (const p of hit) {
        const known = p in S.index;
        if (!known && (f['-u'] || f['--update'] || (ignored(p) && !force))) continue;
        if (p in S.wd) {
          const n = res.created.length, sha = writeBlob(S.wd[p]);
          if (S.index[p] === sha) continue;
          S.index[p] = sha; (res.created.length > n ? made : reused).push(`${code(p)} → blob ${obj(sha)}`);
        } else { delete S.index[p]; gone.push(p); }
      }
      flow('add');
      if (made.length) ex('objects', `Hashed the content and stored it in ${code('.git/objects')} as ${made.length > 1 ? 'new blobs' : 'a new blob'}: ${made.join(', ')}. A blob is only content: no file name, no date.`);
      if (reused.length) ex('objects', `No new object needed for ${reused.join(', ')}: a blob with exactly this content already existed, and the same content always gives the same id.`);
      if (made.length || reused.length) ex('index', 'Updated the index so these paths point at those blobs. The index is the draft of your next commit.');
      if (gone.length) ex('index', `Removed ${list(gone)} from the index: the deletion is now staged.`);
      if (!made.length && !reused.length && !gone.length) ex('note', 'Nothing changed: the index already matched these files.');
      else ex('note', 'No commit was made. History and branches are exactly as before.');
    };
    git.commit = args => {
      args = args.flatMap(a => (/^-[a-z]{2,}$/.test(a) ? a.slice(1).split('').map(c => '-' + c) : [a]));
      const { f } = parse(args, ['-m', '--message'], '-a --all --amend --no-edit --allow-empty -q');
      const amend = f['--amend'], op = S.op, head = headSha(), merging = !!op && op.kind === 'merge';
      if (unmerged().length) die(unmerged().map(p => `U\t${esc(p)}\n`).join('') + UNMERGED('Committing') + '\nfatal: Exiting because of an unresolved conflict.');
      if (amend && !head) die('fatal: You have nothing to amend.');
      if (amend && op) die(`fatal: You are in the middle of a ${op.kind} -- cannot amend.`);
      if (f['-a'] || f['--all']) { for (const p of Object.keys(S.index)) { if (p in S.wd) S.index[p] = writeBlob(S.wd[p]); else delete S.index[p]; } flow('add'); }
      if (!amend && !op && !f['--allow-empty'] && eq(idx(), filesOf(head))) { res.ok = false; return out(...statusLines()); }
      let msg = (f['-m'] || f['--message'] || []).join('\n\n');
      if (!msg) msg = amend ? S.objects[head].message : op && op.msg ? op.msg : die('error: no commit message given.\nsim: there is no text editor here, so pass the message: git commit -m "Describe the change"');
      const tree = writeTree(idx()), parents = amend ? S.objects[head].parents : merging ? [head, op.theirs] : head ? [head] : [];
      const sha = writeCommit({ tree, parents, message: msg, author: amend ? S.objects[head].author : op && op.author ? op.author : undefined });
      const b = branch();
      moveHead(sha, `commit${amend ? ' (amend)' : merging ? ' (merge)' : head ? '' : ' (initial)'}: ${subject(sha)}`);
      out(`[${b ? esc(b) : 'detached HEAD'}${head ? '' : ' (root-commit)'} ${short(sha)}] ${esc(subject(sha))}`, ...(amend || (op && op.kind === 'cherry-pick') ? [` Date: ${fmtDate(S.objects[sha].author)}`] : []), ...(merging ? [] : summary(changes(filesOf(parents[0]), filesOf(sha)))));
      if (op && op.kind !== 'rebase') S.op = null;
      flow('commit');
      ex('objects', `Built the tree ${obj(tree)} from the index: one entry per file, each pointing at a blob. Sub-folders become trees of their own.`);
      ex('objects', `Wrote the commit ${obj(sha)}. It points at that tree, ${parents.length ? `at its parent${parents.length > 1 ? 's' : ''} ${parents.map(obj).join(' and ')}` : 'has no parent because it is the first commit'}, and records author, date and message.`);
      ex('refs', b ? `Moved the branch ${code(b)} ${head ? `from ${obj(head)} ` : ''}to ${obj(sha)}. ${code('HEAD')} points at ${code(b)}, so it follows.` : `HEAD is detached, so only ${code('HEAD')} moved to ${obj(sha)}. No branch points at this commit.`);
      if (amend) ex('note', `The old commit ${obj(head)} was not edited, because objects never change. A new commit took its place and the old one is now unreachable, kept only by the reflog.`);
      else if (merging) ex('note', 'This is a merge commit: two parents, one snapshot that combines both lines of work.');
      else ex('note', 'The working directory and the index were not changed: they already matched what was committed.');
    };
    git.log = args => {
      let n = Infinity;
      args = args.filter(a => { const m = a.match(/^-n?(\d+)$/); if (m) n = +m[1]; return !m; });
      const { f, pos } = parse(args, ['-n', '--max-count'], '--oneline --all --graph --decorate');
      if (f['-n'] || f['--max-count']) n = +(f['-n'] || f['--max-count'])[0];
      const set = new Set(), reach = t => ancestors(t).forEach(c => set.add(c));
      if (f['--all']) [headSha(), ...Object.values(S.heads), ...Object.values(S.remotes), ...Object.values(S.tags).map(peel)].filter(Boolean).forEach(reach);
      for (const a of pos) { const r = a.split('..'); if (r.length === 2) { const no = ancestors(resolve(r[0] || 'HEAD')); ancestors(resolve(r[1] || 'HEAD')).forEach(c => { if (!no.has(c)) set.add(c); }); } else reach(resolve(a)); }
      if (!pos.length && !f['--all']) { if (!headSha()) die(`fatal: your current branch '${esc(branch())}' does not have any commits yet`); reach(headSha()); }
      const dec = decorations();
      bySeq(set).slice(0, n).forEach((c, k) => {
        const o = S.objects[c];
        if (f['--oneline']) return out(`${Y(short(c))}${dec(c)} ${esc(subject(c))}`);
        out(...(k ? [''] : []), `${Y('commit ' + c)}${dec(c)}`, ...(o.parents.length > 1 ? [`Merge: ${o.parents.map(short).join(' ')}`] : []), `Author: ${esc(o.author.name)} &lt;${esc(o.author.email)}&gt;`, `Date:   ${fmtDate(o.author)}`, '', ...lines(o.message).map(l => '    ' + esc(l)));
      });
      if (f['--graph']) out(D('sim: the graph is drawn in the "Local repository" panel above.'));
    };
    function diffOut(paths, A, Z) {                      // A(p), Z(p) give the old and new text of a path, or undefined
      const moved = {};
      for (const d of paths.filter(p => A(p) !== undefined && Z(p) === undefined)) {
        const to = paths.find(p => A(p) === undefined && Z(p) === A(d) && !Object.values(moved).includes(p));
        if (to) { moved[d] = to; out(B(`diff --git a/${esc(d)} b/${esc(to)}`), B('similarity index 100%'), B(`rename from ${esc(d)}`), B(`rename to ${esc(to)}`)); }
      }
      for (const p of paths) {
        if (moved[p] || Object.values(moved).includes(p)) continue;
        if (typeof S.index[p] === 'object') { out(`* Unmerged path ${esc(p)}`); continue; }
        const a = A(p), z = Z(p); if (a === z) continue;
        out(B(`diff --git a/${esc(p)} b/${esc(p)}`), ...(a === undefined ? [B('new file mode 100644')] : z === undefined ? [B('deleted file mode 100644')] : []),
          B(`index ${a === undefined ? '0000000' : short(blobSha(a))}..${z === undefined ? '0000000' : short(blobSha(z))}${a !== undefined && z !== undefined ? ' 100644' : ''}`),
          B(`--- ${a === undefined ? '/dev/null' : 'a/' + esc(p)}`), B(`+++ ${z === undefined ? '/dev/null' : 'b/' + esc(p)}`), ...unified(a || '', z || ''));
      }
    }
    const textOf = files => p => (files[p] ? content(files[p]) : undefined);
    git.diff = args => {
      const { f, pos } = parse(args, [], '--staged --cached');
      const revs = [], only = [];
      pos.forEach((a, i) => { const r = a.split(/\.{2,3}/); if ((f['--'] === undefined || i < f['--']) && r.every(tryResolve)) revs.push(...r.map(resolve)); else only.push(a); });
      const wd = p => (p in S.index ? S.wd[p] : undefined), staged = f['--staged'] || f['--cached'];
      const from = revs.length ? filesOf(revs[0]) : staged ? filesOf(headSha()) : idx(), to = revs.length > 1 ? filesOf(revs[1]) : staged ? idx() : null;
      let paths = [...new Set([...Object.keys(from), ...Object.keys(to || S.index)])].sort();
      if (only.length) paths = paths.filter(p => only.some(s => pick(s, [p]).length));
      diffOut(paths, textOf(from), to ? textOf(to) : wd);
    };
    git.branch = args => {
      const { f, pos } = parse(args, ['-u', '--set-upstream-to'], '-a --all -r --remotes -v -vv -d -D --delete -m -M --move -f --force --list --show-current');
      const b = branch(), h = headSha();
      if (f['--show-current']) return out(esc(b || ''));
      const up = (f['-u'] || f['--set-upstream-to'] || [])[0];
      if (up) { const n = pos[0] || b; if (!S.remotes[up]) die(`fatal: the requested upstream branch '${esc(up)}' does not exist`); S.upstream[n] = up; return out(`branch '${esc(n)}' set up to track '${esc(up)}'.`); }
      if (f['-d'] || f['-D'] || f['--delete']) {
        if (!pos.length) die('fatal: branch name required');
        for (const n of pos) {
          const at = S.heads[n], u = S.remotes[S.upstream[n]];
          if (!at) die(`error: branch '${esc(n)}' not found`);
          if (n === b) die(`error: cannot delete branch '${esc(n)}' used by worktree at '${DIR}'`);
          if (!f['-D'] && !isAnc(at, h) && !(u && isAnc(at, u))) die(`error: the branch '${esc(n)}' is not fully merged\nhint: If you are sure you want to delete it, run 'git branch -D ${esc(n)}'`);
          delete S.heads[n]; delete S.upstream[n];
          out(`Deleted branch ${esc(n)} (was ${short(at)}).`);
          ex('refs', `Deleted the file ${code('.git/refs/heads/' + n)}. Only the pointer is gone: commit ${obj(at)} is still in the object database${isAnc(at, h) ? `, and still part of the history of ${code(b || 'HEAD')}` : ', now reachable only through the reflog'}.`);
        }
        return;
      }
      if (f['-m'] || f['-M'] || f['--move']) {
        const [old, name] = pos.length > 1 ? pos : [b, pos[0]];
        if (!name) die('fatal: branch name required');
        validName(name);
        if (S.heads[name] && name !== old && !f['-M']) die(`fatal: a branch named '${esc(name)}' already exists`);
        if (S.heads[old]) { const at = S.heads[old]; delete S.heads[old]; S.heads[name] = at; }
        if (S.upstream[old]) { S.upstream[name] = S.upstream[old]; delete S.upstream[old]; }
        if (b === old) S.HEAD = { ref: name };
        return ex('refs', `Renamed ${code('.git/refs/heads/' + old)} to ${code('.git/refs/heads/' + name)}. No commit changed.`);
      }
      if (pos.length) {
        const [name, start] = pos; validName(name);
        if (S.heads[name] && !f['-f'] && !f['--force']) die(`fatal: a branch named '${esc(name)}' already exists`);
        const at = start ? resolve(start) : h || die(`fatal: not a valid object name: '${esc(b)}'`);
        S.heads[name] = at;
        if (start && S.remotes[start]) { S.upstream[name] = start; out(`branch '${esc(name)}' set up to track '${esc(start)}'.`); }
        ex('refs', `Created ${code('.git/refs/heads/' + name)}: a tiny file containing the commit id ${obj(at)}. That is all a branch is.`);
        return ex('note', `You are still on ${code(b || 'a detached HEAD')}: ${code('git branch')} creates the pointer but does not move HEAD. No files and no commits changed.`);
      }
      const v = f['-v'] || f['-vv'], w = Math.max(0, ...Object.keys(S.heads).map(n => n.length));
      const trk = n => { const t = f['-vv'] && tracking(n), d = t ? [t.ahead ? `ahead ${t.ahead}` : '', t.behind ? `behind ${t.behind}` : ''].filter(Boolean).join(', ') : ''; return t ? `[${C(esc(t.up))}${d ? ': ' + d : ''}] ` : ''; };
      const more = n => (v ? ` ${short(S.heads[n])} ${trk(n)}${esc(subject(S.heads[n]))}` : '');
      if (!f['-r'] && !f['--remotes']) {
        if (!b && h) out(`* ${G(`(HEAD detached at ${short(h)})`)}`);
        Object.keys(S.heads).sort().forEach(n => out(`${n === b ? '* ' + G(esc(v ? n.padEnd(w) : n)) : '  ' + esc(v ? n.padEnd(w) : n)}${more(n)}`));
      }
      if (f['-a'] || f['--all'] || f['-r'] || f['--remotes']) Object.keys(S.remotes).sort().forEach(n => out(`  ${R((f['-a'] || f['--all'] ? 'remotes/' : '') + esc(n))}`));
    };
    git.switch = args => {
      const { f, pos } = parse(args, ['-c', '-C', '--create'], '--detach -d');
      const create = f['-c'] || f['-C'] || f['--create'];
      if (create) return newBranch(create[0], pos[0], !!f['-C']);
      let name = pos[0]; if (!name) die('fatal: missing branch or commit argument');
      if (name === '-') name = S.prev || die('fatal: invalid reference: @{-1}');
      if (f['--detach'] || f['-d'] || (pos[0] === '-' && !S.heads[name])) { const sha = resolve(name); switchTo({ sha }, name); return out(`HEAD is now at ${short(sha)} ${esc(subject(sha))}`); }
      if (S.heads[name]) return toBranch(name);
      if (!headSha() && branch()) die(`fatal: invalid reference: ${esc(name)}`);
      if (tracked(name)) return;
      if (tryResolve(name)) die(`fatal: a branch is expected, got commit '${esc(name)}'\nhint: If you want to detach HEAD at the commit, try again with the --detach option.`);
      die(`fatal: invalid reference: ${esc(name)}`);
    };
    git.checkout = args => {
      const { f, pos } = parse(args, ['-b', '-B'], '--detach');
      if (f['-b'] || f['-B']) return newBranch((f['-b'] || f['-B'])[0], pos[0], !!f['-B']);
      if (f['--'] !== undefined) { const rev = f['--'] > 0 ? pos[0] : null; return restorePaths(pos.slice(f['--']), { source: rev, staged: !!rev, worktree: true }); }
      let name = pos[0]; if (!name) die('fatal: you must specify a branch, a commit or a path');
      if (name === '-') name = S.prev || die('fatal: invalid reference: @{-1}');
      if (S.heads[name] && !f['--detach']) return toBranch(name);
      const sha = tryResolve(name);
      if (sha && pos.length === 1) {
        switchTo({ sha }, name);
        return out(`Note: switching to '${esc(name)}'.`, '', "You are in 'detached HEAD' state. You can look around, make experimental", 'changes and commit them, and you can discard any commits you make in this', 'state without impacting any branches by switching back to a branch.', '', 'If you want to create a new branch to retain commits you create, you may', 'do so (now or later) by using -c with the switch command. Example:', '', '  git switch -c &lt;new-branch-name&gt;', '', 'Or undo this operation with:', '', '  git switch -', '', 'Turn off this advice by setting config variable advice.detachedHead to false', '', `HEAD is now at ${short(sha)} ${esc(subject(sha))}`);
      }
      if (pos.length === 1 && !pick(name, Object.keys(S.index)).length && tracked(name)) return;
      restorePaths(pos, { worktree: true });
    };
    git.restore = args => {
      const { f, pos } = parse(args, ['-s', '--source'], '--staged -S --worktree -W');
      const staged = !!(f['--staged'] || f['-S']);
      restorePaths(pos, { source: (f['-s'] || f['--source'] || [])[0], staged, worktree: !staged || !!(f['--worktree'] || f['-W']) });
    };
    git.reset = args => {
      const { f, pos } = parse(args, [], '--soft --mixed --hard -q');
      const mode = f['--soft'] ? 'soft' : f['--hard'] ? 'hard' : 'mixed', h = headSha(), b = branch();
      let rev = 'HEAD', paths = pos;
      if (f['--'] !== undefined) { if (f['--'] > 0) rev = pos[0]; paths = pos.slice(f['--']); }
      else if (pos.length && (tryResolve(pos[0]) || !pick(pos[0], Object.keys(S.index)).length)) { rev = pos[0]; paths = pos.slice(1); }
      if (paths.length) {
        if (f['--soft'] || f['--hard']) die(`fatal: Cannot do ${mode} reset with paths.`);
        restorePaths(paths, { source: rev === 'HEAD' ? null : rev, staged: true });
        const un = status().unstaged; if (un.length) out('Unstaged changes after reset:', ...un.map(x => `${x.kind[0].toUpperCase()}\t${esc(x.path)}`));
        return;
      }
      const to = resolve(rev), files = filesOf(to);
      if (mode === 'soft' && unmerged().length) die('fatal: Cannot do a soft reset in the middle of a merge.');
      if (S.op && S.op.kind !== 'rebase') S.op = null;
      if (mode === 'hard') hardTo(files); else if (mode === 'mixed') S.index = { ...files };
      S.orig = h; moveHead(to, `reset: moving to ${rev}`);
      if (mode === 'hard') out(`HEAD is now at ${short(to)} ${esc(subject(to))}`);
      else if (mode === 'mixed') { const un = status().unstaged; if (un.length) out('Unstaged changes after reset:', ...un.map(x => `${x.kind[0].toUpperCase()}\t${esc(x.path)}`)); }
      const dropped = [...ancestors(h)].filter(c => !ancestors(to).has(c)).length, what = b ? `the branch ${code(b)}` : 'the detached HEAD';
      ex('refs', h === to ? `${b ? code(b) : 'HEAD'} already pointed at ${obj(to)}, so no ref moved.` : `Moved ${what} from ${obj(h)} to ${obj(to)}.${dropped ? ` ${plural(dropped, 'commit')} dropped off the branch but ${dropped > 1 ? 'are' : 'is'} still in ${code('.git/objects')}: ${code('git reflog')} shows the way back.` : ''}`);
      if (mode === 'soft') ex('index', `${code('--soft')} stops there. The index still holds the old snapshot, so the difference shows up as staged changes.`);
      if (mode === 'mixed') { flow('unstage'); ex('index', `${code('--mixed')} (the default) also reset the index to the snapshot of ${obj(to)}.`); ex('wd', 'The working directory was not touched, so the difference shows up as unstaged changes.'); }
      if (mode === 'hard') { flow('unstage', 'restore'); ex('index', `${code('--hard')} reset the index to the snapshot of ${obj(to)}.`); ex('wd', 'It also overwrote every tracked file in the working directory with that snapshot. Uncommitted edits to tracked files are gone for good.'); }
    };
    git.rm = args => {
      const { f, pos } = parse(args, [], '--cached -f --force -r -q');
      if (!pos.length) die('usage: git rm [--cached] [-f] [-r] &lt;file&gt;...');
      const head = filesOf(headSha()), hit = [];
      for (const spec of pos) {
        const m = pick(spec, Object.keys(S.index)).filter(p => f['-r'] || p === spec);
        if (!m.length) die(`fatal: pathspec '${esc(spec)}' did not match any files`);
        hit.push(...m);
      }
      const mod = hit.filter(p => typeof S.index[p] === 'string' && (S.index[p] !== head[p] || (p in S.wd && blobSha(S.wd[p]) !== S.index[p])));
      if (mod.length && !f['--cached'] && !f['-f'] && !f['--force']) die(`error: the following file${mod.length > 1 ? 's have' : ' has'} local modifications:\n${mod.map(p => '    ' + esc(p)).join('\n')}\n(use --cached to keep the file, or -f to force removal)`);
      hit.sort().forEach(p => { delete S.index[p]; if (!f['--cached']) delete S.wd[p]; out(`rm '${esc(p)}'`); });
      ex('index', `Removed ${list(hit)} from the index, so the next commit will no longer contain ${hit.length > 1 ? 'them' : 'it'}.`);
      ex('wd', f['--cached'] ? 'The file stays in the working directory. Git now sees it as untracked.' : 'Deleted the file from the working directory too.');
      ex('note', 'Earlier commits still contain the file: their trees and blobs are untouched.');
    };
    git.mv = args => {
      const { pos } = parse(args, [], '-f'), [a, b] = pos;
      if (!a || !b) die('usage: git mv &lt;source&gt; &lt;destination&gt;');
      if (typeof S.index[a] !== 'string') die(`fatal: not under version control, source=${esc(a)}, destination=${esc(b)}`);
      if (b in S.wd) die(`fatal: destination exists, source=${esc(a)}, destination=${esc(b)}`);
      S.index[b] = S.index[a]; delete S.index[a];
      if (a in S.wd) { S.wd[b] = S.wd[a]; delete S.wd[a]; }
      ex('index', `Renamed the file and updated the index: ${code(b)} now points at the same blob ${obj(S.index[b])} that ${code(a)} did.`);
      ex('note', 'Git stores no "rename" record. It notices renames later by seeing the same content under a new path.');
    };
    git.tag = args => {
      const { f, pos } = parse(args, ['-m', '--message'], '-a --annotate -d --delete -l --list -f --force');
      if (f['-d'] || f['--delete']) return pos.forEach(n => { if (!S.tags[n]) die(`error: tag '${esc(n)}' not found.`); out(`Deleted tag '${esc(n)}' (was ${short(S.tags[n])})`); delete S.tags[n]; });
      if (!pos.length) return Object.keys(S.tags).sort().forEach(t => out(esc(t)));
      const [name, rev] = pos; validName(name, 'tag');
      if (S.tags[name] && !f['-f'] && !f['--force']) die(`fatal: tag '${esc(name)}' already exists`);
      const at = rev ? resolve(rev) : headSha() || die("fatal: Failed to resolve 'HEAD' as a valid ref."), msg = (f['-m'] || f['--message'] || []).join('\n\n');
      if ((f['-a'] || f['--annotate']) && !msg) die('sim: there is no text editor here, so pass the message: git tag -a v1.0 -m "Release 1.0"');
      if (msg) {
        const t = writeTag(name, at, msg); S.tags[name] = t;
        ex('objects', `Wrote a tag object ${obj(t)}, the fourth object type. It stores the tagger, date and message, and points at commit ${obj(at)}.`);
        ex('refs', `Created ${code('.git/refs/tags/' + name)} containing the id of that tag object.`);
      } else { S.tags[name] = at; ex('refs', `Created ${code('.git/refs/tags/' + name)} containing ${obj(at)}. A lightweight tag is like a branch that never moves.`); }
    };

    // ---------- merge, rebase, cherry-pick, revert ----------
    const UNMERGED = doing => `error: ${doing} is not possible because you have unmerged files.\nhint: Fix them up in the work tree, and then use 'git add/rm &lt;file&gt;'\nhint: as appropriate to mark resolution and make a commit.`;
    function conflictOut(m) {
      m.auto.forEach(p => out(`Auto-merging ${esc(p)}`));
      m.conflicts.forEach(c => {
        const gone = esc(c.ours ? m.lt : m.lo), kept = esc(c.ours ? m.lo : m.lt);
        if (c.label !== 'modify/delete') out(`Auto-merging ${esc(c.path)}`);
        out(`CONFLICT (${c.label}): ${c.label === 'modify/delete' ? `${esc(c.path)} deleted in ${gone} and modified in ${kept}.  Version ${kept} of ${esc(c.path)} left in tree.` : `Merge conflict in ${esc(c.path)}`}`);
      });
    }
    function conflictEx(m, finish) {
      ex('index', `Could not combine ${list(m.conflicts.map(c => c.path))}: both sides changed the same lines. For each conflicted file the index now holds up to three versions (base, ours, theirs) instead of one.`);
      ex('wd', `Wrote both versions into the file, between ${code('<<<<<<<')}, ${code('=======')} and ${code('>>>>>>>')} markers. Edit the file to what it should be, ${code('git add')} it, then ${finish}.`);
    }
    function needClean(what) {
      const st = status(); if (!st.staged.length && !st.unstaged.length && !st.unmerged.length) return;
      die(what === 'rebase' ? `error: cannot rebase: ${st.unstaged.length ? 'You have unstaged changes' : 'Your index contains uncommitted changes'}.\nerror: Please commit or stash them.`
        : `error: your local changes would be overwritten by ${what}.\nhint: commit your changes or stash them to proceed.\nfatal: ${what} failed`);
    }
    function mergeInto(theirs, name, f, verb) {          // shared by git merge and git pull
      const h = headSha(), b = branch(), base = mergeBase(h, theirs), tag = verb === 'merge' ? `merge ${name}` : verb;
      if (base === theirs) { out('Already up to date.'); return ex('note', `Commit ${obj(theirs)} is already part of the current history, so there is nothing to merge.`); }
      if (base === h && !f['--no-ff']) {
        const ch = changes(filesOf(h), filesOf(theirs));
        checkoutFiles(filesOf(h), filesOf(theirs), 'merge');
        S.orig = h; moveHead(theirs, `${tag}: Fast-forward`);
        out(`Updating ${short(h)}..${short(theirs)}`, 'Fast-forward', ...summary(ch, true));
        flow('unstage', 'restore');
        ex('note', `${code(b || 'HEAD')} has no commits of its own since the two lines split: ${obj(h)} is an ancestor of ${obj(theirs)}.`);
        ex('refs', `So Git only slid ${code(b || 'HEAD')} forward from ${obj(h)} to ${obj(theirs)}. This is a fast-forward: no new commit is needed.`);
        return ex('wd', `Updated the index and working directory to the snapshot of ${obj(theirs)}.`);
      }
      if (f['--ff-only']) die("hint: Diverging branches can't be fast-forwarded, you need to either:\nhint:\nhint:   git merge --no-ff\nhint:\nhint: or:\nhint:\nhint:   git rebase\nfatal: Not possible to fast-forward, aborting.");
      if (!base) die('fatal: refusing to merge unrelated histories');
      const label = S.remotes[name] ? `remote-tracking branch '${name}'` : S.heads[name] ? `branch '${name}'` : S.tags[name] ? `tag '${name}'` : `commit '${name}'`;
      const msg = (f['-m'] || [])[0] || `Merge ${label}${b && b !== 'main' && b !== 'master' ? ` into ${b}` : ''}`;
      const ours = filesOf(h), m = mergeTrees(filesOf(base), ours, filesOf(theirs), 'HEAD', name);
      applyMerge(m, ours, 'merge');
      S.orig = h; flow('unstage', 'restore');
      ex('note', `Both sides have commits the other lacks. Their common ancestor, the merge base, is ${obj(base)}.`);
      ex('index', `Compared base → ours and base → theirs file by file${m.auto.length ? `, and combined the edits inside ${list(m.auto)} line by line` : ''}. A change made on only one side is simply taken.`);
      if (m.conflicts.length) {
        S.op = { kind: 'merge', theirs, name, msg };
        conflictOut(m); out('Automatic merge failed; fix conflicts and then commit the result.');
        conflictEx(m, `${code('git commit')} to finish the merge`);
        res.ok = false; return;
      }
      const tree = writeTree(idx()), sha = writeCommit({ tree, parents: [h, theirs], message: msg });
      moveHead(sha, `${tag}: Merge made by the 'ort' strategy.`);
      m.auto.forEach(p => out(`Auto-merging ${esc(p)}`));
      out("Merge made by the 'ort' strategy.", ...summary(changes(ours, filesOf(sha)), true));
      ex('objects', `Wrote the combined snapshot as tree ${obj(tree)} and the merge commit ${obj(sha)}, which has two parents: ${obj(h)} and ${obj(theirs)}.`);
      ex('refs', `Moved ${code(b || 'HEAD')} to ${obj(sha)}.${S.heads[name] ? ` The branch ${code(name)} did not move.` : ''}`);
    }
    git.merge = args => {
      const { f, pos } = parse(args, ['-m'], '--no-ff --ff-only --ff --abort --continue --no-edit');
      const h = headSha(), b = branch(), op = S.op;
      if (f['--abort']) {
        if (!op || op.kind !== 'merge') die('fatal: There is no merge to abort (MERGE_HEAD missing).');
        hardTo(filesOf(h)); S.op = null; flow('unstage', 'restore');
        return ex('wd', `Threw away the half-finished merge: the index and working directory are back at commit ${obj(h)}. No ref moved.`);
      }
      if (f['--continue']) { if (!op || op.kind !== 'merge') die('fatal: There is no merge in progress (MERGE_HEAD missing).'); return git.commit([]); }
      if (op) die(op.kind === 'merge' ? 'fatal: You have not concluded your merge (MERGE_HEAD exists).\nPlease, commit your changes before you merge.' : `fatal: You are in the middle of a ${op.kind}. Finish or abort it first.`);
      const name = pos[0] || S.upstream[b] || die('fatal: No commit specified and merge.defaultToUpstream not set.');
      const theirs = tryResolve(name) || die(`merge: ${esc(name)} - not something we can merge`);
      if (!h) { checkoutFiles({}, filesOf(theirs), 'merge'); S.heads[b] = theirs; S.reflog.unshift({ sha: theirs, prev: null, msg: `merge ${name}: Fast-forward` }); return ex('refs', `The branch ${code(b)} had no commits, so it was simply created at ${obj(theirs)}.`); }
      mergeInto(theirs, name, f, 'merge');
    };
    function pickCommit(c, kind) {                       // replay one commit (or its opposite) on top of HEAD
      const o = S.objects[c], h = headSha(), ours = filesOf(h), rev = kind === 'revert', name = `${short(c)} (${subject(c)})`;
      const m = mergeTrees(filesOf(rev ? c : o.parents[0]), ours, filesOf(rev ? o.parents[0] : c), 'HEAD', rev ? `parent of ${name}` : name);
      applyMerge(m, ours, 'merge'); flow('unstage', 'restore');
      const msg = rev ? `Revert "${subject(c)}"\n\nThis reverts commit ${c}.\n` : o.message;
      if (m.conflicts.length) { conflictOut(m); return { conflict: m, msg }; }
      if (eq(idx(), ours)) return { empty: true };
      const sha = writeCommit({ tree: writeTree(idx()), parents: [h], message: msg, author: rev ? undefined : o.author });
      moveHead(sha, `${kind === 'rebase' ? 'rebase (pick)' : kind}: ${subject(sha)}`);
      return { sha };
    }
    function rebaseRun() {
      const op = S.op;
      while (op.todo.length) {
        const c = op.todo[0], r = pickCommit(c, 'rebase');
        if (r.conflict) {
          Object.assign(op, { current: c, msg: S.objects[c].message, author: S.objects[c].author });
          out(`error: could not apply ${short(c)}... ${esc(subject(c))}`, 'hint: Resolve all conflicts manually, mark them as resolved with', 'hint: "git add/rm &lt;conflicted_files&gt;", then run "git rebase --continue".', 'hint: You can instead skip this commit: run "git rebase --skip".', 'hint: To abort and get back to the state before "git rebase", run "git rebase --abort".', 'hint: Disable this message with "git config advice.mergeConflict false"', `Could not apply ${short(c)}... ${esc(subject(c))}`);
          ex('note', `Stopped while replaying commit ${obj(c)} (${op.done + 1} of ${op.total}). HEAD is detached in the middle of the rebase.`);
          conflictEx(r.conflict, `run ${code('git rebase --continue')}`);
          res.ok = false; return;
        }
        op.todo.shift(); op.done++;
        if (r.sha) op.made.push([c, r.sha]);
      }
      const tip = headSha();
      S.heads[op.branch] = tip; S.HEAD = { ref: op.branch }; S.op = null;
      S.reflog.unshift({ sha: tip, prev: tip, msg: `rebase (finish): returning to refs/heads/${op.branch}` });
      out(`Successfully rebased and updated refs/heads/${esc(op.branch)}.`);
      ex('objects', op.made.length ? `Replayed ${plural(op.made.length, 'commit')} one at a time on top of ${obj(op.onto)}. Every replay is a brand-new commit with a new id, because its parent changed: ${op.made.map(([a, z]) => `${obj(a)} → ${obj(z)}`).join(', ')}.` : 'Every change was already present upstream, so no commit had to be replayed.');
      ex('refs', `Moved ${code(op.branch)} from ${obj(op.orig)} to ${obj(tip)} and attached HEAD to it again.`);
      ex('note', 'The original commits were neither deleted nor edited. They are unreachable now, and only the reflog still points at them. This is why you should not rebase commits that other people already have.');
    }
    git.rebase = args => {
      const { f, pos } = parse(args, [], '--continue --abort --skip');
      const op = S.op && S.op.kind === 'rebase' ? S.op : null, h = headSha(), b = branch();
      if (f['--continue'] || f['--abort'] || f['--skip']) {
        if (!op) die('fatal: No rebase in progress?');
        if (f['--abort']) {
          hardTo(filesOf(op.orig)); S.HEAD = { ref: op.branch }; S.op = null; flow('unstage', 'restore');
          S.reflog.unshift({ sha: op.orig, prev: h, msg: `rebase (abort): returning to refs/heads/${op.branch}` });
          return ex('refs', `Cancelled the rebase: HEAD is attached to ${code(op.branch)} again, which never moved from ${obj(op.orig)}, and the files match it.`);
        }
        if (f['--skip']) hardTo(filesOf(h));
        else {
          if (unmerged().length) die(unmerged().map(p => `${esc(p)}: needs merge\n`).join('') + 'You must edit all merge conflicts and then\nmark them as resolved using git add');
          if (!eq(idx(), filesOf(h))) {
            const sha = writeCommit({ tree: writeTree(idx()), parents: [h], message: op.msg, author: op.author });
            moveHead(sha, `rebase (continue): ${subject(sha)}`); op.made.push([op.current, sha]);
            out(`[detached HEAD ${short(sha)}] ${esc(subject(sha))}`, ...summary(changes(filesOf(h), filesOf(sha))));
          }
        }
        op.todo.shift(); op.done++;
        return rebaseRun();
      }
      if (S.op) die(`fatal: You are in the middle of a ${S.op.kind}. Finish or abort it first.`);
      if (!b) die('sim: rebasing a detached HEAD is not simulated here. Switch to a branch first.');
      if (pos.length > 1) die('sim: "git rebase &lt;upstream&gt; &lt;branch&gt;" is not simulated. Switch to the branch, then run git rebase &lt;upstream&gt;.');
      const upName = pos[0] || S.upstream[b] || die('fatal: There is no tracking information for the current branch.\nPlease specify which branch you want to rebase against.');
      const up = resolve(upName);
      needClean('rebase');
      if (isAnc(up, h)) { out(`Current branch ${esc(b)} is up to date.`); return ex('note', `${code(b)} already contains ${obj(up)}, so there is nothing to replay.`); }
      S.orig = h; flow('unstage', 'restore');
      if (isAnc(h, up)) {
        checkoutFiles(filesOf(h), filesOf(up), 'checkout'); moveHead(up, `rebase (finish): refs/heads/${b} onto ${up}`);
        out(`Successfully rebased and updated refs/heads/${esc(b)}.`);
        return ex('refs', `${code(b)} had no commits of its own, so there was nothing to replay: Git moved it forward to ${obj(up)}.`);
      }
      const skip = ancestors(up), todo = bySeq([...ancestors(h)].filter(c => !skip.has(c) && S.objects[c].parents.length < 2)).reverse();
      checkoutFiles(filesOf(h), filesOf(up), 'checkout');
      S.HEAD = { sha: up }; S.reflog.unshift({ sha: up, prev: h, msg: `rebase (start): checkout ${upName}` });
      S.op = { kind: 'rebase', branch: b, orig: h, onto: up, todo, all: todo.slice(), done: 0, total: todo.length, made: [] };
      ex('note', `Found the commits that are on ${code(b)} but not on ${code(upName)}: ${todo.map(obj).join(', ')}. Then detached HEAD at ${obj(up)} to rebuild them there.`);
      rebaseRun();
    };
    const sequencer = kind => args => {
      const { f, pos } = parse(args, [], '--continue --abort --skip --no-edit -x');
      const op = S.op && (S.op.kind === 'cherry-pick' || S.op.kind === 'revert') ? S.op : null;
      if (f['--abort'] || f['--continue'] || f['--skip']) {
        if (!op) die(`error: no cherry-pick or revert in progress\nfatal: ${kind} failed`);
        if (f['--continue']) return git.commit([]);
        hardTo(filesOf(headSha())); S.op = null; flow('unstage', 'restore');
        return ex('wd', `${f['--skip'] ? 'Skipped' : 'Cancelled'} the ${op.kind}: the index and working directory are back at commit ${obj(headSha())}.`);
      }
      if (unmerged().length) die(`${UNMERGED(kind === 'revert' ? 'Reverting' : 'Cherry-picking')}\nfatal: ${kind} failed`);
      if (S.op) die(`fatal: You are in the middle of a ${S.op.kind}. Finish or abort it first.`);
      if (!pos.length) die(`usage: git ${kind} &lt;commit&gt;...`);
      needClean(kind);
      for (const rev of pos) {
        const c = tryResolve(rev) || die(`fatal: bad revision '${esc(rev)}'`), h = headSha(), b = branch();
        if (S.objects[c].parents.length > 1) die(`error: commit ${c} is a merge but no -m option was given.\nfatal: ${kind} failed`);
        const r = pickCommit(c, kind);
        if (r.conflict) {
          S.op = { kind, current: c, msg: r.msg, author: kind === 'revert' ? null : S.objects[c].author };
          out(`error: could not ${kind === 'revert' ? 'revert' : 'apply'} ${short(c)}... ${esc(subject(c))}`, 'hint: After resolving the conflicts, mark them with', 'hint: "git add/rm &lt;pathspec&gt;", then run', `hint: "git ${kind} --continue".`, `hint: You can instead skip this commit with "git ${kind} --skip".`, `hint: To abort and get back to the state before "git ${kind}",`, `hint: run "git ${kind} --abort".`, 'hint: Disable this message with "git config advice.mergeConflict false"');
          conflictEx(r.conflict, `run ${code(`git ${kind} --continue`)}`);
          res.ok = false; return;
        }
        if (r.empty) { out(`The previous ${kind} is now empty: the change is already present.`); continue; }
        out(`[${b ? esc(b) : 'detached HEAD'} ${short(r.sha)}] ${esc(subject(r.sha))}`, ...(kind === 'revert' ? [] : [` Date: ${fmtDate(S.objects[r.sha].author)}`]), ...summary(changes(filesOf(h), filesOf(r.sha))));
        if (kind === 'revert') {
          ex('objects', `Worked out what commit ${obj(c)} changed, applied the opposite, and recorded that as a new commit ${obj(r.sha)}.`);
          ex('note', `History only grew: ${obj(c)} is still there. That makes revert the safe way to undo a commit that is already pushed.`);
        } else {
          ex('objects', `Worked out what commit ${obj(c)} changed compared with its parent and applied that change on top of ${obj(h)}. The result is a new commit ${obj(r.sha)}: same message and author, different parent, so a different id.`);
        }
        ex('refs', `Moved ${code(b || 'HEAD')} from ${obj(h)} to ${obj(r.sha)}.`);
      }
    };
    git['cherry-pick'] = sequencer('cherry-pick');
    git.revert = sequencer('revert');
    git.stash = args => {
      const sub = ['push', 'save', 'list', 'pop', 'apply', 'drop', 'clear', 'show'].includes(args[0]) ? args[0] : 'push';
      const { f, pos } = parse(sub === args[0] ? args.slice(1) : args, ['-m', '--message'], '-u --include-untracked');
      const h = headSha(), b = branch() || '(no branch)';
      if (sub === 'list') return S.stash.forEach((s, i) => out(`stash@{${i}}: ${esc(subject(s))}`));
      if (sub === 'clear') { S.stash = []; return; }
      if (sub === 'push' || sub === 'save') {
        if (!h) die('You do not have the initial commit yet');
        const st = status(), extra = f['-u'] || f['--include-untracked'] ? st.untracked : [];
        if (st.unmerged.length) die('error: could not write index');
        if (!st.staged.length && !st.unstaged.length && !extra.length) return out('No local changes to save');
        const where = `${b}: ${short(h)} ${subject(h)}`, work = idx();
        const i = writeCommit({ tree: writeTree(idx()), parents: [h], message: `index on ${where}` });
        for (const p of Object.keys(S.index)) { if (p in S.wd) work[p] = writeBlob(S.wd[p]); else delete work[p]; }
        extra.forEach(p => { work[p] = writeBlob(S.wd[p]); });
        const label = (f['-m'] || f['--message'] || pos)[0], w = writeCommit({ tree: writeTree(work), parents: [h, i], message: label ? `On ${b}: ${label}` : `WIP on ${where}`, raw: true });
        S.stash.unshift(w); extra.forEach(p => { delete S.wd[p]; }); hardTo(filesOf(h));
        out(`Saved working directory and index state ${esc(subject(w))}`);
        flow('commit', 'restore');
        ex('objects', `Saved your uncommitted work as real commit objects: ${obj(i)} holds what was staged and ${obj(w)} holds the working directory. Both have ${obj(h)} as parent.`);
        ex('refs', `${code('.git/refs/stash')} now points at ${obj(w)}. No branch moved.`);
        return ex('wd', `Reset the index and working directory to commit ${obj(h)}, so the tree is clean.`);
      }
      const n = pos[0] ? +(pos[0].match(/\d+/) || [0])[0] : 0, w = S.stash[n];
      if (!w) die(S.stash.length ? `error: stash@{${n}} is not a valid reference` : 'No stash entries found.');
      if (sub === 'drop') { S.stash.splice(n, 1); return out(`Dropped stash@{${n}} (${w})`); }
      if (sub === 'show') return out(...summary(changes(filesOf(S.objects[w].parents[0]), filesOf(w)), true));
      if (unmerged().length) die('error: could not write index');
      const ours = filesOf(h), m = mergeTrees(filesOf(S.objects[w].parents[0]), ours, filesOf(w), 'Updated upstream', 'Stashed changes');
      applyMerge(m, ours, 'merge').forEach(p => { if (ours[p] && typeof S.index[p] !== 'object') S.index[p] = ours[p]; });
      flow('restore');
      ex('wd', `Took the difference between ${obj(S.objects[w].parents[0])} and the stash commit ${obj(w)} and re-applied it to the working directory. Changes come back unstaged; new files come back staged.`);
      if (m.conflicts.length) { conflictOut(m); if (sub === 'pop') out('The stash entry is kept in case you need it again.'); res.ok = false; return; }
      out(...statusLines(true));
      if (sub === 'pop') { S.stash.splice(n, 1); out(`Dropped refs/stash@{${n}} (${w})`); ex('refs', `Removed the entry from the stash list. The commit ${obj(w)} still exists, but nothing points at it any more.`); }
    };

    // ---------- the remote ----------
    const NO_REPO = n => `fatal: '${esc(n)}' does not appear to be a git repository\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.`;
    function needRemote(name, why) {
      const r = S.remote;
      if (!r) die(name ? NO_REPO(name) : why === 'push' ? 'fatal: No configured push destination.\nEither specify the URL from the command-line or configure a remote repository using\n\n    git remote add &lt;name&gt; &lt;url&gt;\n\nand then push using the remote name\n\n    git push &lt;name&gt;\n' : NO_REPO('origin'));
      if (name && name !== r.name) die(NO_REPO(name));
      return r;
    }
    const transfer = (tips, set) => { const need = Object.keys(closure(tips)).filter(s => !set[s]); need.forEach(s => { set[s] = 1; }); return need.length; };
    function serverCommit(name, email, edit, message) {  // somebody else commits straight on the server
      const sv = S.server, bn = sv.heads.main ? 'main' : Object.keys(sv.heads)[0] || 'main', tip = sv.heads[bn], files = filesOf(tip), me = { name, email, time: now(), tz };
      target = sv.has;
      try { for (const p of Object.keys(edit)) files[p] = writeBlob(edit[p]); sv.heads[bn] = writeCommit({ tree: writeTree(files), parents: tip ? [tip] : [], message, author: me, committer: me }); } finally { target = null; }
      return { sha: sv.heads[bn], branch: bn };
    }
    git.remote = args => {
      const sub = args[0] && args[0][0] !== '-' ? args[0] : 'list', r = S.remote;
      const { f, pos } = parse(sub === args[0] ? args.slice(1) : args, [], '-v --verbose');
      if (sub === 'list') { if (r) out(f['-v'] || f['--verbose'] ? `${r.name}\t${esc(r.url)} (fetch)\n${r.name}\t${esc(r.url)} (push)` : r.name); return; }
      if (sub === 'add') {
        const [name, url] = pos; if (!name || !url) die('usage: git remote add &lt;name&gt; &lt;url&gt;');
        if (r && r.name === name) die(`error: remote ${esc(name)} already exists.`);
        if (r) die(`sim: this simulator has room for one remote. Remove it first: git remote remove ${r.name}`);
        validName(name, 'remote');
        S.remote = { name, url }; S.server = S.server || { heads: {}, tags: {}, has: {} };
        ex('remote', `Saved the name ${code(name)} and its URL in ${code('.git/config')}. A remote is a bookmark for another copy of the repository.`);
        return ex('note', 'Nothing was sent or received. The server knows nothing about your commits until you push.');
      }
      if (!r || (pos[0] || r.name) !== r.name) die(`error: No such remote '${esc(pos[0] || '')}'`);
      if (sub === 'get-url') return out(esc(r.url));
      if (sub === 'set-url') { r.url = pos[1] || die('usage: git remote set-url &lt;name&gt; &lt;newurl&gt;'); return; }
      if (sub === 'remove' || sub === 'rm') {
        S.remote = null; S.remotes = {}; S.upstream = {};
        return ex('remote', `Removed ${code(r.name)} from ${code('.git/config')} together with its remote-tracking refs. The server itself is not affected.`);
      }
      die(`sim: "git remote ${esc(sub)}" is not simulated here.`);
    };
    git.push = args => {
      const { f, pos } = parse(args, [], '-u --set-upstream -f --force --force-with-lease --tags -d --delete --all');
      const r = needRemote(pos[0], 'push'), sv = S.server, b = branch(), force = f['-f'] || f['--force'] || f['--force-with-lease'];
      let names = pos.slice(1), setUp = f['-u'] || f['--set-upstream'];
      flow('push');
      if (f['-d'] || f['--delete']) {
        names.forEach(n => { if (!sv.heads[n]) die(`error: unable to delete '${esc(n)}': remote ref does not exist\nerror: failed to push some refs to '${esc(r.url)}'`); delete sv.heads[n]; delete S.remotes[`${r.name}/${n}`]; });
        out(`To ${esc(r.url)}`, ...names.map(n => ` - [deleted]         ${esc(n)}`));
        return ex('remote', `The server deleted its ${list(names)} ref, and your matching remote-tracking ref went with it. Your local branch of the same name, if any, is untouched.`);
      }
      if (f['--all']) names = Object.keys(S.heads);
      if (!names.length && !f['--tags']) {
        if (!b) die('fatal: You are not currently on a branch.\nTo push the history leading to the current (detached HEAD)\nstate now, use\n\n    git push origin HEAD:&lt;name-of-remote-branch&gt;\n');
        if (!S.heads[b]) die(`error: src refspec ${esc(b)} does not match any\nerror: failed to push some refs to '${esc(r.url)}'`);
        if (!S.upstream[b]) { if (S.config['push.autoSetupRemote'] === 'true') setUp = true; else die(`fatal: The current branch ${esc(b)} has no upstream branch.\nTo push the current branch and set the remote as upstream, use\n\n    git push --set-upstream ${r.name} ${esc(b)}\n\nTo have this happen automatically for branches without a tracking\nupstream, see 'push.autoSetupRemote' in 'git help config'.\n`); }
        names = [b];
      }
      const jobs = f['--tags'] ? Object.keys(S.tags).map(t => ({ tag: t })) : [], rows = [], bad = [], okEx = [];
      for (let n of names) {
        if (n === 'HEAD') n = b;
        if (n.includes(':')) die('sim: refspecs like src:dst are not simulated here.');
        if (S.heads[n]) jobs.push({ head: n }); else if (S.tags[n]) jobs.push({ tag: n }); else die(`error: src refspec ${esc(n)} does not match any\nerror: failed to push some refs to '${esc(r.url)}'`);
      }
      let sent = 0;
      for (const j of jobs) {
        if (j.tag) { const t = S.tags[j.tag]; if (sv.tags[j.tag] !== t) { sent += transfer([t], sv.has); sv.tags[j.tag] = t; rows.push(` * [new tag]         ${esc(j.tag)} -&gt; ${esc(j.tag)}`); } continue; }
        const n = j.head, mine = S.heads[n], theirs = sv.heads[n], ff = theirs && S.local[theirs] && isAnc(theirs, mine);
        if (theirs === mine) { j.ok = true; continue; }
        if (theirs && !ff && !force) { bad.push({ n, theirs, why: S.local[theirs] ? 'non-fast-forward' : 'fetch first' }); continue; }
        sent += transfer([mine], sv.has); j.ok = true;
        rows.push(!theirs ? ` * [new branch]      ${esc(n)} -&gt; ${esc(n)}` : ff ? `   ${short(theirs)}..${short(mine)}  ${esc(n)} -&gt; ${esc(n)}` : ` + ${short(theirs)}...${short(mine)} ${esc(n)} -&gt; ${esc(n)} (forced update)`);
        sv.heads[n] = mine; S.remotes[`${r.name}/${n}`] = mine;
        okEx.push(!theirs ? `created its branch ${code(n)} at ${obj(mine)}` : ff ? `moved its ${code(n)} from ${obj(theirs)} to ${obj(mine)}, a fast-forward` : `was forced to move ${code(n)} from ${obj(theirs)} to ${obj(mine)}, which drops commits from the server's branch`);
      }
      if (sent) out(`Enumerating objects: ${sent}, done.`, `Counting objects: 100% (${sent}/${sent}), done.`, `Writing objects: 100% (${sent}/${sent}), done.`, `Total ${sent} (delta 0), reused 0 (delta 0), pack-reused 0`);
      if (!rows.length && !bad.length) out('Everything up-to-date');
      else out(`To ${esc(r.url)}`, ...rows, ...bad.map(x => ` ${R('! [rejected]')}        ${esc(x.n)} -&gt; ${esc(x.n)} (${x.why})`));
      if (setUp) jobs.forEach(j => { if (j.head && j.ok) { S.upstream[j.head] = `${r.name}/${j.head}`; out(`branch '${esc(j.head)}' set up to track '${r.name}/${esc(j.head)}'.`); } });
      if (okEx.length) {
        ex('remote', sent ? `Uploaded ${plural(sent, 'object')} the server did not have yet: commits with their trees and blobs.` : 'The server already had every object, so nothing was uploaded.');
        ex('remote', `The server ${okEx.join('; ')}.`);
        ex('refs', `Updated your remote-tracking ref${okEx.length > 1 ? 's' : ''} to match. ${code(r.name + '/…')} is your own note of where the server's branches are.`);
        if (setUp) ex('note', `Recorded in ${code('.git/config')} which remote branch this branch tracks, so a plain ${code('git push')} or ${code('git pull')} knows where to go.`);
      } else if (!bad.length) ex('note', 'The server already has everything. Nothing was sent and no ref moved.');
      if (bad.length) {
        const first = bad[0].why === 'fetch first';
        out(R(`error: failed to push some refs to '${esc(r.url)}'`), ...(first ? ['hint: Updates were rejected because the remote contains work that you do not', 'hint: have locally. This is usually caused by another repository pushing to', 'hint: the same ref. If you want to integrate the remote changes, use', "hint: 'git pull' before pushing again."] : ['hint: Updates were rejected because the tip of your current branch is behind', 'hint: its remote counterpart. If you want to integrate the remote changes,', "hint: use 'git pull' before pushing again."]), "hint: See the 'Note about fast-forwards' in 'git push --help' for details.");
        ex('remote', `The server refused. Its ${code(bad[0].n)} points at ${first ? 'a commit you have never downloaded' : `commit ${obj(bad[0].theirs)}, which is not in your branch's history`}. Moving the branch to your commit would throw that work away.`);
        ex('note', `Nothing changed on either side. Bring the missing commits in first with ${code('git pull')}, then push again.`);
        res.ok = false;
      }
    };
    function doFetch(quiet) {
      const r = S.remote, sv = S.server, rows = [], moved = [];
      const got = transfer([...Object.values(sv.heads), ...Object.values(sv.tags)], S.local);
      for (const n of Object.keys(sv.heads).sort()) {
        const key = `${r.name}/${n}`, old = S.remotes[key], cur = sv.heads[n]; if (old === cur) continue;
        rows.push(!old ? ` * [new branch]      ${esc(n.padEnd(10))} -&gt; ${esc(key)}` : isAnc(old, cur) ? `   ${short(old)}..${short(cur)}  ${esc(n.padEnd(10))} -&gt; ${esc(key)}` : ` + ${short(old)}...${short(cur)} ${esc(n.padEnd(10))} -&gt; ${esc(key)}  (forced update)`);
        S.remotes[key] = cur; moved.push(`${code(key)} ${old ? `from ${obj(old)} ` : ''}to ${obj(cur)}`);
      }
      for (const t of Object.keys(sv.tags).sort()) if (!S.tags[t]) { S.tags[t] = sv.tags[t]; rows.push(` * [new tag]         ${esc(t.padEnd(10))} -&gt; ${esc(t)}`); }
      flow('fetch');
      if (quiet) return got;
      if (rows.length) out(...(got ? [`remote: Enumerating objects: ${got}, done.`, `remote: Counting objects: 100% (${got}/${got}), done.`, `remote: Total ${got} (delta 0), reused 0 (delta 0), pack-reused 0`, `Unpacking objects: 100% (${got}/${got}), done.`] : []), `From ${esc(r.url.replace(/\.git$/, ''))}`, ...rows);
      ex('remote', `Asked ${code(r.name)} where its branches are and compared the answer with your remote-tracking refs.`);
      ex('objects', got ? `Downloaded ${plural(got, 'object')} you did not have and stored ${got > 1 ? 'them' : 'it'} in your ${code('.git/objects')}.` : 'You already had every object, so nothing was downloaded.');
      ex('refs', moved.length ? `Moved ${moved.join('; ')}.` : 'No remote-tracking ref had to move: there is nothing new on the server.');
      return got;
    }
    git.fetch = args => {
      const { pos } = parse(args, [], '--all -p --prune --tags');
      needRemote(pos[0]); doFetch();
      ex('note', 'Your own branches, the index and the working directory were not touched. Fetch only updates your picture of the remote.');
    };
    git.pull = args => {
      const { f, pos } = parse(args, [], '--rebase -r --no-rebase --ff-only --ff --no-ff');
      const r = needRemote(pos[0]), b = branch(), h = headSha();
      if (S.op) die(`error: You have not concluded your ${S.op.kind}.\nfatal: Exiting because of unfinished ${S.op.kind}.`);
      doFetch(); keep();
      if (!b) die('You are not currently on a branch.\nPlease specify which branch you want to merge with.\nSee git-pull(1) for details.\n\n    git pull &lt;remote&gt; &lt;branch&gt;\n');
      const up = pos[1] ? `${r.name}/${pos[1]}` : S.upstream[b];
      if (!up) die(`There is no tracking information for the current branch.\nPlease specify which branch you want to merge with.\nSee git-pull(1) for details.\n\n    git pull &lt;remote&gt; &lt;branch&gt;\n\nIf you wish to set tracking information for this branch you can do so with:\n\n    git branch --set-upstream-to=${r.name}/&lt;branch&gt; ${esc(b)}\n`);
      const theirs = S.remotes[up] || die(`fatal: couldn't find remote ref ${esc(pos[1] || up)}`);
      ex('note', `${code('git pull')} is two commands in one. The fetch is done; now it brings ${code(up)} into ${code(b)}.`);
      if (!h) { checkoutFiles({}, filesOf(theirs), 'merge'); S.heads[b] = theirs; flow('unstage', 'restore'); return ex('refs', `${code(b)} had no commits, so it was created at ${obj(theirs)}.`); }
      const rebase = f['--rebase'] || f['-r'] || (!f['--no-rebase'] && S.config['pull.rebase'] === 'true'), chosen = rebase || f['--no-rebase'] || f['--ff-only'] || f['--no-ff'] || S.config['pull.rebase'] !== undefined || S.config['pull.ff'] !== undefined;
      if (!isAnc(h, theirs) && !isAnc(theirs, h) && !chosen) die('hint: You have divergent branches and need to specify how to reconcile them.\nhint: You can do so by running one of the following commands sometime before\nhint: your next pull:\nhint:\nhint:   git config pull.rebase false  # merge\nhint:   git config pull.rebase true   # rebase\nhint:   git config pull.ff only       # fast-forward only\nhint:\nhint: You can replace "git config" with "git config --global" to set a default\nhint: preference for all repositories. You can also pass --rebase, --no-rebase,\nhint: or --ff-only on the command line to override the configured default per\nhint: invocation.\nfatal: Need to specify how to reconcile divergent branches.');
      if (rebase) return git.rebase([up]);
      mergeInto(theirs, up, { '--ff-only': f['--ff-only'] || S.config['pull.ff'] === 'only', '--no-ff': f['--no-ff'], '-m': [`Merge branch '${up.split('/').slice(1).join('/')}' of ${r.url}`] }, 'pull');
    };
    git.clone = args => {
      const { pos } = parse(args, [], '');
      const url = pos[0] || die('fatal: You must specify a repository to clone.');
      if (S.init || Object.keys(S.wd).length) die('sim: this simulator has one project folder and it is already in use. Press Reset, then run git clone as the first command.');
      S.server = { heads: {}, tags: {}, has: {} };
      serverCommit('Maya', 'maya@example.com', { 'README.md': '# my-project\n\nA small demo project.\n' }, 'Initial commit');
      serverCommit('Maya', 'maya@example.com', { 'src/app.js': "console.log('hello');\n" }, 'Add app entry point');
      serverCommit('Omar', 'omar@example.com', { 'README.md': '# my-project\n\nA small demo project.\n\n## Run\n\nnode src/app.js\n' }, 'Document how to run the app');
      S.init = true; S.remote = { name: 'origin', url }; S.HEAD = { ref: 'main' };
      const got = doFetch(true), tip = S.remotes['origin/main'];
      S.heads.main = tip; S.upstream.main = 'origin/main'; hardTo(filesOf(tip));
      S.reflog.unshift({ sha: tip, prev: null, msg: `clone: from ${url}` });
      out("Cloning into 'my-project'...", `remote: Enumerating objects: ${got}, done.`, `remote: Total ${got} (delta 0), reused 0 (delta 0), pack-reused 0`, `Receiving objects: 100% (${got}/${got}), done.`);
      flow('unstage', 'restore');
      ex('remote', `Created the project folder with a fresh ${code('.git')} inside and saved the URL as the remote ${code('origin')}.`);
      ex('objects', `Downloaded all ${got} objects: every commit, tree and blob in the project's history.`);
      ex('refs', `Created the remote-tracking ref ${code('origin/main')} at ${obj(tip)}, plus a local branch ${code('main')} at the same commit that tracks it.`);
      ex('wd', 'Checked out the newest snapshot: filled the index and the working directory with its files.');
    };

    // ---------- inspection and plumbing ----------
    git.reflog = args => {
      let n = Infinity; args = args.filter(a => { const m = a.match(/^-n?(\d+)$/); if (m) n = +m[1]; return !m && a !== 'show'; });
      parse(args, [], '');
      const dec = decorations();
      S.reflog.slice(0, n).forEach((e, i) => out(`${Y(short(e.sha))}${dec(e.sha)} HEAD@{${i}}: ${esc(e.msg)}`));
    };
    const badObj = n => die(`fatal: Not a valid object name ${esc(n || '')}`);
    function pretty(id) {
      const o = S.objects[id];
      if (o.type === 'blob') return lines(o.content).map(esc);
      if (o.type === 'tree') return o.entries.map(e => `${e.mode.padStart(6, '0')} ${S.objects[e.sha].type} ${e.sha}\t${esc(e.name)}`);
      return lines(o.text).map(esc);
    }
    function header(c) {
      const o = S.objects[c];
      return [`${Y('commit ' + c)}${decorations()(c)}`, ...(o.parents.length > 1 ? [`Merge: ${o.parents.map(short).join(' ')}`] : []), `Author: ${esc(o.author.name)} &lt;${esc(o.author.email)}&gt;`, `Date:   ${fmtDate(o.author)}`, '', ...lines(o.message).map(l => '    ' + esc(l)), ''];
    }
    git.show = args => {
      const { pos } = parse(args, [], '');
      const rev = pos[0] || 'HEAD', id = revObj(rev) || die(`fatal: ambiguous argument '${esc(rev)}': unknown revision or path not in the working tree.`), o = S.objects[id];
      if (o.type === 'blob') return out(...pretty(id));
      if (o.type === 'tree') return out(`tree ${esc(rev)}`, '', ...o.entries.map(e => esc(e.name) + (e.mode === '40000' ? '/' : '')));
      if (o.type === 'tag') out(Y('tag ' + esc(o.name)), ...lines(o.text).filter(l => l.startsWith('tagger')).map(l => 'Tagger: ' + esc(l.slice(7).replace(/ \d+ [+-]\d{4}$/, ''))), '', ...lines(o.message).map(esc), '');
      const c = peel(id), from = filesOf(S.objects[c].parents[0]), to = filesOf(c);
      out(...header(c));
      diffOut([...new Set([...Object.keys(from), ...Object.keys(to)])].sort(), textOf(from), textOf(to));
    };
    git['cat-file'] = args => {
      const { f, pos } = parse(args, [], '-p -t -s');
      const id = revObj(pos[0] || '') || badObj(pos[0]), o = S.objects[id];
      if (f['-t']) return out(o.type);
      if (f['-s']) return out(String(o.size));
      if (!f['-p']) die('usage: git cat-file (-t | -s | -p) &lt;object&gt;');
      out(...pretty(id));
      ex('objects', {
        blob: `${obj(id)} is a blob: the content of a file and nothing else. There is no file name in it. Names live in trees.`,
        tree: `${obj(id)} is a tree: a directory listing. Each line gives a mode, the type and id of an object, and the name it has in this folder.`,
        commit: `${obj(id)} is a commit: a few lines of text naming the tree that holds the snapshot, the parent commit(s), who made it and when, and the message.`,
        tag: `${obj(id)} is an annotated tag: it names the object it points at and stores the tagger, date and message.`,
      }[o.type]);
    };
    git['hash-object'] = (args, stdin) => {
      const { f, pos } = parse(args, [], '-w --stdin');
      const text = f['--stdin'] ? (stdin !== undefined ? stdin : die('sim: --stdin needs piped input, for example: echo "hello" | git hash-object --stdin'))
        : pos[0] in S.wd ? S.wd[pos[0]] : die(`fatal: could not open '${esc(pos[0] || '')}' for reading: No such file or directory`);
      const sha = f['-w'] ? writeBlob(text) : blobSha(text);
      out(sha);
      ex('objects', `Git put the header ${code(`blob ${enc.encode(text).length}\\0`)} in front of the content and took the SHA-1 of the result. The same content gives this same id on every computer.`);
      ex('note', f['-w'] ? `${code('-w')} also stored the blob: ${code(`.git/objects/${sha.slice(0, 2)}/${sha.slice(2)}`)}.` : `Nothing was stored. Without ${code('-w')} this only computes the id.`);
    };
    git['ls-files'] = args => {
      const { f } = parse(args, [], '-s --stage');
      Object.keys(S.index).sort().forEach(p => {
        const e = S.index[p];
        if (!(f['-s'] || f['--stage'])) out(esc(p)); else if (typeof e === 'string') out(`100644 ${e} 0\t${esc(p)}`);
        else [e.base, e.ours, e.theirs].forEach((s, i) => { if (s) out(`100644 ${s} ${i + 1}\t${esc(p)}`); });
      });
    };
    git['ls-tree'] = args => {
      const { f, pos } = parse(args, [], '-r');
      let id = revObj(pos[0] || 'HEAD') || badObj(pos[0]); id = peel(id);
      if (S.objects[id].type === 'commit') id = S.objects[id].tree;
      if (S.objects[id].type !== 'tree') die('fatal: not a tree object');
      if (f['-r']) { const files = treeFiles(id); Object.keys(files).sort().forEach(p => out(`100644 blob ${files[p]}\t${esc(p)}`)); } else out(...pretty(id));
    };
    git['rev-parse'] = args => {
      const { f, pos } = parse(args, [], '--short --abbrev-ref --show-toplevel --git-dir');
      if (f['--show-toplevel']) return out(DIR);
      if (f['--git-dir']) return out('.git');
      for (const r of pos) {
        if (f['--abbrev-ref']) { out(r === 'HEAD' ? esc(branch() || 'HEAD') : esc(r)); continue; }
        const id = revObj(r) || die(`fatal: ambiguous argument '${esc(r)}': unknown revision or path not in the working tree.`);
        out(f['--short'] ? short(id) : id);
      }
    };
    git['write-tree'] = () => {
      if (unmerged().length) die('error: the index has unmerged entries\nfatal: git-write-tree: error building trees');
      const t = writeTree(idx()); out(t);
      ex('objects', `Turned the index into the tree object ${obj(t)}, with one more tree per sub-folder. This is the first thing ${code('git commit')} does.`);
    };
    git['commit-tree'] = args => {
      const { f, pos } = parse(args, ['-m', '-p'], '');
      const t = revObj(pos[0] || ''); if (!t || S.objects[t].type !== 'tree') badObj(pos[0]);
      const sha = writeCommit({ tree: t, parents: (f['-p'] || []).map(resolve), message: (f['-m'] || [])[0] || die('sim: pass the message with -m "message".') });
      out(sha);
      ex('objects', `Wrote the commit object ${obj(sha)} pointing at tree ${obj(t)}. No ref points at it yet, so ${code('git log')} cannot see it.`);
    };
    git['update-ref'] = args => {
      const { f, pos } = parse(args, [], '-d'), m = (pos[0] || '').match(/^refs\/(heads|tags)\/(.+)$/) || die('sim: only refs/heads/&lt;name&gt; and refs/tags/&lt;name&gt; can be updated here.');
      const store = m[1] === 'heads' ? S.heads : S.tags, prev = store[m[2]];
      if (f['-d']) { delete store[m[2]]; return; }
      const sha = resolve(pos[1] || '');
      store[m[2]] = sha;
      if (m[1] === 'heads' && branch() === m[2]) S.reflog.unshift({ sha, prev: prev || null, msg: 'update-ref' });
      ex('refs', `Wrote ${obj(sha)} into the file ${code('.git/' + pos[0])}. Moving a ref like this is the last thing ${code('git commit')} does.`);
    };

    // ---------- the shell around git ----------
    const HELP = [
      B('Commands this simulator understands'),
      `  ${C('Files')}      ls · cat &lt;file&gt; · echo "text" &gt; file · echo "text" &gt;&gt; file · touch · rm · mv · clear`,
      `  ${C('Start')}      git init · git clone &lt;url&gt; · git config user.name "Name"`,
      `  ${C('Snapshot')}   git status [-s] · add · commit [-a] [-m] [--amend] · diff [--staged] · restore [--staged] · rm · mv`,
      `  ${C('History')}    git log [--oneline] [--all] · show · reflog · tag [-a -m]`,
      `  ${C('Branches')}   git branch · switch [-c] · checkout · merge [--no-ff] [--abort] · rebase · cherry-pick · revert`,
      `  ${C('Undo')}       git reset [--soft|--mixed|--hard] · git stash [list|pop|apply|drop]`,
      `  ${C('Remote')}     git remote add · push [-u] [--force] · fetch · pull [--rebase|--no-rebase|--ff-only]`,
      `  ${C('Internals')}  git cat-file (-t|-p) · hash-object [-w] · ls-files -s · ls-tree · rev-parse · write-tree · commit-tree · update-ref`,
      D('  Chain commands with &amp;&amp;. Read Git\'s own files with: cat .git/HEAD'),
    ];
    const REAL = 'am apply archive bisect blame bundle clean count-objects describe difftool format-patch fsck gc grep mergetool notes prune range-diff shortlog sparse-checkout submodule symbolic-ref worktree'.split(' ');
    function checkPath(p) {
      if (!p || p.startsWith('/') || p.split('/').some(s => !s || s === '.' || s === '..')) die(`sim: "${esc(p)}" is not a usable path. Use a name inside the project, like notes.txt or src/app.js.`);
      if (p === '.git' || p.startsWith('.git/')) die("sim: files inside .git are Git's own. Change them with git commands.");
      if (Object.keys(S.wd).some(q => q.startsWith(p + '/'))) die(`bash: ${esc(p)}: Is a directory`);
      if (p.split('/').slice(0, -1).some((_, i, a) => a.slice(0, i + 1).join('/') in S.wd)) die(`bash: ${esc(p)}: Not a directory`);
    }
    function wdNote(p, gone) {
      ex('wd', `${gone ? 'Deleted' : 'Wrote'} ${code(p)} in the working directory. This is an ordinary file operation: Git was not involved and has stored nothing.`);
      if (!S.init) return;
      const e = S.index[p];
      ex('note', e === undefined ? (gone ? 'Git was not tracking this file, so it does not notice.' : ignored(p) ? `${code(p)} matches a pattern in ${code('.gitignore')}, so Git ignores it.` : `Git is not tracking ${code(p)} yet. ${code('git status')} lists it as untracked until you ${code('git add')} it.`)
        : gone ? `The index still lists ${code(p)}, so ${code('git status')} reports it as deleted but not staged.`
        : typeof e === 'string' && blobSha(S.wd[p]) === e ? 'The content is identical to the version in the index, so Git sees no change.'
        : `The file now differs from the version in the index, so ${code('git status')} reports it as modified but not staged.`);
    }
    const writeFile = (p, text) => { checkPath(p); S.wd[p] = text; wdNote(p); };
    function gitFiles() {                                // the text files inside .git, as the explorer and "cat .git/…" show them
      if (!S.init) return [];
      const l = [], add = (path, text) => l.push({ path, text }), r = S.remote, c = S.config;
      add('HEAD', S.HEAD.ref ? `ref: refs/heads/${S.HEAD.ref}` : S.HEAD.sha);
      if (S.orig) add('ORIG_HEAD', S.orig);
      if (S.op && S.op.kind === 'merge') add('MERGE_HEAD', S.op.theirs);
      if (S.op && S.op.kind === 'cherry-pick') add('CHERRY_PICK_HEAD', S.op.current);
      if (S.op && S.op.kind === 'revert') add('REVERT_HEAD', S.op.current);
      add('config', ['[core]', '\trepositoryformatversion = 0', '\tbare = false', '[user]', `\tname = ${c['user.name']}`, `\temail = ${c['user.email']}`,
        ...Object.keys(c).filter(k => !k.startsWith('user.')).map(k => `[${k.split('.')[0]}]\n\t${k.split('.').slice(1).join('.')} = ${c[k]}`),
        ...(r ? [`[remote "${r.name}"]`, `\turl = ${r.url}`, `\tfetch = +refs/heads/*:refs/remotes/${r.name}/*`] : []),
        ...Object.keys(S.upstream).sort().map(b => `[branch "${b}"]\n\tremote = ${S.upstream[b].split('/')[0]}\n\tmerge = refs/heads/${S.upstream[b].split('/').slice(1).join('/')}`)].join('\n'));
      add('index', Object.keys(S.index).sort().map(p => { const e = S.index[p]; return typeof e === 'string' ? `100644 ${e} 0\t${p}` : [e.base, e.ours, e.theirs].map((s, i) => (s ? `100644 ${s} ${i + 1}\t${p}` : '')).filter(Boolean).join('\n'); }).join('\n'));
      Object.keys(S.heads).sort().forEach(n => add(`refs/heads/${n}`, S.heads[n]));
      Object.keys(S.remotes).sort().forEach(n => add(`refs/remotes/${n}`, S.remotes[n]));
      Object.keys(S.tags).sort().forEach(n => add(`refs/tags/${n}`, S.tags[n]));
      if (S.stash.length) add('refs/stash', S.stash[0]);
      if (S.reflog.length) add('logs/HEAD', S.reflog.slice().reverse().map(e => `${short(e.prev || '0'.repeat(40))} ${short(e.sha)}\t${e.msg}`).join('\n'));
      return l;
    }
    const flagsOf = args => ({ f: args.filter(a => a[0] === '-').join(''), pos: args.filter(a => a[0] !== '-') });
    const shell = {
      echo: args => (args[0] === '-n' ? args.slice(1).join(' ') : args.join(' ') + '\n'),
      pwd: () => DIR + '\n',
      clear: () => { res.clear = true; },
      help: () => { out(...HELP); },
      mkdir: () => { out(D('sim: folders appear on their own when you create a file inside one, for example: echo hi &gt; src/app.js')); },
      cat: args => {
        if (!args.length) die('sim: cat needs a file name, for example: cat notes.txt');
        return args.map(p => {
          const g = p.startsWith('.git/') ? gitFiles().find(x => x.path === p.slice(5)) : null;
          if (g) return g.text + '\n';
          if (p.startsWith('.git/objects')) die('sim: objects are stored compressed, so cat shows nothing readable. Use: git cat-file -p &lt;id&gt;');
          return p in S.wd ? S.wd[p] : die(`cat: ${esc(p)}: No such file or directory`);
        }).join('');
      },
      ls: args => {
        const { f, pos } = flagsOf(args), all = f.includes('a'), dir = pos[0] ? pos[0].replace(/\/$/, '') : '', pre = dir ? dir + '/' : '';
        const names = new Set(), from = dir === '.git' || pre.startsWith('.git/') ? gitFiles().map(x => '.git/' + x.path).concat(S.init ? ['.git/objects/'] : []) : Object.keys(S.wd);
        from.forEach(p => { if (p.startsWith(pre)) { const rest = p.slice(pre.length), i = rest.indexOf('/'); if (rest) names.add(i < 0 ? rest : rest.slice(0, i) + '/'); } });
        if (!dir && S.init && all) names.add('.git/');
        if (dir && !names.size) die(`ls: cannot access '${esc(dir)}': No such file or directory`);
        out([...names].filter(n => all || dir || n[0] !== '.').sort().map(n => (n.endsWith('/') ? C(esc(n)) : esc(n))).join('  '));
      },
      touch: args => { args.forEach(p => { if (!(p in S.wd)) writeFile(p, ''); }); },
      rm: args => {
        const { f, pos } = flagsOf(args);
        if (!pos.length) die('rm: missing operand');
        pos.forEach(p => {
          const m = pick(p, Object.keys(S.wd));
          if (!m.length) { if (f.includes('f')) return; die(`rm: cannot remove '${esc(p)}': No such file or directory`); }
          if (m[0] !== p.replace(/\/$/, '') && !f.includes('r')) die(`rm: cannot remove '${esc(p)}': Is a directory`);
          m.forEach(x => { delete S.wd[x]; wdNote(x, true); });
        });
      },
      mv: args => {
        const [a, b] = flagsOf(args).pos;
        if (!a || !b) die('mv: missing file operand');
        if (!(a in S.wd)) die(`mv: cannot stat '${esc(a)}': No such file or directory`);
        const text = S.wd[a]; delete S.wd[a]; checkPath(b); S.wd[b] = text;
        ex('wd', `Renamed ${code(a)} to ${code(b)} in the working directory. Git was not told: it now sees ${code(a)} as deleted and ${code(b)} as a new untracked file.`);
      },
    };
    function tokenize(line) {                            // quotes, > >> | && ; and # comments
      const toks = []; let cur = '', has = false, q = null;
      const push = () => { if (has) toks.push({ t: 'w', v: cur }); cur = ''; has = false; };
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (q) { if (ch === q) q = null; else if (ch === '\\' && q === '"' && '"\\$`'.includes(line[i + 1])) cur += line[++i]; else cur += ch; continue; }
        if (ch === '"' || ch === "'") { q = ch; has = true; }
        else if (ch === '\\' && i + 1 < line.length) { cur += line[++i]; has = true; }
        else if (/\s/.test(ch)) push();
        else if (ch === '#' && !has) break;
        else if (ch === '>') { push(); if (line[i + 1] === '>') { toks.push({ t: '>>' }); i++; } else toks.push({ t: '>' }); }
        else if (ch === '&' && line[i + 1] === '&') { push(); toks.push({ t: '&&' }); i++; }
        else if (ch === '|' || ch === ';') { push(); toks.push({ t: ch }); }
        else { cur += ch; has = true; }
      }
      if (q) die('sim: a quote was opened but never closed.');
      push();
      const cmds = []; let c = { argv: [] };
      for (let i = 0; i < toks.length; i++) {
        const k = toks[i];
        if (k.t === 'w') c.argv.push(k.v);
        else if (k.t === '>' || k.t === '>>') { const file = toks[++i]; if (!file || file.t !== 'w') die(`bash: syntax error near unexpected token \`${k.t === '>' ? 'newline' : k.t}'`); c.redirect = { op: k.t, file: file.v }; }
        else { c.sep = k.t; cmds.push(c); c = { argv: [] }; }
      }
      cmds.push(c);
      return cmds.filter(x => x.argv.length);
    }
    function runOne(c, stdin) {
      const [name, ...args] = c.argv;
      if (name === 'git') {
        const sub = args[0];
        if (!sub || sub === 'help' || sub === '--help') return void out(...HELP);
        if (sub === '--version' || sub === 'version') return void out('git version 2.45.1 (simulated)');
        if (!git[sub]) die(`git: '${esc(sub)}' is not a git command. See 'git --help'.${REAL.includes(sub) ? `\nsim: "git ${esc(sub)}" exists in real Git but is not simulated here. Type help for the list.` : ''}`);
        if (!S.init && !['init', 'clone', 'config'].includes(sub)) die('fatal: not a git repository (or any of the parent directories): .git');
        if (c.redirect) die('sim: sending git output into a file is not simulated here.');
        return void git[sub](args.slice(1), stdin);
      }
      if (!shell[name]) die(`bash: ${esc(name)}: command not found`);
      const text = shell[name](args, stdin);
      if (c.redirect) return void writeFile(c.redirect.file, (c.redirect.op === '>>' ? S.wd[c.redirect.file] || '' : '') + (text || ''));
      if (c.sep === '|') return text || '';
      if (text) out(...lines(text).map(esc));
    }
    let backup, mark;
    function keep() { backup = structuredClone(S); mark = { ex: res.explain.length, fl: res.flows.length, cr: res.created.length }; }
    function run(cmd, fn) {                              // every command is all-or-nothing: an error rolls the state back
      res = { cmd, out: [], explain: [], flows: [], created: [], ok: true, clear: false };
      keep();
      try { fn(); } catch (e) {
        if (!(e instanceof GitErr)) { res = null; throw e; }
        S = backup; res.ok = false; res.explain.length = mark.ex; res.flows.length = mark.fl; res.created.length = mark.cr;
        out(e.message);
        if (!res.explain.length) ex('note', 'The command stopped with an error, so nothing was changed.');
      }
      const r = res; res = null; return r;
    }
    const exec = line => run(line, () => {
      let stdin;
      for (const c of tokenize(line)) { const r = runOne(c, stdin); stdin = c.sep === '|' ? r : undefined; if (!res.ok && c.sep === '&&') break; keep(); }
    });

    // ---------- things the page does that are not typed commands ----------
    const edit = (p, text) => run(`# edit ${p}`, () => { writeFile(p, text); out(D(`# saved ${esc(p)} in your editor`)); });
    const remove = p => run(`rm ${p}`, () => { if (!(p in S.wd)) die(`rm: cannot remove '${esc(p)}': No such file or directory`); delete S.wd[p]; wdNote(p, true); });
    const teammate = () => run('# a teammate pushes', () => {
      const sv = S.server;
      if (!S.remote || !sv || !Object.keys(sv.heads).length) die('sim: the server has no commits yet. Push first (git push -u origin main); after that a teammate can add to it.');
      const k = S.mates++, [name, email] = [['Maya', 'maya@example.com'], ['Omar', 'omar@example.com']][k % 2];
      const [files, msg] = [
        [{ 'CONTRIBUTING.md': '# Contributing\n\nOpen a pull request and ask for a review.\n' }, 'Add contributing guide'],
        [{ LICENSE: 'MIT License\n\nCopyright (c) the my-project authors\n' }, 'Add MIT license'],
        [{ 'docs/setup.md': '# Setup\n\n1. Install Node.js\n2. Run the app\n' }, 'Add setup notes'],
      ][k] || [{ [`docs/changes-${k - 2}.md`]: `# Changes ${k - 2}\n\n- Small fixes\n` }, `Add change notes ${k - 2}`];
      const made = serverCommit(name, email, files, msg);
      out(D(`# ${name} pushed "${esc(msg)}" to ${S.remote.name}/${made.branch}`));
      ex('remote', `${name} pushed the commit ${obj(made.sha)} from another computer. The server's ${code(made.branch)} moved forward.`);
      ex('note', `Your repository has not noticed. ${code(`${S.remote.name}/${made.branch}`)} still shows where the server was the last time you talked to it. ${code('git fetch')} updates it.`);
    });

    // ---------- read-only views for the page ----------
    function view() {                                    // the working directory and the index, with a state per file
      const st = S.init ? status() : { staged: [], unstaged: [], untracked: Object.keys(S.wd).sort(), unmerged: [] };
      const un = {}, sg = {}; st.unstaged.forEach(x => { un[x.path] = x.kind; }); st.staged.forEach(x => { sg[x.to || x.path] = x.kind; });
      const wd = [...new Set([...Object.keys(S.wd), ...Object.keys(un)])].sort().map(p => ({
        path: p, text: S.wd[p],
        state: typeof S.index[p] === 'object' ? 'conflict' : un[p] || (st.untracked.includes(p) ? 'untracked' : p in S.index ? 'clean' : S.init ? 'ignored' : 'untracked'),
      }));
      const index = [...new Set([...Object.keys(S.index), ...Object.keys(sg)])].sort().map(p => ({
        path: p, sha: typeof S.index[p] === 'string' ? S.index[p] : null, state: typeof S.index[p] === 'object' ? 'conflict' : sg[p] || 'same',
      }));
      return { init: S.init, wd, index, counts: { staged: st.staged.length, unstaged: st.unstaged.length, untracked: st.untracked.length, unmerged: st.unmerged.length } };
    }
    function graph(where, showAll) {                     // commits as rows (newest first) with a lane each, plus the refs on them
      const sv = S.server, far = where === 'remote', refs = {}, add = (sha, kind, name) => { if (sha) (refs[sha] = refs[sha] || []).push({ kind, name }); };
      if (far && !sv) return null;
      const b = branch(), h = far ? null : headSha(), tips = [];
      if (far) {
        Object.keys(sv.heads).sort().forEach(n => { add(sv.heads[n], 'branch', n); tips.push(sv.heads[n]); });
        Object.keys(sv.tags).sort().forEach(n => { add(peel(sv.tags[n]), 'tag', n); tips.push(peel(sv.tags[n])); });
      } else {
        if (h && !b) add(h, 'head', 'HEAD');
        Object.keys(S.heads).sort((x, y) => (x === b ? -1 : y === b ? 1 : x < y ? -1 : 1)).forEach(n => add(S.heads[n], n === b ? 'current' : 'branch', n));
        Object.keys(S.remotes).sort().forEach(n => add(S.remotes[n], 'remote', n));
        Object.keys(S.tags).sort().forEach(n => add(peel(S.tags[n]), 'tag', n));
        S.stash.forEach((s, i) => add(s, 'stash', `stash@{${i}}`));
        tips.push(h, ...Object.values(S.heads), ...Object.values(S.remotes), ...Object.values(S.tags).map(peel));
      }
      const live = new Set(); tips.filter(Boolean).forEach(t => ancestors(t).forEach(c => live.add(c)));
      const set = new Set(live);
      if (!far) { S.stash.forEach(s => set.add(s)); if (showAll) Object.keys(S.local).forEach(s => { if (S.objects[s].type === 'commit' && !S.objects[s].message.startsWith('index on ')) set.add(s); }); }
      const lanes = [], rows = []; let width = 0;
      for (const id of bySeq(set)) {
        const o = S.objects[id], before = lanes.slice(), joins = [], forks = [];
        let lane = lanes.indexOf(id);
        if (lane < 0) { lane = lanes.indexOf(null); if (lane < 0) lane = lanes.length; }
        lanes.forEach((w, k) => { if (w === id && k !== lane) { joins.push(k); lanes[k] = null; } });
        lanes[lane] = null;
        o.parents.filter(p => set.has(p)).forEach((p, n) => {
          if (n === 0) { lanes[lane] = p; return; }      // the first parent continues straight down in the same lane
          let k = lanes.indexOf(p);
          if (k < 0) { k = lanes.indexOf(null); if (k < 0) k = lanes.length; lanes[k] = p; }
          if (k !== lane) forks.push(k);
        });
        while (lanes.length && lanes[lanes.length - 1] == null) lanes.pop();
        width = Math.max(width, before.length, lanes.length, lane + 1);
        rows.push({ sha: id, lane, before, after: lanes.slice(), joins, forks, subject: subject(id), author: o.author.name, parents: o.parents.length, refs: refs[id] || [], dim: !live.has(id), head: id === h });
      }
      return { rows, width, empty: far ? !Object.keys(sv.heads).length : !h };
    }
    function objects() {                                 // everything in .git/objects, with what still reaches it
      const live = closure([headSha(), ...Object.values(S.heads), ...Object.values(S.remotes), ...Object.values(S.tags), ...S.stash, ...Object.values(idx())]);
      const logged = closure(S.reflog.map(e => e.sha)), names = {};
      Object.keys(S.local).forEach(s => { const o = S.objects[s]; if (o.type === 'tree') o.entries.forEach(e => { names[e.sha] = names[e.sha] || e.name + (e.mode === '40000' ? '/' : ''); }); });
      Object.keys(S.index).forEach(p => { const e = S.index[p]; if (typeof e === 'string' && !names[e]) names[e] = p.split('/').pop(); });
      return Object.keys(S.local).map(s => {
        const o = S.objects[s];
        return { sha: s, type: o.type, state: live[s] ? 'live' : logged[s] ? 'reflog' : 'loose', label: o.type === 'commit' ? subject(s) : o.type === 'tag' ? o.name : names[s] || (o.type === 'tree' ? 'project root' : '') };
      });
    }
    function inspect(sha) {                              // one object, the way git cat-file -p prints it, plus a commit's whole snapshot
      const o = S.objects[sha]; if (!o) return null;
      const info = { sha, type: o.type, size: o.size, local: !!S.local[sha], path: `.git/objects/${sha.slice(0, 2)}/${sha.slice(2)}`, lines: pretty(sha) };
      if (o.type !== 'commit') return info;
      const prev = o.parents[0] ? closure([S.objects[o.parents[0]].tree]) : {};
      const walk = (id, name) => { const t = S.objects[id]; return { sha: id, name, type: t.type, shared: !!prev[id], kids: t.type === 'tree' ? t.entries.map(e => walk(e.sha, e.name)) : [] }; };
      return Object.assign(info, { parents: o.parents, tree: walk(o.tree, ''), subject: subject(sha) });
    }
    function prompt() {
      const op = S.op, h = headSha();
      const tag = !op ? '' : op.kind === 'merge' ? '|MERGING' : op.kind === 'rebase' ? `|REBASE ${Math.min(op.done + 1, op.total)}/${op.total}` : op.kind === 'revert' ? '|REVERTING' : '|CHERRY-PICKING';
      return { init: S.init, branch: !S.init ? '' : S.HEAD.ref ? (op && op.kind === 'rebase' ? op.branch : S.HEAD.ref) + tag : op && op.kind === 'rebase' ? op.branch + tag : `(${short(h)}...)${tag}` };
    }
    function suggest() {                                 // a few sensible next commands for the current state
      if (!S.init) return Object.keys(S.wd).length ? ['git init', 'ls'] : ['git init', `git clone ${URL0}`];
      const st = status(), h = headSha(), b = branch(), op = S.op, s = [], files = Object.keys(S.wd).sort();
      if (op) return st.unmerged.length ? ['git status', `cat ${st.unmerged[0].path}`, `git add ${st.unmerged[0].path}`, `git ${op.kind} --abort`] : [op.kind === 'merge' ? 'git commit' : `git ${op.kind} --continue`, 'git status'];
      if (!files.length && !h) return ['echo "Hello Git" > notes.txt', 'git status'];
      if (st.untracked.length || st.unstaged.length) s.push('git status', 'git add .');
      if (st.unstaged.length) s.push('git diff', `git restore ${st.unstaged[0].path}`);
      if (st.staged.length) s.push(`git commit -m "${h ? 'Update ' + (st.staged[0].to || st.staged[0].path).split('/').pop() : 'First commit'}"`, 'git diff --staged', `git restore --staged ${st.staged[0].to || st.staged[0].path}`);
      if (s.length) return s.slice(0, 5);
      if (!h) return ['git status'];
      const t = b && tracking(b), others = Object.keys(S.heads).filter(n => n !== b), unmergedB = others.find(n => !isAnc(S.heads[n], h));
      if (t && t.behind) s.push('git pull');
      if (t && t.ahead && !t.behind) s.push('git push');
      if (unmergedB && (b === 'main' || b === 'master')) s.push(`git merge ${unmergedB}`);
      if (b && b !== 'main' && S.heads.main) s.push('git switch main');
      if (!others.length) s.push('git switch -c feature');
      if (files.length) s.push(`echo "another line" >> ${files.find(p => !p.startsWith('.')) || files[0]}`);
      if (!S.remote) s.push(`git remote add origin ${URL0}`); else if (b && !S.upstream[b]) s.push(`git push -u ${S.remote.name} ${b}`); else if (!t || (!t.ahead && !t.behind)) s.push('git fetch');
      s.push('git log --oneline');
      return s.slice(0, 5);
    }

    return {
      exec, edit, remove, teammate, view, graph, objects, inspect, prompt, suggest, gitFiles,
      get state() { return S; },
      snapshot: () => structuredClone(S),
      restore: snap => { S = structuredClone(snap); },
      reset: () => { S = fresh(); },
    };
  }

  root.createGitSim = createGitSim;
})(typeof window !== 'undefined' ? window : globalThis);
