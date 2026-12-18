/* Linux networking simulator engine, used by linux/linux-networking-simulator.html.
   An in-memory model of the kernel's packet path: network namespaces, veth pairs, a bridge with a forwarding
   database, ARP and the neighbour table, longest-prefix routing, nftables hooks, connection tracking, NAT,
   TTL and MTU checks, and TCP/UDP/ICMP endpoints. Commands change state; traffic walks through that state and
   leaves a trace of every decision. Nothing is scripted: break a table and the packet really gets lost.
   No DOM in here, so it also runs under Node for testing. */
(function (root) {
  'use strict';

  // ---------- IPv4 helpers ----------
  const ip2n = s => {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(s));
    if (!m || m.slice(1).some(x => +x > 255)) return null;
    return ((+m[1] << 24) | (+m[2] << 16) | (+m[3] << 8) | +m[4]) >>> 0;
  };
  const n2ip = n => [24, 16, 8, 0].map(b => (n >>> b) & 255).join('.');
  const mask = len => len === 0 ? 0 : (0xffffffff << (32 - len)) >>> 0;
  const netOf = (ip, len) => n2ip((ip2n(ip) & mask(len)) >>> 0);
  const inNet = (ip, net, len) => ((ip2n(ip) & mask(len)) >>> 0) === ((ip2n(net) & mask(len)) >>> 0);
  const cidr = s => {
    const [a, l] = String(s).split('/');
    const len = l === undefined ? 32 : +l;
    return ip2n(a) === null || !/^\d*$/.test(l ?? '') || len > 32 ? null : { ip: a, len };
  };
  const BCAST = 'ff:ff:ff:ff:ff:ff';
  const clone = x => structuredClone(x);
  const HOSTS = { red: '10.10.0.2', blue: '10.10.0.3', host: '10.10.0.1', isp: '203.0.113.1', web: '198.51.100.20', localhost: '127.0.0.1' };
  const PRIO = { raw: -300, mangle: -150, dstnat: -100, filter: 0, security: 50, srcnat: 100 };
  const CT_TO = { SYN_SENT: 120, SYN_RECV: 60, ESTABLISHED: 432000, FIN_WAIT: 120, LAST_ACK: 30, TIME_WAIT: 120, CLOSE: 10 };

  // Errors that end a command with a message, as the real tool would print it.
  class CmdError extends Error {}
  const fail = msg => { throw new CmdError(msg); };

  function createNetSim() {
    let S = null;      // the whole world: namespaces, links, clock
    let T = null;      // the trace of the command that is running
    let lastCaps = []; // what each interface saw during the last traffic command

    // ---------- Building blocks ----------
    const mkNs = (name, kind) => ({ name, kind, sysctl: { ip_forward: 0 }, routes: [], neigh: [], fdb: [], tables: [], ct: [], socks: [], pmtu: {} });
    const addLink = (ns, name, type, o = {}) => {
      const id = S.seq++;
      S.links[id] = { id, idx: o.idx ?? (Math.max(0, ...linksOf(ns).map(l => l.idx)) + 1), ns, name, type, mtu: type === 'lo' ? 65536 : 1500, up: false, mac: o.mac || (type === 'lo' ? '00:00:00:00:00:00' : `02:00:00:00:00:${id.toString(16).padStart(2, '0')}`), peer: null, master: null, addrs: [], rx: 0, tx: 0, ...o };
      return S.links[id];
    };
    const linksOf = ns => Object.values(S.links).filter(l => l.ns === ns).sort((a, b) => a.idx - b.idx);
    const link = (ns, name) => linksOf(ns).find(l => l.name === name);
    const pair = (a, b) => { a.peer = b.id; b.peer = a.id; };
    const carrier = l => {
      if (!l.up) return false;
      if (l.type === 'lo') return true;
      if (l.type === 'bridge') return Object.values(S.links).some(p => p.master === l.id && carrier(p));
      const p = S.links[l.peer];
      return !!(p && p.up);
    };
    const localIps = ns => linksOf(ns).flatMap(l => l.addrs.map(a => ({ ip: a.ip, dev: l })));
    const macOwner = (mac, st = S) => {
      if (mac === BCAST) return 'everyone on the link';
      const l = Object.values(st.links).find(x => x.mac === mac);
      return l ? `${l.ns} ${l.name}` : '';
    };

    // Connected routes follow addresses and link state, exactly as the kernel does it.
    const connect = (l, a) => {
      const N = S.ns[l.ns], dst = netOf(a.ip, a.len);
      if (l.type === 'lo' || a.len === 32) return;
      if (!N.routes.some(r => r.dst === dst && r.len === a.len && r.dev === l.name)) N.routes.push({ dst, len: a.len, via: null, dev: l.name, src: a.ip, proto: 'kernel', metric: 0, id: S.seq++ });
    };
    const setUp = (l, up) => {
      const N = S.ns[l.ns];
      if (l.up === up) return;
      l.up = up;
      if (up) l.addrs.forEach(a => connect(l, a));
      else {
        N.routes = N.routes.filter(r => r.dev !== l.name);
        N.neigh = N.neigh.filter(e => e.dev !== l.name);
        N.fdb = N.fdb.filter(e => e.port !== l.id);
      }
    };
    const addAddr = (l, ip, len) => { l.addrs.push({ ip, len }); if (l.up) connect(l, { ip, len }); };

    function base() {
      S = { clock: 0, seq: 1, eph: 41000, pid: 900, icmpId: 7, ns: {}, links: {}, cons: {} };
      for (const [n, k] of [['host', 'machine'], ['red', 'netns'], ['blue', 'netns'], ['isp', 'remote'], ['web', 'remote']]) {
        S.ns[n] = mkNs(n, k);
        const lo = addLink(n, 'lo', 'lo'); lo.addrs.push({ ip: '127.0.0.1', len: 8 }); lo.up = true;
      }
      const L = {};
      const mk = (ns, name, type, mac, ...addrs) => { const l = L[`${ns}.${name}`] = addLink(ns, name, type, { mac }); l.up = true; addrs.forEach(a => { const c = cidr(a); addAddr(l, c.ip, c.len); }); return l; };
      mk('host', 'eth0', 'phys', '02:00:cb:00:71:0a', '203.0.113.10/24');
      mk('host', 'br0', 'bridge', '02:00:0a:0a:00:01', '10.10.0.1/24');
      mk('host', 'veth-red', 'veth', '02:00:00:00:00:a1').master = L['host.br0'].id;
      mk('host', 'veth-blue', 'veth', '02:00:00:00:00:a2').master = L['host.br0'].id;
      mk('red', 'eth0', 'veth', '02:00:0a:0a:00:02', '10.10.0.2/24');
      mk('blue', 'eth0', 'veth', '02:00:0a:0a:00:03', '10.10.0.3/24');
      mk('isp', 'lan', 'phys', '02:00:cb:00:71:01', '203.0.113.1/24');
      mk('isp', 'wan', 'phys', '02:00:c6:33:64:01', '198.51.100.1/24');
      mk('web', 'eth0', 'phys', '02:00:c6:33:64:14', '198.51.100.20/24');
      pair(L['host.veth-red'], L['red.eth0']); pair(L['host.veth-blue'], L['blue.eth0']);
      pair(L['host.eth0'], L['isp.lan']); pair(L['isp.wan'], L['web.eth0']);
      const def = (ns, via, dev) => S.ns[ns].routes.push({ dst: '0.0.0.0', len: 0, via, dev, src: null, proto: 'static', metric: 0, id: S.seq++ });
      def('host', '203.0.113.1', 'eth0'); def('red', '10.10.0.1', 'eth0'); def('blue', '10.10.0.1', 'eth0'); def('web', '198.51.100.1', 'eth0');
      S.ns.host.sysctl.ip_forward = 1; S.ns.isp.sysctl.ip_forward = 1;
      const listen = (ns, port, prog) => S.ns[ns].socks.push({ kind: 'listen', ip: '0.0.0.0', port, prog, pid: S.pid++ });
      listen('blue', 80, 'nginx'); listen('web', 80, 'nginx'); listen('host', 22, 'sshd');
      [
        'nft add table ip nat',
        "nft add chain ip nat prerouting '{ type nat hook prerouting priority dstnat; policy accept; }'",
        "nft add chain ip nat postrouting '{ type nat hook postrouting priority srcnat; policy accept; }'",
        'nft add rule ip nat prerouting iifname eth0 tcp dport 8080 dnat to 10.10.0.3:80',
        'nft add rule ip nat postrouting ip saddr 10.10.0.0/24 oifname eth0 masquerade',
        'nft add table ip filter',
        "nft add chain ip filter forward '{ type filter hook forward priority filter; policy drop; }'",
        'nft add rule ip filter forward ct state established,related accept',
        'nft add rule ip filter forward iifname br0 oifname eth0 accept',
        'nft add rule ip filter forward iifname eth0 ip daddr 10.10.0.3 tcp dport 80 accept',
      ].forEach(c => one(c, 'host'));
    }

    // ---------- Trace ----------
    const begin = silent => { T = { events: [], trips: [], caps: [], inbox: [], silent, seen: new Set(), t: 0, depth: 0 }; };
    const trip = (pkt, label, dir) => { pkt.trip = T.trips.length; T.trips.push({ id: pkt.trip, label, dir }); return pkt; };
    const view = p => p && ({ eth: p.eth && { ...p.eth }, arp: p.arp && { ...p.arp }, ip: p.ip && { ...p.ip }, l4: p.l4 && clone(p.l4), label: label(p) });
    const label = p => p.arp ? (p.arp.op === 1 ? 'ARP who-has' : 'ARP reply')
      : p.l4.proto === 'icmp' ? ({ 'echo-request': 'ICMP echo', 'echo-reply': 'ICMP reply' }[p.l4.type] || 'ICMP error')
      : p.l4.proto === 'udp' ? 'UDP' : 'TCP ' + ({ S: 'SYN', 'S.': 'SYN-ACK', '.': 'ACK', 'P.': p.l4.data || 'DATA', 'F.': 'FIN', R: 'RST', 'R.': 'RST' }[p.l4.flags] || p.l4.flags);
    function emit(ns, loc, o, pkt) {
      if (T.silent) return;
      if (T.events.length > 1500) fail('simulator: this packet is going in circles, stopping the trace');
      const at = `${ns}:${loc}`, tr = pkt && T.trips[pkt.trip];
      const key = [at, o.fn, o.kind, tr && tr.dir, pkt && (pkt.arp ? 'arp' : pkt.l4 && pkt.l4.proto), (o.changed || []).join()].join('|');
      T.events.push({ ns, at, kind: 'info', changed: [], ...o, pkt: view(pkt), trip: pkt ? pkt.trip : null, repeat: T.seen.has(key), snap: clone(S) });
      T.seen.add(key);
    }
    const cap = (l, dir, p) => { T.t += 37; T.caps.push({ ns: l.ns, dev: l.name, dir, t: T.t, line: dumpLine(p), eth: { ...p.eth } }); };
    function dumpLine(p) {
      if (p.arp) return p.arp.op === 1 ? `ARP, Request who-has ${p.arp.tpa} tell ${p.arp.spa}, length 28` : `ARP, Reply ${p.arp.spa} is-at ${p.arp.sha}, length 28`;
      const { src, dst, len } = p.ip, l = p.l4;
      if (l.proto === 'icmp') {
        const b = `IP ${src} > ${dst}: ICMP `;
        if (l.type.startsWith('echo')) return `${b}${l.type.replace('-', ' ')}, id ${l.id}, seq ${l.seq}, length ${len - 20}`;
        if (l.type === 'time-exceeded') return `${b}time exceeded in-transit, length ${len - 20}`;
        const w = l.code === 'frag-needed' ? `${l.inner.dst} unreachable - need to frag (mtu ${l.mtu})` : l.code === 'port-unreachable' ? `${l.inner.dst} ${l.inner.proto} port ${l.inner.dport} unreachable` : `${l.code === 'net-unreachable' ? 'net' : 'host'} ${l.inner.dst} unreachable`;
        return `${b}${w}, length ${len - 20}`;
      }
      if (l.proto === 'udp') return `IP ${src}.${l.sport} > ${dst}.${l.dport}: UDP, length ${len - 28}`;
      return `IP ${src}.${l.sport} > ${dst}.${l.dport}: Flags [${l.flags}], length ${l.flags.includes('S') ? 0 : Math.max(0, len - 40)}${l.data ? ': HTTP: ' + l.data : ''}`;
    }

    // ---------- Routing ----------
    function lookup(ns, dst) {
      const N = S.ns[ns], own = localIps(ns).find(a => a.ip === dst), lo = linksOf(ns).find(l => l.type === 'lo');
      if (own || inNet(dst, '127.0.0.0', 8)) {
        if (!own && !(lo && lo.up)) return null;
        if (own && own.dev.type === 'lo' && !lo.up) return null;
        return { type: 'local', dev: lo, via: null, src: dst, key: 'local', text: `local ${dst} dev lo table local` };
      }
      const hits = N.routes.filter(r => inNet(dst, r.dst, r.len)).sort((a, b) => b.len - a.len || a.metric - b.metric);
      if (!hits.length) return null;
      const r = hits[0], dev = link(ns, r.dev);
      const src = r.src || (dev.addrs.find(a => r.via && inNet(r.via, a.ip, a.len)) || dev.addrs[0] || (localIps(ns).find(a => a.dev.type !== 'lo') || {})).ip || null;
      return { type: 'unicast', dev, via: r.via, src, route: r, key: r.id, others: hits.slice(1).map(h => h.id), text: routeText(r) };
    }
    const routeText = r => `${r.len === 0 ? 'default' : r.dst + (r.len === 32 ? '' : '/' + r.len)}${r.via ? ' via ' + r.via : ''} dev ${r.dev}`;

    // ---------- Netfilter: hooks, conntrack, NAT ----------
    const chainsAt = (N, h) => N.tables.flatMap(t => t.chains.filter(c => c.hook === h).map(c => ({ ...c, t, ref: c }))).sort((a, b) => a.prio - b.prio);
    const ctActive = N => N.tables.some(t => t.chains.some(c => c.type === 'nat' || c.rules.some(r => /\bct state\b/.test(r.text))));
    const tuple = p => ({ proto: p.l4.proto, src: p.ip.src, dst: p.ip.dst, sport: p.l4.proto === 'icmp' ? p.l4.id : p.l4.sport, dport: p.l4.proto === 'icmp' ? p.l4.id : p.l4.dport });
    const inv = t => ({ proto: t.proto, src: t.dst, dst: t.src, sport: t.dport, dport: t.sport });
    const same = (a, b) => a.proto === b.proto && a.src === b.src && a.dst === b.dst && a.sport === b.sport && a.dport === b.dport;
    const isErr = p => p.l4.proto === 'icmp' && !p.l4.type.startsWith('echo');
    const tstr = t => t.proto === 'icmp' ? `${t.src} → ${t.dst} id ${t.sport}` : `${t.src}:${t.sport} → ${t.dst}:${t.dport}`;

    function ctTrack(N, p, notes) {
      if (isErr(p)) {
        const i = p.l4.inner;
        for (const e of N.ct) {
          const origDir = same(i, e.orig) || same(i, inv(e.reply)) || same(i, { ...e.orig, dst: e.reply.src, dport: e.reply.sport });
          const replyDir = !origDir && (same(i, e.reply) || same(i, inv(e.orig)));
          if (!origDir && !replyDir) continue;
          const to = origDir ? e.orig : e.reply, changed = p.ip.dst !== to.src;
          p.ip.dst = to.src; p.l4.inner = { ...to };
          p.ct = { id: e.id, state: 'related', err: true };
          notes.push(`conntrack: this ICMP error quotes a flow it knows (${tstr(e.orig)}), so its state is related${changed ? ', and the destination is translated back to ' + to.src : ''}.`);
          return changed ? ['ip.dst'] : [];
        }
        p.ct = { id: null, state: 'invalid' }; return [];
      }
      const t = tuple(p);
      let e = N.ct.find(x => same(x.orig, t)), dir = 'orig';
      if (!e) { e = N.ct.find(x => same(x.reply, t)); dir = 'reply'; }
      if (!e) {
        if (t.proto === 'icmp' && p.l4.type === 'echo-reply') { p.ct = { id: null, state: 'invalid' }; return []; }
        if (t.proto === 'tcp' && p.l4.flags !== 'S' && /R/.test(p.l4.flags)) { p.ct = { id: null, state: 'invalid' }; return []; }
        e = { id: S.seq++, orig: t, reply: inv(t), seen: false, st: t.proto === 'tcp' ? 'SYN_SENT' : '', at: S.clock, confirmed: false };
        N.ct.push(e); dir = 'orig';
        notes.push(`conntrack: first packet of a flow it has not seen, so the state is new.`);
      } else {
        if (dir === 'reply') e.seen = true;
        notes.push(`conntrack: belongs to a known flow, state ${e.seen ? 'established' : 'new'}${dir === 'reply' ? ' (reply direction)' : ''}.`);
      }
      e.at = S.clock;
      if (t.proto === 'tcp') {
        const f = p.l4.flags;
        if (f.startsWith('R')) e.st = 'CLOSE';
        else if (f === 'S.') e.st = 'SYN_RECV';
        else if (f.startsWith('F')) e.st = e.st === 'FIN_WAIT' ? 'LAST_ACK' : 'FIN_WAIT';
        else if (e.st === 'SYN_RECV' && dir === 'orig') e.st = 'ESTABLISHED';
        else if (e.st === 'LAST_ACK') e.st = 'TIME_WAIT';
      }
      p.ct = { id: e.id, dir, state: e.seen ? 'established' : 'new' };
      return [];
    }
    function natApply(N, h, p) {
      const e = p.ct && !p.ct.err && N.ct.find(x => x.id === p.ct.id);
      if (!e) return [];
      const ch = [], dstSide = h === 'prerouting' || h === 'output', icmp = p.l4.proto === 'icmp';
      const set = (ipf, portf, ip, port) => { if (p.ip[ipf] !== ip) { p.ip[ipf] = ip; ch.push('ip.' + ipf); } if (!icmp && p.l4[portf] !== port) { p.l4[portf] = port; ch.push('l4.' + portf); } };
      if (p.ct.dir === 'orig') dstSide ? set('dst', 'dport', e.reply.src, e.reply.sport) : set('src', 'sport', e.reply.dst, e.reply.dport);
      else dstSide ? set('dst', 'dport', e.orig.src, e.orig.sport) : set('src', 'sport', e.orig.dst, e.orig.dport);
      return ch;
    }
    const matches = (r, p, io) => r.match.every(m => {
      const v = { iifname: io.iif, oifname: io.oif, 'ip saddr': p.ip.src, 'ip daddr': p.ip.dst, proto: p.l4.proto, 'icmp type': p.l4.proto === 'icmp' ? p.l4.type : null, sport: p.l4.sport, dport: p.l4.dport, 'ct state': p.ct && p.ct.state }[m.k];
      if (m.l4 && m.l4 !== p.l4.proto) return false;
      const hit = m.vals.some(x => m.k.startsWith('ip ') ? v && inNet(v, x.ip, x.len) : String(v) === String(x));
      return m.neg ? !hit : hit;
    });

    // Runs every chain registered at one hook, in priority order. Returns true when the packet may continue.
    function hook(ns, h, p, io) {
      const N = S.ns[ns], chains = chainsAt(N, h), notes = [], loc = { prerouting: 'pre', input: 'input', forward: 'forward', output: 'output', postrouting: 'post' }[h];
      const dstSide = h === 'prerouting' || h === 'output', natSide = h !== 'forward';
      let changed = [], table = null, verdict = 'accept', reject = null, natDone = false;
      const nat = () => { if (natDone || !natSide) return; natDone = true; const c = natApply(N, h, p); if (c.length) { changed.push(...c); const d = c.some(x => /dst|dport/.test(x)); if (p.ct.dir === 'reply') notes.push(`NAT: the mapping stored in conntrack is applied in reverse, so the ${d ? 'destination' : 'source'} becomes ${d ? addr(p, 'dst') : addr(p, 'src')}.`); table ||= { ns, tab: 'ct', key: p.ct.id }; } };
      if (dstSide && ctActive(N)) { changed.push(...ctTrack(N, p, notes)); if (p.ct.id) table = { ns, tab: 'ct', key: p.ct.id }; }
      for (const c of chains) {
        if (natSide && !natDone && c.type === 'filter' && c.prio > (dstSide ? -100 : 100)) nat();
        if (c.type === 'nat') {
          const e = p.ct && N.ct.find(x => x.id === p.ct.id), isNew = e && !e.confirmed && p.ct.dir === 'orig' && !p.ct.err;
          if (!isNew) continue;
          const r = c.ref.rules.find(x => matches(x, p, io));
          if (!r) continue;
          r.n++;
          if (r.v.t === 'dnat' && dstSide) { e.reply.src = r.v.ip; if (r.v.port) e.reply.sport = r.v.port; e.nat = 'dnat'; notes.push(`nat: rule “${r.text}” matched, so the destination becomes ${r.v.ip}${r.v.port ? ':' + r.v.port : ''}. The mapping is stored in conntrack.`); }
          if (r.v.t === 'snat' && !dstSide) {
            e.reply.dst = r.v.ip || (link(ns, io.oif).addrs[0] || {}).ip;
            while (N.ct.some(x => x !== e && same(x.reply, e.reply))) e.reply.dport++;
            e.nat = e.nat || 'snat';
            notes.push(`nat: rule “${r.text}” matched, so the source becomes ${e.reply.dst}. The mapping is stored in conntrack.`);
          }
          if (r.v.t === 'drop') { verdict = 'drop'; }
          table = { ns, tab: 'nft', key: r.h, ct: e.id };
          nat();
        } else {
          const r = c.ref.rules.find(x => { const ok = matches(x, p, io); if (ok) x.n++; return ok && x.v.t !== 'continue'; });
          const v = r ? r.v.t : c.policy;
          table = { ns, tab: 'nft', key: r ? r.h : `policy:${c.t.name}:${c.name}` };
          notes.push(r ? `${c.t.name}/${c.name}: rule “${r.text}” matched.` : `${c.t.name}/${c.name}: no rule matched, so the chain policy decides: ${c.policy}.`);
          if (v !== 'accept') { verdict = v; reject = r && r.v.with; }
        }
        if (verdict !== 'accept') break;
      }
      if (verdict === 'accept') nat();
      const e = p.ct && N.ct.find(x => x.id === p.ct.id);
      if (verdict === 'accept' && e && (h === 'postrouting' || h === 'input')) e.confirmed = true;
      if (verdict !== 'accept' && e && !e.confirmed) N.ct = N.ct.filter(x => x !== e); // never confirmed, so never stored
      if (chains.length || notes.length || ns === 'host' || verdict !== 'accept') {
        const name = h.toUpperCase(), dead = verdict !== 'accept';
        emit(ns, loc, { fn: `NF_INET_${{ prerouting: 'PRE_ROUTING', input: 'LOCAL_IN', forward: 'FORWARD', output: 'LOCAL_OUT', postrouting: 'POST_ROUTING' }[h]}`, kind: dead ? 'drop' : 'hook', title: dead ? `${name}: the packet is ${verdict === 'drop' ? 'dropped' : 'rejected'}` : changed.length ? `${name}: the packet is rewritten` : `${name} hook`, text: (notes.join(' ') || 'No chain is registered at this hook, so the packet passes untouched.') + (verdict === 'drop' ? (h === 'output' && !isErr(p) ? ' Nothing leaves the machine.' : ' The sender is told nothing.') : ''), changed, table }, p);
      }
      if (verdict === 'reject') { if (reject === 'tcp reset' && p.l4.proto === 'tcp') sendTcp(ns, inv(tuple(p)), 'R.', 'RST', 'reply'); else icmpError(ns, p, 'destination-unreachable', 'port-unreachable'); }
      return verdict === 'accept';
    }
    const addr = (p, s) => p.l4.proto === 'icmp' ? p.ip[s] : `${p.ip[s]}:${p.l4[s === 'src' ? 'sport' : 'dport']}`;

    // ---------- Neighbours (ARP) ----------
    function resolve(ns, l, nh, p) {
      const N = S.ns[ns];
      let e = N.neigh.find(x => x.ip === nh && x.dev === l.name);
      if (e && e.mac && ['REACHABLE', 'STALE', 'DELAY', 'PERMANENT'].includes(e.state)) {
        const was = e.state;
        if (e.state === 'STALE') { e.state = 'DELAY'; e.at = S.clock; }
        emit(ns, l.name, { fn: 'neigh_resolve_output', kind: 'neigh', title: `Next hop ${nh} is in the neighbour table`, text: `Its MAC is ${e.mac} (${was}). The Ethernet header can be written without asking.${was === 'STALE' ? ' The entry is old, so the kernel uses it now and will re-check it in a few seconds (DELAY).' : ''}`, table: { ns, tab: 'neigh', key: nh } }, p);
        return e.mac;
      }
      if (!e) { e = { ip: nh, dev: l.name, mac: null, state: 'INCOMPLETE', at: S.clock }; N.neigh.push(e); }
      e.state = 'INCOMPLETE'; e.mac = null;
      emit(ns, l.name, { fn: 'neigh_resolve_output', kind: 'neigh', title: `Who has ${nh}?`, text: `The packet needs a destination MAC and the neighbour table has no answer for ${nh}. The packet waits in a small queue while ARP asks the link.`, table: { ns, tab: 'neigh', key: nh } }, p);
      const spa = (l.addrs.find(a => inNet(nh, a.ip, a.len)) || l.addrs[0] || { ip: p.ip.src || '0.0.0.0' }).ip;
      const q = trip({ eth: { src: l.mac, dst: BCAST, type: 'ARP' }, arp: { op: 1, sha: l.mac, spa, tha: '00:00:00:00:00:00', tpa: nh } }, `ARP: who has ${nh}?`, 'req');
      emit(ns, l.name, { fn: 'arp_send', kind: 'arp', title: 'ARP request, broadcast', text: `“Who has ${nh}? Tell ${spa}.” It goes to ${BCAST}, so every device on this link receives it.` }, q);
      xmit(l, q);
      if (e.state === 'REACHABLE') {
        emit(ns, l.name, { fn: 'neigh_update', kind: 'neigh', title: 'The waiting packet is released', text: `${nh} is at ${e.mac}. The queued packet gets its Ethernet header and leaves.`, table: { ns, tab: 'neigh', key: nh } }, p);
        return e.mac;
      }
      e.state = 'FAILED'; S.clock += 3;
      emit(ns, l.name, { fn: 'arp_error_report', kind: 'drop', title: `Nobody answered for ${nh}`, text: `Three requests, one second apart, and no reply. The entry becomes FAILED and the waiting packet is discarded. The sender gets “host unreachable”.`, table: { ns, tab: 'neigh', key: nh } }, p);
      return null;
    }
    function arpRcv(l, f) {
      const N = S.ns[l.ns], a = f.arp;
      if (a.op === 1) {
        if (!localIps(l.ns).some(x => x.ip === a.tpa)) { emit(l.ns, l.name, { fn: 'arp_process', kind: 'info', title: 'Not my address', text: `${l.ns} does not own ${a.tpa}, so it ignores the question.` }, f); return; }
        let e = N.neigh.find(x => x.ip === a.spa && x.dev === l.name);
        if (!e) { e = { ip: a.spa, dev: l.name }; N.neigh.push(e); }
        e.mac = a.sha; e.state = 'STALE'; e.at = S.clock;
        emit(l.ns, l.name, { fn: 'arp_process', kind: 'arp', title: 'That is my address', text: `${l.ns} owns ${a.tpa}. It first notes who asked (${a.spa} is at ${a.sha}), then answers the asker directly.`, table: { ns: l.ns, tab: 'neigh', key: a.spa } }, f);
        xmit(l, trip({ eth: { src: l.mac, dst: a.sha, type: 'ARP' }, arp: { op: 2, sha: l.mac, spa: a.tpa, tha: a.sha, tpa: a.spa } }, `ARP reply from ${a.tpa}`, 'reply'));
      } else {
        const e = N.neigh.find(x => x.ip === a.spa && x.dev === l.name);
        if (e) { e.mac = a.sha; e.state = 'REACHABLE'; e.at = S.clock; }
        emit(l.ns, l.name, { fn: 'arp_process', kind: 'arp', title: 'Answer received', text: `${a.spa} is at ${a.sha}. The entry becomes REACHABLE.`, table: { ns: l.ns, tab: 'neigh', key: a.spa } }, f);
      }
    }

    // ---------- Devices and the bridge ----------
    const dead = (l, title, text, p, fn = 'kfree_skb', table) => emit(l.ns, l.name, { fn, kind: 'drop', title, text, table }, p);
    function xmit(l, f) {
      if (++T.depth > 400) fail('simulator: forwarding loop detected, stopping');
      try {
        if (!l.up) return dead(l, `${l.name} is down`, 'The interface is administratively down. Nothing can leave through it.', f, 'dev_queue_xmit', { ns: l.ns, tab: 'link', key: l.name });
        l.tx++; cap(l, 'Out', f);
        if (l.type === 'bridge') return bridgeOut(l, null, f);
        if (l.type === 'lo') { l.rx++; cap(l, 'In', f); delete f.ct; return ipRcv(l, f); }
        const p = S.links[l.peer];
        if (!p || !p.up) return dead(l, 'No carrier', `The other end of ${l.name} is ${p ? 'down' : 'missing'}, so the frame goes nowhere.`, f, 'dev_queue_xmit', { ns: l.ns, tab: 'link', key: l.name });
        delete f.ct;
        emit(p.ns, p.name, { fn: p.type === 'veth' ? 'veth_xmit' : 'napi_gro_receive', kind: 'hop', title: p.type === 'veth' ? `Across the veth pair to ${p.ns}` : `Over the wire to ${p.ns}`, text: p.type === 'veth' ? `What ${l.ns} transmits on ${l.name}, ${p.ns} receives on ${p.name}. No hardware: the same buffer moves to the peer’s receive queue in memory.` : `The frame leaves ${l.ns} ${l.name} and arrives at ${p.ns} ${p.name}. On real hardware this is DMA, an interrupt and a NAPI poll.` }, f);
        rx(p, f);
      } finally { T.depth--; }
    }
    function rx(l, f) {
      l.rx++; cap(l, 'In', f);
      if (l.master) return bridgeIn(l, f);
      if (f.eth.dst !== l.mac && f.eth.dst !== BCAST) return dead(l, 'Not addressed to this MAC', `The frame is for ${f.eth.dst}. ${l.name} is ${l.mac}, so the kernel discards it (PACKET_OTHERHOST).`, f, 'ip_rcv');
      f.arp ? arpRcv(l, f) : ipRcv(l, f);
    }
    function bridgeIn(port, f) {
      const br = S.links[port.master], N = S.ns[port.ns];
      if (!br.up) return dead(br, `${br.name} is down`, 'The bridge device is down, so it forwards nothing.', f, 'br_handle_frame', { ns: port.ns, tab: 'link', key: br.name });
      let e = N.fdb.find(x => x.mac === f.eth.src), learned = false;
      if (!e) { e = { mac: f.eth.src, port: port.id, br: br.id, at: S.clock }; N.fdb.push(e); learned = true; }
      e.port = port.id; e.at = S.clock;
      cap(br, 'In', f);
      bridgeOut(br, port, f, learned ? `Learned: ${f.eth.src} lives behind ${port.name}. ` : '');
    }
    function bridgeOut(br, from, f, pre = '') {
      const N = S.ns[br.ns], ports = Object.values(S.links).filter(x => x.master === br.id && x !== from && x.up), dst = f.eth.dst;
      const up = () => { f.arp ? arpRcv(br, f) : ipRcv(br, f); };
      if (dst === br.mac) {
        emit(br.ns, br.name, { fn: 'br_pass_frame_up', kind: 'bridge', title: 'For the bridge itself: up to the host', text: `${pre}The destination MAC is ${br.name}’s own, so the frame leaves the switch and enters the host’s IP stack as if it arrived on ${br.name}.`, table: { ns: br.ns, tab: 'fdb', key: f.eth.src } }, f);
        return up();
      }
      const e = N.fdb.find(x => x.mac === dst && x.br === br.id), out = e && S.links[e.port];
      if (out && out !== from) {
        emit(br.ns, br.name, { fn: 'br_forward', kind: 'bridge', title: 'Switched by MAC address', text: `${pre}The forwarding database says ${dst} is behind ${out.name}. The frame goes out of that port only. No IP lookup happens here.`, table: { ns: br.ns, tab: 'fdb', key: dst } }, f);
        return xmit(out, f);
      }
      const why = dst === BCAST ? 'Broadcast' : 'Unknown destination MAC';
      emit(br.ns, br.name, { fn: 'br_flood', kind: 'bridge', title: `${why}: flooded`, text: `${pre}The frame is copied to every port except the one it came from${dst === BCAST && from ? `, and to the host itself through ${br.name}` : ''}.`, table: { ns: br.ns, tab: 'fdb', key: f.eth.src } }, f);
      // Copies that will be ignored go first, so the story ends with the one that is answered.
      const owns = p => f.arp && S.links[p.peer] && localIps(S.links[p.peer].ns).some(x => x.ip === f.arp.tpa);
      const jobs = ports.map(p => ({ go: () => xmit(p, { ...clone(f) }), last: owns(p) }));
      if (dst === BCAST && from) jobs.push({ go: up, last: f.arp && localIps(br.ns).some(x => x.ip === f.arp.tpa) });
      jobs.sort((a, b) => !!a.last - !!b.last).forEach(j => j.go());
    }

    // ---------- IP input, forwarding, output ----------
    function ipRcv(l, p) {
      const ns = l.ns, N = S.ns[ns];
      if (!hook(ns, 'prerouting', p, { iif: l.name })) return;
      const r = lookup(ns, p.ip.dst), tab = { ns, tab: 'route', key: r ? r.key : null };
      if (!r) {
        emit(ns, 'route', { fn: 'ip_route_input', kind: 'drop', title: `No route to ${p.ip.dst}`, text: `${ns} has no matching route${/^10\./.test(p.ip.dst) && S.ns[ns].kind === 'remote' ? '. This is a private address, and routers on the internet do not carry routes for it' : ''}. The packet is discarded.`, table: tab }, p);
        return icmpError(ns, p, 'destination-unreachable', 'net-unreachable');
      }
      if (r.type === 'local') {
        if (l.type !== 'lo') emit(ns, 'route', { fn: 'ip_route_input', kind: 'route', title: 'Routing decision: it is for me', text: `${p.ip.dst} is one of ${ns}’s own addresses (the local table). Next stop: INPUT, then the transport layer.`, table: tab }, p);
        if (!hook(ns, 'input', p, { iif: l.name })) return;
        return l4Rcv(ns, p);
      }
      if (!N.sysctl.ip_forward) return emit(ns, 'route', { fn: 'ip_route_input', kind: 'drop', title: 'Not mine, and I am not a router', text: `${p.ip.dst} is not a local address and net.ipv4.ip_forward is 0. The kernel silently discards the packet.`, table: { ns, tab: 'sysctl', key: 'ip_forward' } }, p);
      emit(ns, 'route', { fn: 'ip_route_input', kind: 'route', title: 'Routing decision: pass it on', text: `${p.ip.dst} is not local. The longest matching prefix is “${r.text}”, and ip_forward is 1, so this machine acts as a router.`, table: tab }, p);
      if (p.ip.ttl <= 1) {
        emit(ns, 'forward', { fn: 'ip_forward', kind: 'drop', title: 'TTL has run out', text: `The TTL is ${p.ip.ttl}. A router may not forward it any further, so it discards the packet and reports “time exceeded” to the sender.` }, p);
        return icmpError(ns, p, 'time-exceeded', 'ttl');
      }
      if (p.ip.len > r.dev.mtu && p.ip.df) {
        emit(ns, 'forward', { fn: 'ip_forward', kind: 'drop', title: 'Too big for the next link', text: `The packet is ${p.ip.len} bytes, ${r.dev.name} carries at most ${r.dev.mtu}, and the Don’t Fragment flag is set. It is discarded, and ICMP “fragmentation needed, MTU ${r.dev.mtu}” goes back to the sender.`, table: { ns, tab: 'link', key: r.dev.name } }, p);
        return icmpError(ns, p, 'destination-unreachable', 'frag-needed', { mtu: r.dev.mtu });
      }
      p.ip.ttl--;
      emit(ns, 'forward', { fn: 'ip_forward', kind: 'route', title: `TTL ${p.ip.ttl + 1} becomes ${p.ip.ttl}`, text: 'Every router lowers the time-to-live by one. This is what stops a routing loop from lasting forever.', changed: ['ip.ttl'] }, p);
      if (!hook(ns, 'forward', p, { iif: l.name, oif: r.dev.name })) return;
      const res = finish(ns, p, r);
      if (res.err === 'EHOSTUNREACH') icmpError(ns, p, 'destination-unreachable', 'host-unreachable');
    }
    function finish(ns, p, r) {
      const out = r.type === 'local' ? 'lo' : r.dev.name;
      if (!hook(ns, 'postrouting', p, { oif: out })) return { err: 'DROP' };
      if (r.type === 'local') {
        if (!r.dev.up) { dead(r.dev, 'lo is down', 'Traffic to your own address travels through the loopback device, and it is down.', p, 'dev_queue_xmit', { ns, tab: 'link', key: 'lo' }); return { err: 'DROP' }; }
        p.eth = { src: r.dev.mac, dst: r.dev.mac, type: 'IPv4' };
        emit(ns, 'lo', { fn: 'loopback_xmit', kind: 'hop', title: 'Through lo, straight back up', text: 'The destination is this machine, so the packet is handed to the loopback device and immediately received again. No wire, no ARP.' }, p);
        xmit(r.dev, p); return {};
      }
      const nh = r.via || p.ip.dst, mac = resolve(ns, r.dev, nh, p);
      if (!mac) return { err: 'EHOSTUNREACH' };
      p.eth = { src: r.dev.mac, dst: mac, type: 'IPv4' };
      emit(ns, r.dev.name, { fn: 'dev_queue_xmit', kind: 'xmit', title: 'Ethernet header written, frame sent', text: `To MAC ${mac} (${macOwner(mac)}). ${r.via ? `The IP destination is still ${p.ip.dst}; only the envelope for this one link names the gateway.` : 'The destination is on this link, so the MAC belongs to the final machine.'}`, changed: ['eth.src', 'eth.dst'], table: { ns, tab: 'neigh', key: nh } }, p);
      xmit(r.dev, p); return {};
    }
    // A packet created in this namespace. Returns the error the sending program would see, if any.
    function output(ns, p) {
      const r = lookup(ns, p.ip.dst);
      if (!r) { emit(ns, 'route', { fn: 'ip_route_output_flow', kind: 'drop', title: `No route to ${p.ip.dst}`, text: 'No line in the routing table matches and there is no default route. The system call fails at once with “Network is unreachable”. No packet is ever sent.', table: { ns, tab: 'route', key: null } }, p); return { err: 'ENETUNREACH' }; }
      if (!p.ip.src) p.ip.src = r.src;
      emit(ns, 'route', { fn: 'ip_route_output_flow', kind: 'route', title: r.type === 'local' ? 'Routing decision: my own address' : r.via ? `Routing decision: via the gateway ${r.via}` : 'Routing decision: directly reachable', text: r.type === 'local' ? `${p.ip.dst} belongs to this namespace, so the packet will be delivered through lo.` : `The most specific match is “${r.text}”. ${r.via ? `The next hop is ${r.via}.` : 'There is no gateway in that line, so the next hop is the destination itself.'} Source address: ${p.ip.src}.`, table: { ns, tab: 'route', key: r.key } }, p);
      const mtu = r.type === 'local' ? r.dev.mtu : Math.min(r.dev.mtu, S.ns[ns].pmtu[p.ip.dst] || 1e9);
      if (p.ip.len > mtu && p.ip.df) { emit(ns, 'route', { fn: 'ip_append_data', kind: 'drop', title: 'Bigger than the path allows', text: `The packet would be ${p.ip.len} bytes and the known limit towards ${p.ip.dst} is ${mtu}. With Don’t Fragment set, the kernel refuses it before anything is sent.`, table: { ns, tab: 'link', key: r.dev.name } }, p); return { err: 'EMSGSIZE', mtu }; }
      const before = p.ip.dst;
      if (!hook(ns, 'output', p, { oif: r.type === 'local' ? 'lo' : r.dev.name })) return { err: 'EPERM' };
      const r2 = p.ip.dst === before ? r : lookup(ns, p.ip.dst);
      return r2 ? finish(ns, p, r2) : { err: 'ENETUNREACH' };
    }
    function icmpError(ns, p, type, code, extra = {}) {
      if (isErr(p) || !p.ip.src) return;
      const e = trip({ ip: { src: null, dst: p.ip.src, ttl: 64, proto: 'icmp', len: 56, df: false }, l4: { proto: 'icmp', type, code, inner: tuple(p), ...extra } }, `ICMP: ${type === 'time-exceeded' ? 'time exceeded' : code.replace('-', ' ')}`, 'reply');
      output(ns, e);
    }

    // ---------- Transport: ICMP, TCP, UDP endpoints ----------
    function sendTcp(ns, t, flags, what, dir, o = {}) {
      const p = trip({ ip: { src: t.src, dst: t.dst, ttl: 64, proto: 'tcp', len: o.len || 40 + (flags.includes('S') ? 20 : 0), df: true }, l4: { proto: 'tcp', sport: t.sport, dport: t.dport, flags, data: o.data } }, `TCP ${what}`, dir);
      return output(ns, p);
    }
    function l4Rcv(ns, p) {
      const N = S.ns[ns], l = p.l4;
      if (l.proto === 'icmp') {
        if (l.type === 'echo-request') {
          emit(ns, 'l4', { fn: 'icmp_echo', kind: 'sock', title: 'The kernel answers the ping', text: 'ICMP echo is handled inside the kernel. No program in this namespace is involved, so a reply proves the network path, not that a service is running.' }, p);
          output(ns, trip({ ip: { src: p.ip.dst, dst: p.ip.src, ttl: 64, proto: 'icmp', len: p.ip.len, df: false }, l4: { proto: 'icmp', type: 'echo-reply', id: l.id, seq: l.seq } }, 'ICMP echo reply', 'reply'));
          return;
        }
        T.inbox.push({ ns, p: clone(p) });
        if (l.type === 'echo-reply') return emit(ns, 'app', { fn: 'ping_rcv → wake up', kind: 'sock', title: 'ping wakes up and prints a line', text: `The reply from ${p.ip.src} matches the waiting ping by its id. The round trip is complete.`, done: true }, p);
        if (l.code === 'frag-needed') { N.pmtu[l.inner.dst] = l.mtu; return emit(ns, 'l4', { fn: 'icmp_unreach', kind: 'sock', title: `Path MTU learned: ${l.mtu}`, text: `A router on the path said the packet was too big. The kernel remembers ${l.mtu} bytes for ${l.inner.dst} and will not send larger ones there.`, table: { ns, tab: 'route', key: 'pmtu' } }, p); }
        return emit(ns, 'l4', { fn: 'icmp_rcv', kind: 'sock', title: `${p.ip.src} reports a problem`, text: `ICMP ${l.type === 'time-exceeded' ? 'time exceeded: the TTL reached zero there' : l.code.replace('-', ' ')}. The kernel matches the quoted header to the program that sent the original packet.` }, p);
      }
      if (l.proto === 'udp') {
        emit(ns, 'l4', { fn: 'udp_rcv', kind: 'sock', title: `No socket on UDP port ${l.dport}`, text: 'UDP has no handshake and no reset. The kernel answers with ICMP “port unreachable”, which is how traceroute knows it has arrived.' }, p);
        return icmpError(ns, p, 'destination-unreachable', 'port-unreachable');
      }
      const t = tuple(p), conn = N.socks.find(s => s.kind === 'conn' && s.ip === t.dst && s.port === t.dport && s.rip === t.src && s.rport === t.sport && !['CLOSED', 'TIME-WAIT'].includes(s.state));
      const listener = N.socks.find(s => s.kind === 'listen' && s.port === t.dport && (s.ip === '0.0.0.0' || s.ip === t.dst));
      const me = inv(t), f = l.flags;
      if (f === 'S') {
        if (!listener) {
          const other = N.socks.find(s => s.kind === 'listen' && s.port === t.dport);
          emit(ns, 'l4', { fn: 'tcp_v4_rcv', kind: 'drop', title: `Nothing is listening on ${t.dst}:${t.dport}`, text: `${other ? `A socket is bound to ${other.ip}:${other.port}, but this packet is addressed to ${t.dst}, so it does not match. ` : ''}The kernel answers with RST. The client sees “Connection refused” immediately.`, table: { ns, tab: 'sock', key: other ? `l${other.port}` : null } }, p);
          return sendTcp(ns, me, 'R.', 'RST', 'reply');
        }
        N.socks.push({ kind: 'conn', side: 'server', ip: t.dst, port: t.dport, rip: t.src, rport: t.sport, state: 'SYN-RECV', prog: listener.prog, pid: listener.pid, at: S.clock });
        emit(ns, 'l4', { fn: 'tcp_v4_rcv', kind: 'sock', title: `Matches the listener on ${listener.ip}:${listener.port}`, text: `${listener.prog} is listening. The kernel keeps a small request entry (SYN-RECV) and replies with SYN-ACK. ${listener.prog} itself has not been woken yet.`, table: { ns, tab: 'sock', key: `l${listener.port}` } }, p);
        return sendTcp(ns, me, 'S.', 'SYN-ACK', 'reply');
      }
      if (f.startsWith('R')) {
        if (conn) { conn.state = 'CLOSED'; N.socks = N.socks.filter(s => s !== conn); }
        T.inbox.push({ ns, p: clone(p) });
        return emit(ns, 'l4', { fn: 'tcp_reset', kind: 'drop', title: 'RST received', text: conn && conn.side === 'client' ? 'The other side refused. The waiting connect() returns ECONNREFUSED.' : 'The connection attempt is thrown away.' }, p);
      }
      if (!conn) {
        emit(ns, 'l4', { fn: 'tcp_v4_rcv', kind: 'drop', title: 'No connection matches these four values', text: `No socket here has ${t.dst}:${t.dport} talking to ${t.src}:${t.sport}. ${f === 'S.' ? 'The client is waiting for an answer from a different address. ' : ''}The kernel replies with RST.` }, p);
        return sendTcp(ns, me, 'R', 'RST', 'req');
      }
      const sk = { ns, tab: 'sock', key: `${conn.port}-${conn.rport}` };
      if (f === 'S.') { conn.state = 'ESTAB'; T.inbox.push({ ns, p: clone(p) }); return emit(ns, 'l4', { fn: 'tcp_rcv_synsent_state_process', kind: 'sock', title: 'SYN-ACK received: connected', text: 'The client’s socket becomes ESTABLISHED and connect() returns.', table: sk }, p); }
      if (f === '.') {
        if (conn.state === 'SYN-RECV') { conn.state = 'ESTAB'; return emit(ns, 'l4', { fn: 'tcp_v4_syn_recv_sock', kind: 'sock', title: 'Handshake complete', text: `A new socket now exists for this one client. It waits in the accept queue until ${conn.prog} calls accept(). The listening socket is untouched and keeps listening.`, table: sk }, p); }
        if (conn.state === 'LAST-ACK') { N.socks = N.socks.filter(s => s !== conn); return emit(ns, 'l4', { fn: 'tcp_rcv_state_process', kind: 'sock', title: 'Closed on this side', text: 'The last ACK arrived, so the server’s socket is gone.' }, p); }
        return;
      }
      if (f === 'P.') {
        T.inbox.push({ ns, p: clone(p) });
        if (conn.side === 'server') {
          emit(ns, 'app', { fn: 'sock_def_readable → wake up', kind: 'sock', title: `${conn.prog} wakes up and reads`, text: 'The bytes are placed in this connection’s receive queue. The program’s epoll_wait() returns, it calls recv(), and it writes a response.', table: sk }, p);
          return sendTcp(ns, me, 'P.', 'response', 'reply', { len: 290, data: 'HTTP/1.1 200 OK' });
        }
        return emit(ns, 'app', { fn: 'sock_def_readable → wake up', kind: 'sock', title: 'curl receives the response', text: 'The payload reaches the receive queue of the client’s socket and recv() returns it.', table: sk, done: true }, p);
      }
      if (f === 'F.') {
        if (conn.side === 'server') { conn.state = 'LAST-ACK'; emit(ns, 'l4', { fn: 'tcp_fin', kind: 'sock', title: 'The client is finished', text: `recv() returns 0 and ${conn.prog} closes its socket too, which sends the server’s own FIN.`, table: sk }, p); return sendTcp(ns, me, 'F.', 'FIN', 'reply'); }
        conn.state = 'TIME-WAIT'; conn.at = S.clock; T.inbox.push({ ns, p: clone(p) });
        emit(ns, 'l4', { fn: 'tcp_time_wait', kind: 'sock', title: 'TIME-WAIT', text: 'Both sides have closed. The side that closed first keeps a tiny record for 60 seconds, so late packets cannot confuse a new connection.', table: sk }, p);
        return sendTcp(ns, me, '.', 'last ACK', 'req');
      }
    }
    const take = f => { const i = T.inbox.findIndex(f); return i < 0 ? null : T.inbox.splice(i, 1)[0].p; };

    // ---------- Traffic commands ----------
    const resolveName = h => { const x = HOSTS[h] || h; return ip2n(x) === null ? null : x; };
    function ping(ns, dst, { count = 1, size = 56, df = false, ttl = 64 } = {}) {
      const ip = resolveName(dst); if (!ip) fail(`ping: ${dst}: Name or service not known`);
      const out = [], id = S.icmpId++; let got = 0, sent = 0, errs = 0;
      const r0 = lookup(ns, ip);
      if (!r0) { begin(T.silent); const p = trip({ ip: { src: null, dst: ip, ttl, proto: 'icmp', len: size + 28, df }, l4: { proto: 'icmp', type: 'echo-request', id, seq: 1 } }, 'ICMP echo request', 'req'); emit(ns, 'app', { fn: 'sendto()', kind: 'sock', title: `ping ${ip}`, text: 'ping asks the kernel to send an ICMP echo request.' }, p); output(ns, p); return { out: [['ping: connect: Network is unreachable', 'err']], ok: false, why: 'ENETUNREACH' }; }
      out.push([`PING ${ip} (${ip}) ${size}(${size + 28}) bytes of data.`]);
      let why = null;
      for (let seq = 1; seq <= count; seq++) {
        sent++;
        const p = trip({ ip: { src: null, dst: ip, ttl, proto: 'icmp', len: size + 28, df }, l4: { proto: 'icmp', type: 'echo-request', id, seq } }, 'ICMP echo request', 'req');
        emit(ns, 'app', { fn: 'sendto()', kind: 'sock', title: `ping ${ip}`, text: 'ping asks the kernel to send an ICMP echo request. From here on, everything happens in the kernel.' }, p);
        const r = output(ns, p), me = p.ip.src;
        const rep = take(m => m.ns === ns && m.p.l4.type === 'echo-reply' && m.p.l4.id === id && m.p.l4.seq === seq);
        const er = !rep && take(m => m.ns === ns && m.p.l4.proto === 'icmp' && isErr(m.p) && m.p.l4.inner.sport === id);
        if (rep) { got++; out.push([`${size + 8} bytes from ${rep.ip.src}: icmp_seq=${seq} ttl=${rep.ip.ttl} time=${(0.04 + T.caps.length * 0.006 / seq).toFixed(3)} ms`, 'ok']); }
        else if (er) { errs++; why = er.l4.code; const m = { ttl: 'Time to live exceeded', 'host-unreachable': 'Destination Host Unreachable', 'net-unreachable': 'Destination Net Unreachable', 'port-unreachable': 'Destination Port Unreachable', 'frag-needed': `Frag needed and DF set (mtu = ${er.l4.mtu})` }[er.l4.code]; out.push([`From ${er.ip.src} icmp_seq=${seq} ${m}`, 'err']); }
        else if (r.err === 'EMSGSIZE') { errs++; why = r.err; out.push(['ping: sendmsg: Message too long', 'err']); }
        else if (r.err === 'EHOSTUNREACH') { errs++; why = r.err; out.push([`From ${me} icmp_seq=${seq} Destination Host Unreachable`, 'err']); }
        else if (r.err === 'EPERM') why = r.err; // ping stays silent and reports the loss
        else why = 'TIMEOUT';
      }
      out.push(['']); out.push([`--- ${ip} ping statistics ---`]);
      out.push([`${sent} packets transmitted, ${got} received, ${errs ? `+${errs} errors, ` : ''}${Math.round(100 * (sent - got) / sent)}% packet loss`, got ? '' : 'err']);
      return { out, ok: got === sent, why };
    }
    function tcpOpen(ns, dst, port) {
      const N = S.ns[ns], sport = S.eph++, r0 = lookup(ns, dst);
      const s = { kind: 'conn', side: 'client', ip: r0 && r0.src, port: sport, rip: dst, rport: port, state: 'SYN-SENT', prog: 'curl', pid: S.pid++, at: S.clock };
      if (r0) N.socks.push(s);
      const t = { proto: 'tcp', src: s.ip, dst, sport, dport: port };
      const p = trip({ ip: { src: s.ip, dst, ttl: 64, proto: 'tcp', len: 60, df: true }, l4: { proto: 'tcp', sport, dport: port, flags: 'S' } }, 'TCP SYN', 'req');
      emit(ns, 'app', { fn: 'connect()', kind: 'sock', title: `connect() to ${dst}:${port}`, text: `The program asks for a connection. The kernel picks a free local port (${sport}) and builds a SYN.`, table: { ns, tab: 'sock', key: `${sport}-${port}` } }, p);
      const r = output(ns, p), drop = e => { N.socks = N.socks.filter(x => x !== s); return { err: e }; };
      if (r.err === 'ENETUNREACH') return drop('ENETUNREACH');
      if (r.err === 'EHOSTUNREACH') return drop('EHOSTUNREACH');
      if (take(m => m.ns === ns && m.p.l4.flags === 'S.')) { sendTcp(ns, t, '.', 'ACK', 'req'); return { s, t }; }
      if (take(m => m.ns === ns && /^R/.test(m.p.l4.flags || ''))) return drop('ECONNREFUSED');
      const er = take(m => m.ns === ns && m.p.l4.proto === 'icmp' && isErr(m.p) && m.p.l4.inner.sport === sport);
      if (er) return drop(er.l4.code === 'port-unreachable' ? 'ECONNREFUSED' : 'EHOSTUNREACH');
      emit(ns, 'l4', { fn: 'tcp_retransmit_timer', kind: 'drop', title: 'Silence', text: 'No SYN-ACK, no RST, no ICMP error. The client can only wait and send the SYN again (after 1 s, 1 s, 1 s, 1 s, 1 s, 2 s, 4 s…). By default it gives up after a little over two minutes.', table: { ns, tab: 'sock', key: `${sport}-${port}` } }, p);
      S.clock += 3;
      return drop('ETIMEDOUT');
    }
    // Worded like curl -v 8.x: the first line names the real reason, the last one is what plain curl shows.
    const curlErr = (e, dst, port) => {
      if (e === 'ETIMEDOUT') return [['curl: (28) Connection timed out after 3001 milliseconds', 'err']];
      const why = { ENETUNREACH: `* Immediate connect fail for ${dst}: Network is unreachable`, EHOSTUNREACH: `* connect to ${dst} port ${port} failed: No route to host`, ECONNREFUSED: `* connect to ${dst} port ${port} failed: Connection refused` }[e];
      return [[why, 'err'], [`curl: (7) Failed to connect to ${dst} port ${port} after ${e === 'EHOSTUNREACH' ? 3103 : 0} ms: Could not connect to server`, 'err']];
    };
    function curl(ns, dst, port, { upload = false } = {}) {
      const c = tcpOpen(ns, dst, port);
      if (c.err) return { out: curlErr(c.err, dst, port), ok: false, why: c.err };
      const N = S.ns[ns], served = () => take(m => m.ns === ns && m.p.l4.flags === 'P.');
      const seg = () => { const r = lookup(ns, dst); return upload ? Math.min(r.dev.mtu, N.pmtu[dst] || 1e9, 1500) : 130; };
      let len = seg();
      sendTcp(ns, c.t, 'P.', upload ? `data (${len} bytes)` : 'GET /', 'req', { len, data: upload ? 'PUT /upload' : 'GET / HTTP/1.1' });
      let res = served();
      if (!res && upload && seg() < len) { len = seg(); sendTcp(ns, c.t, 'P.', `data again (${len} bytes)`, 'req', { len, data: 'PUT /upload' }); res = served(); }
      if (!res) {
        emit(ns, 'l4', { fn: 'tcp_retransmit_timer', kind: 'drop', title: 'Connected, but the data never arrives', text: 'The handshake worked because its packets are tiny. The full-size segment is lost and nobody says why, so TCP keeps sending the same thing. The transfer hangs.' }, null);
        return { out: [['curl: (28) Operation timed out after 10001 milliseconds with 0 bytes received', 'err']], ok: false, why: 'HANG' };
      }
      c.s.state = 'FIN-WAIT';
      sendTcp(ns, c.t, 'F.', 'FIN', 'req');
      return { out: [['HTTP/1.1 200 OK', 'ok'], [upload ? `uploaded, largest packet ${len} bytes` : `Hello from ${[...Object.keys(S.ns)].find(n => localIps(n).some(a => a.ip === (c.real || dst))) || 'the server'}`]], ok: true, why: null };
    }
    function traceroute(ns, dst) {
      const ip = resolveName(dst); if (!ip) fail(`${dst}: Name or service not known`);
      const out = [[`traceroute to ${ip} (${ip}), 30 hops max, 60 byte packets`]], sport = S.eph++;
      for (let ttl = 1; ttl <= 8; ttl++) {
        const p = trip({ ip: { src: null, dst: ip, ttl, proto: 'udp', len: 60, df: false }, l4: { proto: 'udp', sport, dport: 33433 + ttl } }, `UDP probe, TTL ${ttl}`, 'req');
        emit(ns, 'app', { fn: 'sendto()', kind: 'sock', title: `Probe with TTL ${ttl}`, text: `A UDP packet that may cross ${ttl - 1} router${ttl === 2 ? '' : 's'}. The machine where the TTL runs out has to identify itself.` }, p);
        const r = output(ns, p);
        if (r.err === 'ENETUNREACH') { out.push(['connect: Network is unreachable', 'err']); return { out, ok: false, why: r.err }; }
        const er = take(m => m.ns === ns && isErr(m.p) && m.p.l4.inner.dport === 33433 + ttl);
        out.push([` ${ttl}  ${er ? `${er.ip.src}  ${(0.03 + ttl * 0.011).toFixed(3)} ms` : r.err === 'EHOSTUNREACH' ? `${p.ip.src}  !H` : '*'}`, er ? '' : 'dim']);
        if (er && er.l4.code === 'port-unreachable') return { out, ok: true };
        if (r.err) return { out, ok: false, why: r.err };
      }
      return { out, ok: false, why: 'TIMEOUT' };
    }

    // Virtual time: caches age, conntrack entries and TIME-WAIT sockets expire.
    function tick(sec) {
      S.clock += sec;
      for (const N of Object.values(S.ns)) {
        N.neigh.forEach(e => {
          if (e.state === 'DELAY' && S.clock - e.at >= 5) { e.state = 'REACHABLE'; e.at += 5; }
          if (e.state === 'REACHABLE' && S.clock - e.at > 30) e.state = 'STALE';
        });
        N.fdb = N.fdb.filter(e => S.clock - e.at <= 300);
        N.ct = N.ct.filter(e => S.clock - e.at <= ctTimeout(e));
        N.socks = N.socks.filter(s => !(s.state === 'TIME-WAIT' && S.clock - s.at >= 60));
      }
    }
    const ctTimeout = e => e.orig.proto === 'tcp' ? CT_TO[e.st] : e.orig.proto === 'udp' ? 30 : 30;

    // ---------- Text output of the inspection commands ----------
    const ifname = l => { const p = S.links[l.peer]; return l.type === 'veth' && p ? `${l.name}@${p.ns === l.ns ? p.name : 'if' + p.idx}` : l.name; };
    const oper = l => l.type === 'lo' ? 'UNKNOWN' : !l.up ? 'DOWN' : carrier(l) ? 'UP' : l.type === 'bridge' ? 'DOWN' : 'LOWERLAYERDOWN';
    const flags = l => `<${[l.up && !carrier(l) && 'NO-CARRIER', ...(l.type === 'lo' ? ['LOOPBACK'] : ['BROADCAST', 'MULTICAST']), l.up && 'UP', carrier(l) && 'LOWER_UP'].filter(Boolean).join(',')}>`;
    const linkText = l => [[`${l.idx}: ${ifname(l)}: ${flags(l)} mtu ${l.mtu} qdisc ${l.type === 'phys' ? 'fq_codel' : 'noqueue'}${l.master ? ` master ${S.links[l.master].name}` : ''} state ${oper(l)}`], [`    link/${l.type === 'lo' ? 'loopback' : 'ether'} ${l.mac} brd ${l.type === 'lo' ? '00:00:00:00:00:00' : BCAST}`, 'dim']];
    const routeLine = (N, r) => `${r.len === 0 ? 'default' : r.dst + (r.len === 32 ? '' : '/' + r.len)}${r.via ? ` via ${r.via}` : ''} dev ${r.dev}${r.proto === 'kernel' ? ' proto kernel scope link' : r.via ? '' : ' scope link'}${r.src ? ` src ${r.src}` : ''}${r.metric ? ` metric ${r.metric}` : ''}${carrier(link(N.name, r.dev)) ? '' : ' linkdown'}`;
    const nftText = (N, handles) => N.tables.flatMap(t => [[`table ${t.family} ${t.name} {`], ...t.chains.flatMap((c, i) => [...(i ? [['']] : []), [`\tchain ${c.name} {${handles ? ` # handle ${c.h}` : ''}`], ...(c.hook ? [[`\t\ttype ${c.type} hook ${c.hook} priority ${Object.keys(PRIO).find(k => PRIO[k] === c.prio) || c.prio}; policy ${c.policy};`, 'dim']] : []), ...c.rules.map(r => [`\t\t${r.text}${handles ? ` # handle ${r.h}` : ''}`]), ['\t}']]), ['}']]);
    const ctLine = e => {
      const s = t => t.proto === 'icmp' ? `src=${t.src} dst=${t.dst} type=${t === e.orig ? 8 : 0} code=0 id=${t.sport}` : `src=${t.src} dst=${t.dst} sport=${t.sport} dport=${t.dport}`;
      return `${e.orig.proto.padEnd(4)} ${{ tcp: 6, udp: 17, icmp: 1 }[e.orig.proto]} ${Math.max(0, ctTimeout(e) - (S.clock - e.at))} ${e.st ? e.st + ' ' : ''}${s(e.orig)} ${e.seen ? '' : '[UNREPLIED] '}${s(e.reply)}${e.seen && e.orig.proto === 'tcp' ? ' [ASSURED]' : ''}`;
    };

    // ---------- Command line ----------
    const tokenize = s => { const o = []; let cur = '', q = null, on = false; for (const c of s) { if (q) { if (c === q) q = null; else cur += c; } else if (c === '"' || c === "'") { q = c; on = true; } else if (/\s/.test(c)) { if (cur || on) o.push(cur); cur = ''; on = false; } else cur += c; } if (q) fail('simulator: unfinished quote'); if (cur || on) o.push(cur); return o; };
    const splitCmds = s => { const o = ['']; let q = null, b = 0; for (let i = 0; i < s.length; i++) { const c = s[i]; if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === '{') b++; else if (c === '}') b--; else if (!b && (c === ';' || c === '\n' || (c === '&' && s[i + 1] === '&'))) { if (c === '&') i++; o.push(''); continue; } else if (c === '#' && (i === 0 || /\s/.test(s[i - 1]))) { while (i < s.length && s[i] !== '\n') i++; o.push(''); continue; } o[o.length - 1] += c; } return o.map(x => x.trim()).filter(Boolean); };
    const needNs = n => S.ns[n] && S.ns[n].kind === 'netns' ? n : fail(`Cannot open network namespace "${n}": No such file or directory`);
    const needLink = (ns, n) => link(ns, n) || fail(`Cannot find device "${n}"`);
    const pre = (w, full) => w && full.startsWith(w);

    function ipCmd(a, ns) {
      const o = {};
      while (a[0] && a[0].startsWith('-')) { const f = a.shift(); if (f === '-n' || f === '-netns') ns = needNs(a.shift()); else if (/^-br/.test(f)) o.br = true; else if (f === '-6') fail('simulator: only IPv4 is modelled here'); }
      const obj = a.shift(), v = a.shift();
      if (!obj) fail('Usage: ip [ OPTIONS ] OBJECT { COMMAND | help }');
      const N = S.ns[ns];
      if (pre(obj, 'netns')) {
        if (!v || pre(v, 'list')) return Object.values(S.ns).filter(x => x.kind === 'netns').map(x => [x.name]);
        if (pre(v, 'add')) { const n = a[0]; if (!n) fail('No netns name specified'); if (S.ns[n]) fail(`Cannot create namespace file "/run/netns/${n}": File exists`); S.ns[n] = mkNs(n, 'netns'); addLink(n, 'lo', 'lo').addrs.push({ ip: '127.0.0.1', len: 8 }); return []; }
        if (pre(v, 'delete')) { const n = needNs(a[0]); linksOf(n).forEach(delLink); delete S.ns[n]; for (const c of Object.keys(S.cons)) if (S.cons[c].ns === n) delete S.cons[c]; return []; }
        if (v === 'identify') { const n = nsOfPid(+a[0]); return n === 'host' ? [] : [[n]]; }
        if (v === 'pids') return pidsOf(needNs(a[0])).map(x => [String(x.pid)]);
        if (pre(v, 'exec')) { const n = needNs(a.shift()); if (!a.length) fail('No command specified'); return { sub: a, ns: n }; }
      }
      if (pre(obj, 'link')) {
        if (!v || pre(v, 'show') || pre(v, 'list')) { const d = a.filter(x => x !== 'dev')[0]; return (d ? [needLink(ns, d)] : linksOf(ns)).flatMap(l => o.br ? [[`${ifname(l).padEnd(17)}${oper(l).padEnd(15)}${l.mac} ${flags(l)}`]] : linkText(l)); }
        if (pre(v, 'add')) {
          if (a[0] === 'link') fail('simulator: VLAN, macvlan and other stacked devices are not modelled here');
          if (a[0] === 'name') a.shift();
          const name = a.shift(), ti = a.indexOf('type'), type = a[ti + 1], ni = a.indexOf('netns');
          if (ni >= 0 && ni < ti) ns = needNs(a[ni + 1]); // the first end may be created inside a namespace too
          if (!name || ti < 0) fail('Not enough information: "type" argument is required');
          if (name.length > 15) fail(`Error: argument "${name}" is wrong: "name" not a valid ifname`);
          if (link(ns, name)) fail('RTNETLINK answers: File exists');
          if (type === 'bridge') { addLink(ns, name, 'bridge', name === 'br0' ? { mac: '02:00:0a:0a:00:01' } : {}); return []; }
          if (type !== 'veth') fail(`simulator: link type "${type}" is not modelled here. Use veth or bridge`);
          const pi = a.indexOf('peer'), rest = pi < 0 ? [] : a.slice(pi + 1); if (rest[0] === 'name') rest.shift();
          const pn = rest[0] || 'veth0', pnsI = rest.indexOf('netns'), pns = pnsI > 0 ? needNs(rest[pnsI + 1]) : ns;
          if (link(pns, pn) || (pns === ns && pn === name)) fail('RTNETLINK answers: File exists');
          const A = addLink(ns, name, 'veth'), B = addLink(pns, pn, 'veth'); pair(A, B); return [];
        }
        if (pre(v, 'delete')) { if (a[0] === 'dev') a.shift(); const l = needLink(ns, a[0]); if (l.type === 'phys' || l.type === 'lo') fail('RTNETLINK answers: Operation not supported'); delLink(l); return []; }
        if (pre(v, 'set')) {
          if (a[0] === 'dev') a.shift();
          const l = needLink(ns, a.shift());
          while (a.length) {
            const k = a.shift();
            if (k === 'up') setUp(l, true);
            else if (k === 'down') setUp(l, false);
            else if (k === 'mtu') { const m = +a.shift(); if (!(m >= 68 && m <= 65536)) fail('Error: mtu out of range.'); l.mtu = m; }
            else if (k === 'nomaster') { l.master = null; N.fdb = N.fdb.filter(e => e.port !== l.id); }
            else if (k === 'master') { const b = needLink(ns, a.shift()); if (b.type !== 'bridge') fail('RTNETLINK answers: Operation not supported'); if (l.type === 'bridge' || l.type === 'lo') fail('Error: Can not enslave a bridge to a bridge.'); l.master = b.id; }
            else if (k === 'name') { const n = a.shift(); if (link(ns, n)) fail('RTNETLINK answers: File exists'); N.routes.forEach(r => { if (r.dev === l.name) r.dev = n; }); l.name = n; }
            else if (k === 'netns') { const t = a.shift(), tn = t === '1' ? 'host' : needNs(t); if (l.type === 'lo' || l.type === 'bridge') fail('Error: The interface netns is immutable.'); if (link(tn, l.name)) fail('RTNETLINK answers: File exists'); setUp(l, false); l.addrs = []; l.master = null; l.idx = Math.max(0, ...linksOf(tn).map(x => x.idx)) + 1; l.ns = tn; }
            else fail(`Error: either "dev" is duplicate, or "${k}" is a garbage.`);
          }
          return [];
        }
      }
      if (pre(obj, 'address')) {
        if (!v || pre(v, 'show') || pre(v, 'list')) { const d = a.filter(x => x !== 'dev')[0]; return (d ? [needLink(ns, d)] : linksOf(ns)).flatMap(l => o.br ? [[`${ifname(l).padEnd(17)}${oper(l).padEnd(15)}${l.addrs.map(x => `${x.ip}/${x.len}`).join(' ')}`]] : [...linkText(l), ...l.addrs.map(x => [`    inet ${x.ip}/${x.len} scope ${l.type === 'lo' ? 'host' : 'global'} ${l.name}`])]); }
        const di = a.indexOf('dev'), dev = di >= 0 ? a[di + 1] : null;
        if (pre(v, 'flush')) { const l = needLink(ns, dev || a[0]); l.addrs = []; N.routes = N.routes.filter(r => r.dev !== l.name); return []; }
        const c = cidr(a[0]); if (!c) fail(`Error: any valid prefix is expected rather than "${a[0] || ''}".`);
        if (!dev) fail('Not enough information: "dev" argument is required.');
        const l = needLink(ns, dev);
        if (pre(v, 'add')) { if (l.addrs.some(x => x.ip === c.ip && x.len === c.len)) fail('Error: ipv4: Address already assigned.'); addAddr(l, c.ip, c.len); return []; }
        if (pre(v, 'delete')) { const i = l.addrs.findIndex(x => x.ip === c.ip && x.len === c.len); if (i < 0) fail('Error: ipv4: Address not found.'); l.addrs.splice(i, 1); N.routes = N.routes.filter(r => r.dev !== l.name || (l.addrs.length && r.src !== c.ip)); return []; }
      }
      if (pre(obj, 'route')) {
        if (!v || pre(v, 'show') || pre(v, 'list')) { if (a.includes('local')) return localIps(ns).map(x => [`local ${x.ip} dev ${x.dev.name} proto kernel scope host src ${x.ip}`]); return [...N.routes].sort((x, y) => (x.len === 0 ? -1 : ip2n(x.dst)) - (y.len === 0 ? -1 : ip2n(y.dst))).map(r => [routeLine(N, r)]); }
        if (pre(v, 'get')) { const d = resolveName(a[0] || ''); if (!d) fail(`Error: any valid prefix is expected rather than "${a[0] || ''}".`); const r = lookup(ns, d); if (!r) fail('RTNETLINK answers: Network is unreachable'); return [[r.type === 'local' ? `local ${d} dev lo src ${d} uid 0` : `${d}${r.via ? ` via ${r.via}` : ''} dev ${r.dev.name} src ${r.src} uid 0`], [`    cache${r.type === 'local' ? ' <local>' : ''}${N.pmtu[d] ? ` expires 599sec mtu ${N.pmtu[d]}` : ''}`, 'dim']]; }
        if (pre(v, 'flush')) { if (a[0] === 'cache') { N.pmtu = {}; return []; } N.routes = []; return []; }
        const c = a[0] === 'default' ? { ip: '0.0.0.0', len: 0 } : cidr(a[0]); if (!c) fail(`Error: any valid prefix is expected rather than "${a[0] || ''}".`);
        const opt = k => { const i = a.indexOf(k); return i < 0 ? null : a[i + 1]; };
        let via = opt('via'), dev = opt('dev'); const metric = +(opt('metric') || 0), src = opt('src');
        if (c.len && netOf(c.ip, c.len) !== c.ip) fail('Error: Invalid prefix for given prefix length.');
        const hit = r => r.dst === c.ip && r.len === c.len && (!via || r.via === via) && (!dev || r.dev === dev) && (!metric || r.metric === metric);
        if (pre(v, 'delete')) { const i = N.routes.findIndex(hit); if (i < 0) fail('RTNETLINK answers: No such process'); N.routes.splice(i, 1); return []; }
        if (pre(v, 'add') || pre(v, 'replace')) {
          if (!via && !dev) fail('RTNETLINK answers: No such device');
          if (via && ip2n(via) === null) fail(`Error: inet address is expected rather than "${via}".`);
          if (dev && !needLink(ns, dev).up) fail('Error: Device for nexthop is not up.');
          if (via) { const r = lookup(ns, via); if (!r || r.type === 'local' || r.via || (dev && r.dev.name !== dev)) fail('Error: Nexthop has invalid gateway.'); dev = r.dev.name; }
          const old = N.routes.findIndex(r => r.dst === c.ip && r.len === c.len && r.metric === metric);
          if (old >= 0) { if (pre(v, 'replace')) N.routes.splice(old, 1); else fail('RTNETLINK answers: File exists'); }
          N.routes.push({ dst: c.ip, len: c.len, via, dev, src, proto: 'static', metric, id: S.seq++ }); return [];
        }
      }
      if (pre(obj, 'neighbour') || pre(obj, 'neighbor')) {
        if (!v || pre(v, 'show') || pre(v, 'list')) return N.neigh.map(e => [`${e.ip} dev ${e.dev}${e.mac ? ` lladdr ${e.mac}` : ''} ${e.state}`]);
        if (pre(v, 'flush')) { const d = a.filter(x => x !== 'dev')[0]; N.neigh = N.neigh.filter(e => d && d !== 'all' && e.dev !== d && e.ip !== d); return []; }
        const opt = k => { const i = a.indexOf(k); return i < 0 ? null : a[i + 1]; };
        if (pre(v, 'delete')) { N.neigh = N.neigh.filter(e => e.ip !== a[0]); return []; }
        if (pre(v, 'add') || pre(v, 'replace')) { const l = needLink(ns, opt('dev')); N.neigh = N.neigh.filter(e => e.ip !== a[0] || e.dev !== l.name); N.neigh.push({ ip: a[0], dev: l.name, mac: opt('lladdr'), state: 'PERMANENT', at: S.clock }); return []; }
      }
      if (pre(obj, 'rule')) return [['0:\tfrom all lookup local'], ['32766:\tfrom all lookup main'], ['32767:\tfrom all lookup default']];
      fail(`simulator: "ip ${obj} ${v || ''}" is not modelled here. Type help to see what is`);
    }
    function delLink(l) {
      const p = S.links[l.peer];
      for (const x of l.type === 'veth' && p ? [l, p] : [l]) { setUp(x, false); Object.values(S.links).forEach(y => { if (y.master === x.id) y.master = null; }); const N = S.ns[x.ns]; N.fdb = N.fdb.filter(e => e.br !== x.id && e.port !== x.id); delete S.links[x.id]; }
    }

    function parseRule(words) {
      const w = words.join(' ').replace(/([{},])/g, ' $1 ').replace(/\s+/g, ' ').trim().split(' '), match = []; let v = { t: 'continue' };
      const text = []; let i = 0;
      const vals = (conv = x => x) => { let neg = false; if (w[i] === '!=') { neg = true; i++; } else if (w[i] === '==') i++; const out = []; if (w[i] === '{') { i++; while (i < w.length && w[i] !== '}') { if (w[i] !== ',') out.push(w[i]); i++; } i++; } else { out.push(w[i++]); while (w[i] === ',') { out.push(w[i + 1]); i += 2; } } if (!out.length || out[0] === undefined) fail('Error: syntax error, unexpected end of file'); return { vals: out.map(conv), raw: out, neg }; };
      const push = (k, name, r, l4, q, sep = ', ') => { match.push({ k, vals: r.vals, neg: r.neg, l4 }); text.push(`${name} ${r.neg ? '!= ' : ''}${r.raw.length > 1 && sep !== ',' ? `{ ${r.raw.join(sep)} }` : r.raw.map(x => q ? `"${x}"` : x).join(',')}`); };
      const net = x => cidr(x) || fail(`Error: Could not parse ${x} as an IPv4 address`), num = x => /^\d+$/.test(x) ? +x : ({ http: 80, https: 443, ssh: 22 }[x] || fail(`Error: Could not resolve service: ${x}`));
      while (i < w.length) {
        const k = w[i++], n = w[i];
        if (k === 'iifname' || k === 'iif') push('iifname', 'iifname', vals(), null, true);
        else if (k === 'oifname' || k === 'oif') push('oifname', 'oifname', vals(), null, true);
        else if (k === 'ip' && (n === 'saddr' || n === 'daddr')) { i++; push(`ip ${n}`, `ip ${n}`, vals(net)); }
        else if (k === 'ip' && n === 'protocol') { i++; push('proto', 'ip protocol', vals()); }
        else if (k === 'meta' && n === 'l4proto') { i++; push('proto', 'meta l4proto', vals()); }
        else if ((k === 'tcp' || k === 'udp') && (n === 'dport' || n === 'sport')) { i++; push(n, `${k} ${n}`, vals(num), k); }
        else if (k === 'icmp' && n === 'type') { i++; push('icmp type', 'icmp type', vals()); }
        else if (k === 'ct' && n === 'state') { i++; push('ct state', 'ct state', vals(), null, false, ','); }
        else if (k === 'counter') text.push('counter');
        else if (k === 'accept' || k === 'drop') { v = { t: k }; text.push(k); }
        else if (k === 'reject') { v = { t: 'reject' }; let s = 'reject'; if (n === 'with') { v.with = w.slice(i + 1).join(' '); s += ' with ' + v.with; i = w.length; } text.push(s); }
        else if (k === 'masquerade') { v = { t: 'snat' }; text.push(k); }
        else if (k === 'snat' || k === 'dnat') { if (w[i] === 'to') i++; const [ip, port] = (w[i++] || '').split(':'); if (ip2n(ip) === null) fail(`Error: syntax error after "${k} to"`); v = { t: k, ip, port: port ? +port : null }; text.push(`${k} to ${ip}${port ? ':' + port : ''}`); }
        else fail(`Error: syntax error, unexpected "${k}"`);
      }
      return { match, v, text: text.join(' '), n: 0 };
    }
    function nftCmd(a, ns) {
      const N = S.ns[ns]; let handles = false;
      while (a[0] && a[0].startsWith('-')) { if (a[0].includes('a')) handles = true; a.shift(); }
      const s = a.join(' ').trim().split(/\s+/), [v, obj] = s; let r = s.slice(2);
      if (v === 'list') return nftText(N, handles);
      if (v === 'flush' && obj === 'ruleset') { N.tables = []; return []; }
      const fam = ['ip', 'inet', 'ip6', 'bridge', 'netdev', 'arp'].includes(r[0]) ? r.shift() : 'ip';
      const tn = r.shift(), t = N.tables.find(x => x.family === fam && x.name === tn);
      if (obj === 'table') {
        if (v === 'add' || v === 'create') { if (!t) N.tables.push({ family: fam, name: tn, chains: [] }); return []; }
        if (!t) fail('Error: No such file or directory');
        if (v === 'delete') { N.tables = N.tables.filter(x => x !== t); return []; }
        if (v === 'flush') { t.chains.forEach(c => { c.rules = []; }); return []; }
      }
      if (!t) fail(`Error: No such file or directory: table ${fam} ${tn}`);
      const cn = r.shift(); let c = t.chains.find(x => x.name === cn);
      if (obj === 'chain') {
        if (v === 'add' || v === 'create') {
          const spec = r.join(' '), m = /type\s+(\w+)\s+hook\s+(\w+)\s+priority\s+([\w-]+)\s*;/.exec(spec), pol = /policy\s+(accept|drop)/.exec(spec);
          if (!c) { c = { name: cn, rules: [], h: S.seq++, policy: 'accept', type: null, hook: null, prio: 0 }; t.chains.push(c); }
          if (m) { const p = PRIO[m[3]] ?? +m[3]; if (Number.isNaN(p)) fail(`Error: invalid priority expression ${m[3]}`); if (!['prerouting', 'input', 'forward', 'output', 'postrouting'].includes(m[2])) fail(`simulator: hook "${m[2]}" is not modelled here`); Object.assign(c, { type: m[1], hook: m[2], prio: p }); }
          if (pol) c.policy = pol[1];
          return [];
        }
        if (!c) fail('Error: No such file or directory');
        if (v === 'flush') { c.rules = []; return []; }
        if (v === 'delete') { t.chains = t.chains.filter(x => x !== c); return []; }
      }
      if (obj === 'rule') {
        if (!c) fail(`Error: No such file or directory: chain ${cn}`);
        if (v === 'delete') { const i = c.rules.findIndex(x => x.h === +r[1]); if (r[0] !== 'handle' || i < 0) fail('Error: Could not process rule: No such file or directory. Find the number with: nft -a list ruleset'); c.rules.splice(i, 1); return []; }
        if (r[0] === 'handle' || r[0] === 'index' || r[0] === 'position') r = r.slice(2);
        const rule = { ...parseRule(r), h: S.seq++ };
        if (['snat', 'dnat'].includes(rule.v.t) && c.type !== 'nat') fail('Error: Could not process rule: Operation not supported (NAT needs a chain of type nat)');
        v === 'insert' ? c.rules.unshift(rule) : c.rules.push(rule); return [];
      }
      fail(`simulator: "nft ${v || ''} ${obj || ''}" is not modelled here`);
    }

    // ---------- Processes and namespaces ----------
    const nsId = n => `net:[${4026531840 + (n === 'host' ? 0 : 400 + [...n].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 997, 7))}]`;
    const pidsOf = n => { const m = new Map(); S.ns[n].socks.filter(x => x.kind === 'listen').forEach(x => m.set(x.pid, x.prog)); Object.values(S.cons).filter(c => c.ns === n).forEach(c => m.set(c.pid, c.prog)); if (n === 'host') m.set(1, 'systemd'); return [...m].map(([pid, prog]) => ({ pid, prog })).sort((a, b) => a.pid - b.pid); };
    const nsOfPid = pid => Object.keys(S.ns).find(n => S.ns[n].kind !== 'remote' && pidsOf(n).some(x => x.pid === pid)) || fail(`No such process: ${pid}`);

    // ---------- A small docker: every step is done, and shown, as an ordinary Linux command ----------
    const IMAGES = { nginx: { prog: 'nginx', port: 80 }, httpd: { prog: 'httpd', port: 80 }, alpine: { prog: 'sleep' }, busybox: { prog: 'sleep' } };
    function dockerCmd(a, ns) {
      if (ns !== 'host') fail('docker: command not found (the docker command talks to the engine on the host)');
      const sub = a.shift(), out = [], con = n => S.cons[n] || fail(`Error response from daemon: No such container: ${n}`);
      const step = (why, ...cmds) => { out.push([`# ${why}`, 'dim']); cmds.forEach(c => { out.push([`  ${c}`]); one(c, 'host'); }); };
      const cid = n => [...`${n}container`].reduce((h, c) => (h * 33 + c.charCodeAt(0)) >>> 0, 5381).toString(16).padStart(8, '0') + '3f1c';
      if (sub === 'run') {
        let name = null, net = 'bridge', image = null; const pub = [];
        while (a.length) {
          const w = a.shift(), m = /^(--name|--network|--net|-p|--publish)(?:=(.*))?$/.exec(w);
          if (m) { const v = m[2] ?? a.shift(); if (m[1] === '--name') name = v; else if (/net/.test(m[1])) net = v; else pub.push(v); }
          else if (w.startsWith('-')) continue;
          else { image = w; break; }
        }
        if (!image) fail('docker: "docker run" requires at least 1 argument.');
        const img = IMAGES[image.split(':')[0]] || fail(`simulator: the images known here are ${Object.keys(IMAGES).join(', ')}`);
        name ||= ['red', 'blue'].find(n => !S.cons[n] && !S.ns[n]) || `c${Object.keys(S.cons).length + 1}`;
        if (!/^[a-z][a-z0-9-]{0,9}$/.test(name)) fail('simulator: use a short lower-case name, up to 10 characters');
        if (S.cons[name]) fail(`docker: Error response from daemon: Conflict. The container name "/${name}" is already in use.`);
        const share = /^container:(.+)$/.exec(net), target = share ? con(share[1]).ns : net === 'host' ? 'host' : name;
        if (!share && net !== 'host' && S.ns[name]) fail(`simulator: a namespace called ${name} already exists. Choose another name`);
        if (!share && !['bridge', 'none', 'host'].includes(net)) fail(`docker: Error response from daemon: network ${net} not found`);
        if (share) out.push([`# no new namespace: ${name} joins the namespace of ${share[1]}`, 'dim']);
        else if (net === 'host') out.push(['# no new namespace: the program starts in the namespace of the host', 'dim']);
        else {
          if (net === 'bridge' && !link('host', 'br0')) fail('docker: Error response from daemon: the bridge br0 does not exist. Create it first, or use --network none');
          const maps = net === 'bridge' ? pub.map(x => /^(?:[\d.]+:)?(\d+):(\d+)$/.exec(x) || fail(`docker: invalid publish format: ${x}`)).map(m => [m[1], m[2]]) : [];
          for (const [h] of maps) if (S.ns.host.socks.some(x => x.kind === 'listen' && x.port === +h) || Object.values(S.cons).some(c => c.pub.some(x => x[0] === h))) fail(`docker: Error response from daemon: Bind for 0.0.0.0:${h} failed: port is already allocated`);
          try {
          step('1. a new namespace with a working loopback', `ip netns add ${name}`, `ip -n ${name} link set lo up`);
          if (net === 'bridge') {
            const used = new Set(Object.keys(S.ns).flatMap(n => localIps(n).map(x => x.ip)));
            const ip = [{ red: '10.10.0.2', blue: '10.10.0.3' }[name], ...Array.from({ length: 250 }, (_, i) => `10.10.0.${i + 4}`)].find(x => x && !used.has(x));
            step('2. a cable: one end in the namespace, one end in the bridge', `ip link add veth-${name} type veth peer name eth0 netns ${name}`, `ip link set veth-${name} master br0 up`);
            step('3. the next free address, and the bridge as the gateway', `ip -n ${name} addr add ${ip}/24 dev eth0`, `ip -n ${name} link set eth0 up`, `ip -n ${name} route add default via 10.10.0.1`);
            for (const [h, c] of maps) step(`4. publish: host port ${h} leads to ${ip}:${c}`, `nft add rule ip nat prerouting iifname eth0 tcp dport ${h} dnat to ${ip}:${c}`, `nft add rule ip filter forward iifname eth0 ip daddr ${ip} tcp dport ${c} accept`);
            S.cons[name] = { ip, pub: maps };
          } else out.push(['# no cable: --network none stops here', 'dim']);
          } catch (x) { if (S.ns[name]) one(`ip netns del ${name}`, 'host'); throw x; }
        }
        const c = S.cons[name] = { ip: null, pub: [], ...(S.cons[name] || {}), image, net, ns: target, pid: S.pid++, prog: img.prog };
        if (img.port) {
          if (S.ns[target].socks.some(x => x.kind === 'listen' && x.port === img.port)) { delete S.cons[name]; out.push([`${img.prog}: bind() to 0.0.0.0:${img.port} failed (98: Address in use). The container exits.`, 'err']); return out; }
          S.ns[target].socks.push({ kind: 'listen', ip: '0.0.0.0', port: img.port, prog: img.prog, pid: c.pid });
        }
        out.push([`# start ${img.prog} in that namespace (PID ${c.pid} on the host)`, 'dim'], [cid(name), 'ok']);
        return out;
      }
      if (sub === 'ps') return [[`${'CONTAINER ID'.padEnd(14)}${'IMAGE'.padEnd(9)}${'NETWORK'.padEnd(17)}${'PORTS'.padEnd(24)}NAMES`, 'dim'], ...Object.entries(S.cons).map(([n, c]) => [`${cid(n).padEnd(14)}${c.image.padEnd(9)}${c.net.padEnd(17)}${c.pub.map(([h, p]) => `0.0.0.0:${h}->${p}/tcp`).join(', ').padEnd(24)}${n}`])];
      if (sub === 'exec') { while (a[0] && a[0].startsWith('-')) a.shift(); const c = con(a.shift()); if (!a.length) fail('docker: "docker exec" requires at least 2 arguments.'); if (/^(ba|a|z)?sh$/.test(a[0])) { T.shell = c.ns; return []; } return one(a.join(' '), c.ns); }
      if (sub === 'inspect') { const n = a[a.length - 1], c = con(n); return [[/Pid/.test(a.join(' ')) ? String(c.pid) : /IPAddress/.test(a.join(' ')) ? String(c.ip || '') : `name=${n} image=${c.image} pid=${c.pid} network=${c.net} ip=${c.ip || '-'}`]]; }
      if (sub === 'rm' || sub === 'stop' || sub === 'kill') {
        const n = a.filter(x => !x.startsWith('-'))[0], c = con(n);
        for (const N of Object.values(S.ns)) N.socks = N.socks.filter(x => x.pid !== c.pid);
        delete S.cons[n];
        if (c.ns === n && S.ns[n]) {
          for (const [o, x] of Object.entries(S.cons)) if (x.ns === n) { delete S.cons[o]; out.push([`# ${o} lived in the same namespace and lost it`, 'dim']); }
          step('the last process is gone: namespace, cable and rules go with it', `ip netns del ${n}`);
          if (c.ip) S.ns.host.tables.forEach(t => t.chains.forEach(ch => { ch.rules = ch.rules.filter(x => !new RegExp(`\\b${c.ip.replace(/\./g, '\\.')}(?![\\d/])`).test(x.text)); }));
        }
        out.push([n]); return out;
      }
      if (sub === 'network') return [[`${'NAME'.padEnd(10)}${'DRIVER'.padEnd(9)}SCOPE`, 'dim'], ['bridge    bridge   local     (here: the bridge br0)'], ['host      host     local'], ['none      null     local']];
      fail(`simulator: "docker ${sub || ''}" is not modelled here. Try run, ps, exec, inspect, rm`);
    }

    const HELP = [
      ['Containers', 'dim'], ['  docker run [--name N] [-p 8080:80] [--network bridge|none|host|container:N] nginx|alpine'], ['  docker ps | exec N COMMAND | inspect N | rm -f N     (run it on the host; it shows the Linux commands it performs)'],
      ['Namespaces', 'dim'], ['  ip netns [add|del|exec|identify PID|pids N]     lsns -t net     nsenter -t PID -n COMMAND     unshare -n COMMAND     readlink /proc/PID/ns/net'],
      ['Traffic', 'dim'], ['  ping [-c N] [-s SIZE] [-M do] [-t TTL] DEST     curl http://DEST[:PORT]     curl -T big http://DEST'], ['  traceroute DEST     nc DEST PORT   (opens a connection and keeps it open)'],
      ['Look', 'dim'], ['  ip -br link | ip addr | ip route [get DEST] | ip neigh | ip rule | ip netns     ss -ltnp | ss -tn'], ['  bridge link | bridge fdb show     nft [-a] list ruleset     conntrack -L     sysctl net.ipv4.ip_forward'], ['  tcpdump -ni IFACE   (replays what that interface saw during the last command; add -e for MACs)'],
      ['Change', 'dim'], ['  ip link add|set|del …     ip addr add|del …     ip route add|del|replace …     ip neigh flush all     ip netns add|del'], ['  nft add table|chain|rule …   nft insert rule …   nft delete rule … handle N   nft flush ruleset     sysctl -w net.ipv4.ip_forward=1'], ['  python3 -m http.server PORT [--bind IP]     pkill python3     conntrack -F     sleep SECONDS   (moves the clock)'],
      ['Where', 'dim'], ['  ip netns exec red COMMAND     ip -n red …     or pick another shell above the terminal'], ['  Names that resolve: red, blue, host, isp, web, localhost'],
    ];

    // Runs one command in one namespace. Returns lines of [text, class].
    function one(cmd, ns) {
      const a = tokenize(cmd.replace(/\s*&\s*$/, ''));
      while (a[0] === 'sudo') a.shift();
      const c = a.shift(), N = S.ns[ns];
      if (!c) return [];
      const opt = (k, d) => { const i = a.indexOf(k); if (i < 0) return d; const v = a[i + 1]; a.splice(i, 2); return v; };
      const flag = k => { const i = a.indexOf(k); if (i < 0) return false; a.splice(i, 1); return true; };
      const traffic = f => { const r = f(); T.result = r; return r.out; };
      switch (c) {
        case 'help': case '--help': return HELP;
        case 'ip': { const r = ipCmd(a, ns); if (r.sub) { if (/^(ba|z)?sh$/.test(r.sub[0])) { T.shell = r.ns; return []; } return one(r.sub.map(x => /[\s;{}"']/.test(x) || !x ? `'${x}'` : x).join(' '), r.ns); } return r; }
        case 'nft': return nftCmd(a, ns);
        case 'docker': return dockerCmd(a, ns);
        case 'lsns': return [[`${'NS'.padStart(12)} ${'NPROCS'.padStart(6)} ${'PID'.padStart(5)} COMMAND`, 'dim'], ...Object.keys(S.ns).filter(n => S.ns[n].kind !== 'remote').map(n => { const ps = pidsOf(n); return [`${nsId(n).slice(5, -1).padStart(12)} ${String(ps.length).padStart(6)} ${String(ps[0] ? ps[0].pid : '').padStart(5)} ${(ps[0] ? ps[0].prog : '').padEnd(10)}${n === 'host' ? '' : ` /run/netns/${n}`}`]; })];
        case 'readlink': { const m = /^\/proc\/(self|\$\$|\d+)\/ns\/net$/.exec(a[0] || ''); if (!m) fail('simulator: only readlink /proc/PID/ns/net is modelled here'); return [[nsId(/\d/.test(m[1]) ? nsOfPid(+m[1]) : ns)]]; }
        case 'nsenter': { const t = opt('-t') || opt('--target'); flag('-n'); flag('--net'); if (!t) fail('nsenter: no target PID specified'); const n = nsOfPid(+t); if (!a.length || /^(ba)?sh$/.test(a[0])) { T.shell = n; return []; } return one(a.join(' '), n); }
        case 'unshare': { flag('-n'); flag('--net'); if (!a.length || /^(ba)?sh$/.test(a[0])) fail('simulator: give unshare -n a command, for example: unshare -n ip link. The namespace disappears with it'); const n = 'temporary'; S.ns[n] = mkNs(n, 'netns'); addLink(n, 'lo', 'lo').addrs.push({ ip: '127.0.0.1', len: 8 }); try { return one(a.join(' '), n); } finally { linksOf(n).forEach(delLink); delete S.ns[n]; } }
        case 'ping': { const count = Math.min(3, Math.max(1, +opt('-c', 1) || 1)), size = +opt('-s', 56), df = opt('-M', '') === 'do', ttl = +opt('-t', 64); opt('-W'); opt('-I'); flag('-4'); flag('-n'); if (!a[0]) fail('ping: usage error: Destination address required'); return traffic(() => ping(ns, a[0], { count, size, df, ttl })); }
        case 'curl': {
          const upload = opt('-T') !== undefined; opt('--connect-timeout'); opt('-m'); opt('--max-time'); ['-s', '-v', '-i', '-I', '-sI', '-4', '-sS'].forEach(flag);
          const m = /^(?:http:\/\/)?([^:/\s]+)(?::(\d+))?(\/.*)?$/.exec(a[0] || ''); if (!m) fail(/^https/.test(a[0]) ? 'simulator: only http:// is modelled here' : 'curl: try \'curl --help\' for more information');
          const ip = resolveName(m[1]); if (!ip) fail(`curl: (6) Could not resolve host: ${m[1]}`);
          return traffic(() => curl(ns, ip, +(m[2] || 80), { upload }));
        }
        case 'nc': { ['-v', '-z', '-vz', '-zv', '-n'].forEach(flag); const ip = resolveName(a[0]), port = +a[1]; if (!ip || !port) fail('usage: nc DEST PORT'); return traffic(() => { const r = tcpOpen(ns, ip, port); if (!r.err) r.s.prog = 'nc'; return { ok: !r.err, why: r.err, out: [[r.err ? `nc: connect to ${ip} port ${port} (tcp) failed: ${{ ENETUNREACH: 'Network is unreachable', EHOSTUNREACH: 'No route to host', ECONNREFUSED: 'Connection refused', ETIMEDOUT: 'Connection timed out' }[r.err]}` : `Connection to ${ip} ${port} port [tcp/*] succeeded! (left open, see ss -tn)`, r.err ? 'err' : 'ok']] }; }); }
        case 'traceroute': case 'tracepath': flag('-n'); if (!a[0]) fail('Usage: traceroute DEST'); return traffic(() => traceroute(ns, a[0]));
        case 'ss': {
          const f = a.filter(x => x.startsWith('-')).join(''), L = /l/.test(f), all = /a/.test(f), rows = N.socks.filter(s => all || (s.kind === 'listen') === L).filter(s => all || s.state !== 'TIME-WAIT' || L);
          return [[`${'State'.padEnd(11)}${'Recv-Q'.padEnd(7)}${'Send-Q'.padEnd(7)}${'Local Address:Port'.padEnd(23)}${'Peer Address:Port'.padEnd(23)}${/p/.test(f) ? 'Process' : ''}`, 'dim'], ...rows.map(s => [`${(s.kind === 'listen' ? 'LISTEN' : s.state).padEnd(11)}${'0'.padEnd(7)}${(s.kind === 'listen' ? '4096' : '0').padEnd(7)}${`${s.ip}:${s.port}`.padEnd(23)}${(s.kind === 'listen' ? '0.0.0.0:*' : `${s.rip}:${s.rport}`).padEnd(23)}${/p/.test(f) ? `users:(("${s.prog}",pid=${s.pid},fd=${s.kind === 'listen' ? 3 : 4}))` : ''}`])];
        }
        case 'bridge': {
          const ports = linksOf(ns).filter(l => l.master);
          if (pre(a[0], 'link')) return ports.map(l => [`${l.idx}: ${ifname(l)}: ${flags(l)} mtu ${l.mtu} master ${S.links[l.master].name} state ${carrier(l) ? 'forwarding' : 'disabled'} priority 32 cost 2`]);
          if (pre(a[0], 'fdb')) return [...N.fdb.map(e => [`${e.mac} dev ${S.links[e.port].name} master ${S.links[e.br].name}`]), ...ports.map(l => [`${l.mac} dev ${l.name} master ${S.links[l.master].name} permanent`, 'dim'])];
          fail('Usage: bridge { link | fdb } show');
        }
        // falls through (unreachable)
        case 'conntrack': if (a[0] === '-F') { N.ct = []; return [['conntrack v1.4.8 (conntrack-tools): connection tracking table has been emptied.', 'dim']]; } return [...N.ct.map(e => [ctLine(e)]), [`conntrack v1.4.8 (conntrack-tools): ${N.ct.length} flow entries have been shown.`, 'dim']];
        case 'sysctl': {
          const w = flag('-w'), m = /^(net[./]ipv4[./]ip_forward)(?:=(\d+))?$/.exec(a.join('').replace(/\s/g, ''));
          if (!m) fail(`simulator: only net.ipv4.ip_forward is modelled here`);
          if (m[2] !== undefined || w) N.sysctl.ip_forward = +m[2] ? 1 : 0;
          return [[`net.ipv4.ip_forward = ${N.sysctl.ip_forward}`]];
        }
        case 'python3': {
          if (a[0] !== '-m' || a[1] !== 'http.server') fail('simulator: only "python3 -m http.server PORT [--bind IP]" is modelled here');
          const ip = opt('--bind') || opt('-b') || '0.0.0.0', port = +(a[2] || 8000);
          if (ip !== '0.0.0.0' && !localIps(ns).some(x => x.ip === ip)) fail('OSError: [Errno 99] Cannot assign requested address');
          if (N.socks.some(s => s.kind === 'listen' && s.port === port && (s.ip === ip || s.ip === '0.0.0.0' || ip === '0.0.0.0'))) fail(`OSError: [Errno 98] Address already in use  (port ${port} is taken in this namespace)`);
          N.socks.push({ kind: 'listen', ip, port, prog: 'python3', pid: S.pid++ }); return [[`Serving HTTP on ${ip} port ${port} (running in the background)`]];
        }
        case 'pkill': case 'killall': { const n = N.socks.length; N.socks = N.socks.filter(s => s.prog !== a[a.length - 1]); return n === N.socks.length ? [[`${c}: no process found`, 'err']] : []; }
        case 'tcpdump': {
          const e = a.some(x => /^-\w*e/.test(x)), i = a.findIndex(x => /^-\w*i$/.test(x)), dev = i >= 0 ? a[i + 1] : 'eth0';
          if (dev !== 'any') needLink(ns, dev);
          const rows = lastCaps.filter(x => x.ns === ns && (dev === 'any' || x.dev === dev)).filter((x, k, all) => !(x.dev === 'lo' && x.dir === 'In' && all[k - 1] && all[k - 1].dev === 'lo'));
          return [[`listening on ${dev}, link-type EN10MB (Ethernet). Replaying the last command:`, 'dim'], ...rows.map(x => [`12:00:00.${String(x.t).padStart(6, '0')} ${dev === 'any' ? `${x.dev.padEnd(9)} ${x.dir.padEnd(3)} ` : ''}${e ? `${x.eth.src} > ${x.eth.dst}, ` : ''}${x.line}`]), [`${rows.length} packets captured`, 'dim']];
        }
        case 'sleep': { const n = Math.min(1e6, +a[0] || 0); tick(n); return [[`(the simulated clock moved ${n} s; cached entries have aged)`, 'dim']]; }
        case 'hostname': return [[ns]];
        case 'cat': if (/resolv\.conf|hosts/.test(a[0] || '')) return Object.entries(HOSTS).map(([n, i]) => [`${i.padEnd(16)}${n}`]);
        // falls through
        default: fail(`${c}: command not found. This is a small simulator: type help to see what it knows`);
      }
    }

    // Runs a line of input (several commands may be joined with ; or &&).
    function exec(line, ns = 'host', { silent = false } = {}) {
      begin(silent);
      const out = []; let shell = null, result = null, ok = true;
      if (!S.ns[ns]) { T = null; return { out: [[`Cannot open network namespace "${ns}": No such file or directory`, 'err']], ok: false, shell: 'host', result: null, events: [], trips: [], caps: [] }; }
      for (const c of splitCmds(line)) {
        if (/^(exit|logout)$/.test(c)) { shell = 'host'; continue; }
        try { out.push(...one(c, shell || ns)); if (T.shell) { shell = T.shell; T.shell = null; } if (T.result) { result = T.result; ok = ok && result.ok; } }
        catch (e) { if (!(e instanceof CmdError)) throw e; out.push([e.message, 'err']); ok = false; break; }
      }
      if (T.caps.length && !silent) lastCaps = T.caps;
      const tr = T; T = null;
      return { out, ok, shell, result, events: tr.events, trips: tr.trips, caps: tr.caps };
    }
    // Runs commands against a copy of the world, so a check leaves no traces behind.
    function probe(f) { const keep = clone(S), caps = lastCaps; try { return f((c, ns) => exec(c, ns, { silent: true })); } finally { S = keep; lastCaps = caps; } }

    base();
    return {
      exec, probe, macOwner, oper, carrierOf: (l, st) => { const k = S; S = st || S; try { return carrier(l); } finally { S = k; } },
      describe: st => { const k = S; S = st || S; try { return Object.fromEntries(Object.keys(S.ns).map(n => { const N = S.ns[n]; return [n, { name: n, kind: N.kind, cons: Object.entries(S.cons).filter(([, c]) => c.ns === n).map(([k]) => k), fwd: N.sysctl.ip_forward, links: linksOf(n).map(l => ({ ...l, oper: oper(l), carrier: carrier(l), full: ifname(l), masterName: l.master ? S.links[l.master].name : null })), routes: [...N.routes].sort((a, b) => b.len - a.len).map(r => ({ id: r.id, text: routeLine(N, r) })), pmtu: { ...N.pmtu }, neigh: N.neigh.map(e => ({ ...e })), fdb: N.fdb.map(e => ({ mac: e.mac, port: S.links[e.port].name })), tables: N.tables, ct: N.ct.map(e => ({ id: e.id, text: ctLine(e), orig: e.orig, reply: e.reply, st: e.st, seen: e.seen, proto: e.orig.proto, nat: e.nat })), socks: N.socks.map(s => ({ ...s, key: s.kind === 'listen' ? `l${s.port}` : `${s.port}-${s.rport}` })) }]; })); } finally { S = k; } },
      get state() { return S; },
      snapshot: () => clone(S),
      restore: s => { S = clone(s); },
      reset: () => { base(); lastCaps = []; },
      load: cmds => { base(); lastCaps = []; for (const [ns, c] of cmds) { const r = exec(c, ns, { silent: true }); if (!r.ok) throw new Error(`setup failed: ${c}: ${r.out.map(x => x[0]).join(' ')}`); } Object.values(S.ns).forEach(N => { N.neigh = []; N.fdb = []; N.ct = []; N.pmtu = {}; N.socks = N.socks.filter(s => s.kind === 'listen'); }); },
    };
  }

  // ---------- Missions ----------
  // setup: commands that shape the world. tests: live checks, each run against a copy of the world.
  const ok = (cmd, ns) => run => run(cmd, ns).ok;
  // A machine with nothing but a network card, and a fresh Docker host: bridge and general rules, no containers.
  const BARE = [['host', 'nft flush ruleset'], ['host', 'ip netns del red'], ['host', 'ip netns del blue'], ['host', 'ip link del br0'], ['host', 'sysctl -w net.ipv4.ip_forward=0']];
  const CLEAN = [['host', 'ip netns del red'], ['host', 'ip netns del blue'], ['host', 'nft flush chain ip nat prerouting'], ['host', 'nft flush chain ip filter forward'], ['host', 'nft add rule ip filter forward ct state established,related accept'], ['host', 'nft add rule ip filter forward iifname br0 accept']];
  const MISSIONS = [
    { id: 'empty', group: 'Namespaces', title: 'An empty room', story: 'Create a network namespace and look around inside. This is what every container has before anything is connected to it.',
      look: 'It has its own interface list, its own routes and its own ports, and all of them are empty. Only lo exists, and even lo is down. Compare the same command on the host.',
      setup: BARE, run: [['host', 'ip netns add red'], ['red', 'ip link'], ['red', 'ping 127.0.0.1'], ['red', 'ip link set lo up'], ['red', 'ping 127.0.0.1'], ['red', 'ip route'], ['red', 'ping web'], ['host', 'lsns -t net']] },
    { id: 'ports', group: 'Namespaces', title: 'Two servers, one port 80', story: 'A second web server on port 80 fails, because the port is taken. In another namespace the same command works.',
      look: 'A port number belongs to a namespace, not to the machine. Three servers listen on port 80 here, and nobody disturbs anybody. ss shows a different list in each shell.',
      setup: [], run: [['host', 'python3 -m http.server 80'], ['host', 'python3 -m http.server 80'], ['red', 'python3 -m http.server 80'], ['host', 'ss -ltnp'], ['red', 'ss -ltnp'], ['host', 'curl http://10.10.0.2'], ['host', 'curl http://10.10.0.3']] },
    { id: 'cable', group: 'Namespaces', title: 'One cable, two namespaces', story: 'red and blue exist, but each is alone. Join them with one veth pair, without any switch.',
      look: 'A veth pair is created with both ends at once. Each end can be placed in a namespace and can have the same name, eth0.',
      setup: [...BARE, ['host', 'ip netns add red'], ['host', 'ip netns add blue'], ['red', 'ip link set lo up'], ['blue', 'ip link set lo up']],
      tests: [['Both namespaces have an eth0 that is up', run => ['red', 'blue'].every(n => /eth0\S*\s+UP/.test(run('ip -br link', n).out.map(x => x[0]).join('\n')))], ['red can ping blue (10.10.0.3)', ok('ping 10.10.0.3', 'red')], ['blue can ping red (10.10.0.2)', ok('ping 10.10.0.2', 'blue')]],
      hints: ['One command creates the cable and places both ends: ip link add eth0 netns red type veth peer name eth0 netns blue', 'Each end needs an address from the same subnet, 10.10.0.2/24 and 10.10.0.3/24, and must be switched on: ip -n red link set eth0 up'],
      fix: ['ip link add eth0 netns red type veth peer name eth0 netns blue', 'ip -n red addr add 10.10.0.2/24 dev eth0', 'ip -n blue addr add 10.10.0.3/24 dev eth0', 'ip -n red link set eth0 up', 'ip -n blue link set eth0 up'].map(c => ['host', c]),
      why: 'Two isolated network stacks now talk over a cable made of software. The host is not involved: it has no interface on this link and cannot ping either of them. For a third namespace you would need more cables, which is why the next mission adds a switch.',
      run: [['host', 'ip netns'], ['red', 'ip link'], ['host', 'ip link add eth0 netns red type veth peer name eth0 netns blue'], ['red', 'ip link']] },
    { id: 'build', group: 'Namespaces', title: 'Build a container network', story: 'A bare machine: one network card, no bridge, no namespaces, no firewall. Create what a container engine creates for you. The drawing fills in as the objects appear.',
      look: 'Use the names from the checklist so the drawing can show them: red, blue, br0, veth-red, veth-blue, and eth0 inside each namespace.',
      setup: BARE,
      tests: [
        ['Namespaces red and blue exist', run => run('ip -n red link show lo', 'host').ok && run('ip -n blue link show lo', 'host').ok],
        ['br0 is up and has both veth ends as ports', run => { const r = run('bridge link', 'host'); const s = r.out.map(x => x[0]).join('\n'); return /veth-red.*master br0/.test(s) && /veth-blue.*master br0/.test(s) && /br0\s+UP/.test(run('ip -br link', 'host').out.map(x => x[0]).join('\n')); }],
        ['red can ping blue (10.10.0.3)', ok('ping 10.10.0.3', 'red')],
        ['red can ping the host (10.10.0.1)', ok('ping 10.10.0.1', 'red')],
        ['red can ping web (198.51.100.20)', ok('ping 198.51.100.20', 'red')],
      ],
      hints: ['Start with two namespaces, then a bridge: ip netns add red, ip link add br0 type bridge, ip link set br0 up.', 'A veth pair can be created with one end already inside the namespace: ip link add veth-red type veth peer name eth0 netns red. Then attach the host end: ip link set veth-red master br0 up.', 'Inside red: give eth0 the address 10.10.0.2/24, set it up, and add a default route via 10.10.0.1. The last test also needs ip_forward=1 and a masquerade rule, because web cannot answer a private address.'],
      fix: ['ip netns add red', 'ip netns add blue', 'ip link add br0 type bridge', 'ip link set br0 up', 'ip addr add 10.10.0.1/24 dev br0', 'ip link add veth-red type veth peer name eth0 netns red', 'ip link add veth-blue type veth peer name eth0 netns blue', 'ip link set veth-red master br0 up', 'ip link set veth-blue master br0 up', 'ip -n red addr add 10.10.0.2/24 dev eth0', 'ip -n blue addr add 10.10.0.3/24 dev eth0', 'ip -n red link set eth0 up', 'ip -n blue link set eth0 up', 'ip -n red route add default via 10.10.0.1', 'ip -n blue route add default via 10.10.0.1', 'sysctl -w net.ipv4.ip_forward=1', 'nft add table ip nat', "nft add chain ip nat postrouting '{ type nat hook postrouting priority srcnat; policy accept; }'", 'nft add rule ip nat postrouting ip saddr 10.10.0.0/24 oifname eth0 masquerade'].map(c => ['host', c]),
      why: 'You built a container network: namespaces for isolation, veth pairs as cables, a bridge as the switch, the bridge address as the gateway, forwarding to make the host a router, and masquerade so private addresses can be answered. Docker runs the same steps for every bridge network.',
      run: [['host', 'ip netns add red'], ['host', 'ip link add br0 type bridge'], ['host', 'ip -br link']] },
    { id: 'drun', group: 'Namespaces', title: 'What docker run does', story: 'The bridge and the general rules exist, as on a fresh Docker host. Start two containers and read the Linux commands behind each docker command.',
      look: 'Nothing here is new: a namespace, a cable, an address, a route and a rule. The real engine gives the bridge the name docker0 and the cables names like veth519eb76, and it talks to the kernel directly instead of calling ip.',
      setup: [...CLEAN], run: [['host', 'docker run -d --name blue -p 8080:80 nginx'], ['web', 'curl http://203.0.113.10:8080'], ['host', 'docker run -d --name red alpine'], ['host', 'docker exec red ping 10.10.0.3'], ['host', 'docker ps'], ['host', 'docker inspect -f {{.State.Pid}} blue'], ['host', 'ip netns'], ['host', 'docker rm -f blue']] },
    { id: 'pod', group: 'Namespaces', title: 'Two containers, one namespace', story: 'Start a second container with --network container:blue. It gets no network of its own. This is how all containers of a Kubernetes pod are connected.',
      look: 'The box for red stays empty, because red lives in blue. Both see the same interfaces and the same ports, so they reach each other on localhost, and two web servers on port 80 would collide.',
      setup: [...CLEAN, ['host', 'docker run -d --name blue nginx']], run: [['host', 'docker run -d --name red --network container:blue alpine'], ['host', 'docker exec red curl http://localhost'], ['host', 'docker exec red ip addr'], ['host', 'lsns -t net'], ['host', 'docker run -d --name two --network container:blue httpd'], ['host', 'docker run -d --name three --network host nginx'], ['host', 'ss -ltnp']] },
    { id: 'none', group: 'Namespaces', title: 'Plug in a container by hand', story: 'This container was started with --network none. The engine created its namespace and stopped there. Finish the work yourself, without restarting the container.',
      look: 'You have done each step before. Use the free address 10.10.0.2 and the names veth-red and eth0.',
      setup: [...CLEAN, ['host', 'docker run -d --name blue nginx'], ['host', 'docker run -d --name red --network none nginx']],
      tests: [['The container red is still running', run => /\bred\b/.test(run('docker ps', 'host').out.map(x => x[0]).join('\n'))], ['red can ping blue (10.10.0.3)', ok('ping 10.10.0.3', 'red')], ['blue gets a page from red', ok('curl http://10.10.0.2', 'blue')], ['red can ping web (198.51.100.20)', ok('ping 198.51.100.20', 'red')]],
      hints: ['Look at what is missing: ip link and ip route inside red, compared with blue.', 'The cable: ip link add veth-red type veth peer name eth0 netns red, then ip link set veth-red master br0 up', 'Inside red: the address 10.10.0.2/24 on eth0, eth0 up, and a default route via 10.10.0.1'],
      fix: ['ip link add veth-red type veth peer name eth0 netns red', 'ip link set veth-red master br0 up', 'ip -n red addr add 10.10.0.2/24 dev eth0', 'ip -n red link set eth0 up', 'ip -n red route add default via 10.10.0.1'].map(c => ['host', c]),
      why: 'The web server in red never noticed. A namespace can be connected, changed and repaired from outside while its programs keep running. docker network connect does the same to a running container.',
      run: [['red', 'ip -br addr'], ['blue', 'ip -br addr'], ['red', 'ping 10.10.0.3'], ['host', 'bridge link']] },

    { id: 'l2', group: 'Follow a packet', title: 'Two neighbours', story: 'red and blue share one subnet, 10.10.0.0/24. Send one ping and watch how the kernel finds blue without any router.',
      look: 'The first ping needs ARP and the bridge has to learn where everyone is. Run it a second time and compare: the questions are gone because the answers are cached.',
      setup: [], run: [['red', 'ping blue'], ['red', 'ip neigh'], ['host', 'bridge fdb show'], ['red', 'ping blue']] },
    { id: 'gw', group: 'Follow a packet', title: 'Talk to the bridge', story: 'br0 is a switch, yet it has the address 10.10.0.1. Ping it and see where the packet leaves the switch and enters the host.',
      look: 'The frame carries br0’s own MAC, so it is passed up into the host’s IP stack: PREROUTING, routing, INPUT. Nothing is forwarded.',
      setup: [], run: [['red', 'ping host'], ['host', 'ip route get 10.10.0.2']] },
    { id: 'out', group: 'Follow a packet', title: 'Out to the internet', story: 'red has a private address. Fetch a page from web (198.51.100.20) and follow every rewrite on the way out and back.',
      look: 'Watch the source address change at POSTROUTING, the conntrack entry appear, and the reply being translated back at PREROUTING.',
      setup: [], run: [['red', 'curl http://web'], ['host', 'conntrack -L'], ['host', 'tcpdump -ni br0'], ['host', 'tcpdump -ni eth0']] },
    { id: 'dnat', group: 'Follow a packet', title: 'In through a published port', story: 'A client on the internet opens 203.0.113.10:8080. blue’s web server listens on 10.10.0.3:80. This is what docker run -p 8080:80 sets up.',
      look: 'The destination changes before the routing decision. That is why the packet ends in FORWARD and not in INPUT, and why the firewall rule names blue’s address and port 80.',
      setup: [], run: [['web', 'curl http://203.0.113.10:8080'], ['host', 'nft list ruleset'], ['red', 'curl http://203.0.113.10:8080']] },
    { id: 'lo', group: 'Follow a packet', title: 'A packet that never leaves', story: 'The host talks to its own SSH port. Follow a packet that uses the whole IP stack but no network card.',
      look: 'The route lookup answers from the local table, the packet goes through OUTPUT, POSTROUTING, lo, PREROUTING and INPUT. No ARP, no wire.',
      setup: [], run: [['host', 'nc 127.0.0.1 22'], ['host', 'ss -tnp'], ['host', 'ss -ltnp']] },
    { id: 'ttl', group: 'Follow a packet', title: 'How traceroute sees the path', story: 'Each router lowers the TTL by one and must complain when it reaches zero. traceroute turns those complaints into a map.',
      look: 'Each probe gets one hop further. The last machine answers “port unreachable” instead of “time exceeded”: that is how the end is recognised.',
      setup: [], run: [['red', 'traceroute web'], ['red', 'ping -t 1 web']] },

    { id: 'noroute', group: 'Repair', title: 'Network is unreachable', story: 'red can reach blue, but curl to web fails instantly.', setup: [['red', 'ip route del default']],
      tests: [['red reaches web', ok('curl http://web', 'red')]], run: [['red', 'curl http://web'], ['red', 'ping blue'], ['red', 'ip route'], ['red', 'ip route get 198.51.100.20']],
      hints: ['The failure is instant and red sends nothing at all. Which table is asked before a packet is even built?', 'Compare ip route in red with blue’s. One line is missing.'], fix: [['red', 'ip route add default via 10.10.0.1']],
      why: 'Without a matching route the system call itself fails. “Network is unreachable” is a message from your own kernel, not from the network.' },
    { id: 'fwd', group: 'Repair', title: 'The host will not pass it on', story: 'red can ping the host and blue, but nothing outside answers. There is no error, only silence.', setup: [['host', 'sysctl -w net.ipv4.ip_forward=0']],
      tests: [['red reaches web', ok('curl http://web', 'red')]], run: [['red', 'ping web'], ['red', 'ping host'], ['host', 'sysctl net.ipv4.ip_forward']],
      hints: ['Follow the ping. It reaches the host’s routing decision and ends there.', 'A machine only forwards packets for others if it has been told to be a router.'], fix: [['host', 'sysctl -w net.ipv4.ip_forward=1']],
      why: 'ip_forward is 0 by default on Linux. Packets that are not for the machine itself are thrown away without any message to the sender.' },
    { id: 'nonat', group: 'Repair', title: 'Requests leave, replies never come', story: 'web receives red’s packets (you can see them on its interface), but red gets no answer.', setup: [['host', 'nft delete table ip nat']],
      tests: [['red reaches web', ok('curl http://web', 'red')], ['web sees the host’s address, not a private one', run => { const r = run('ping web', 'red'); return r.caps.some(c => c.ns === 'web' && /203\.0\.113\.10 > 198/.test(c.line)); }]], run: [['red', 'ping web'], ['web', 'tcpdump -ni eth0'], ['web', 'ip route get 10.10.0.2'], ['host', 'nft list ruleset']],
      hints: ['Look at the source address when the packet arrives at web. Could the internet send a reply to it?', 'The host must replace the private source address on the way out. That belongs in a nat chain at the postrouting hook.', "Create it: nft add table ip nat, then nft add chain ip nat postrouting '{ type nat hook postrouting priority srcnat; }', then a rule that ends in masquerade."],
      fix: [['host', 'nft add table ip nat'], ['host', "nft add chain ip nat postrouting '{ type nat hook postrouting priority srcnat; policy accept; }'"], ['host', 'nft add rule ip nat postrouting ip saddr 10.10.0.0/24 oifname eth0 masquerade']],
      why: 'Communication needs a path in both directions. Private addresses have no route on the internet, so the source has to be translated to one that does. The alternative is a real return route, which you control inside your own network but not on the internet.' },
    { id: 'bind', group: 'Repair', title: 'Connection refused', story: 'blue runs a web server on port 8000. It works when you test it inside blue, but red is refused.', setup: [['blue', 'python3 -m http.server 8000 --bind 127.0.0.1']],
      tests: [['red reaches blue on port 8000', ok('curl http://blue:8000', 'red')]], run: [['red', 'curl http://blue:8000'], ['blue', 'curl http://127.0.0.1:8000'], ['blue', 'ss -ltnp']],
      hints: ['“Refused” means the packet arrived and blue’s kernel answered with RST. The network is fine.', 'Look at the Local Address column in ss -ltnp inside blue. Which address must the client use to match that socket?', 'Stop it with pkill python3 and start it again without the --bind 127.0.0.1.'], fix: [['blue', 'pkill python3'], ['blue', 'python3 -m http.server 8000']],
      why: 'A socket bound to 127.0.0.1 only matches packets addressed to 127.0.0.1, and those can only come from the same namespace. This is the usual reason why a service “works in the container” but not from outside.' },
    { id: 'fw', group: 'Repair', title: 'One-way firewall', story: 'Someone tightened the firewall. SYNs from red still leave, web answers, and yet every connection times out. Keep the drop policy: opening everything is not a fix.', setup: [['host', 'nft flush chain ip filter forward'], ['host', 'nft add rule ip filter forward iifname br0 oifname eth0 accept']],
      tests: [['red reaches web', ok('curl http://web', 'red')], ['The forward policy is still drop', run => /hook forward[^\n]*policy drop/.test(run('nft list ruleset', 'host').out.map(x => x[0]).join('\n'))], ['The internet still cannot open connections to red', run => { run('python3 -m http.server 9000', 'red'); run('ip route add 10.10.0.0/24 via 203.0.113.10', 'isp'); return !run('curl http://10.10.0.2:9000', 'web').ok; }]],
      run: [['red', 'curl http://web'], ['host', 'tcpdump -ni eth0'], ['host', 'nft list ruleset']],
      hints: ['Compare what eth0 saw with what br0 saw. The SYN-ACK arrives at the host. Where does it stop?', 'Replies travel from eth0 to br0. No rule describes that direction. You do not want to accept all of it, only packets that belong to a flow red started.', 'nft add rule ip filter forward ct state established,related accept'], fix: [['host', 'nft insert rule ip filter forward ct state established,related accept']],
      why: 'Firewalls see packets, not conversations. Connection tracking supplies the missing memory: “this packet is a reply to something we already allowed”. That is why the established,related rule is at the top of almost every real ruleset.' },
    { id: 'port', group: 'Repair', title: 'A cable that is not plugged in', story: 'red cannot reach blue, although both have correct addresses in the same subnet.', setup: [['host', 'ip link set veth-blue nomaster']],
      tests: [['red reaches blue', ok('ping blue', 'red')]], run: [['red', 'ping blue'], ['red', 'ip neigh'], ['host', 'bridge link'], ['blue', 'ip -br addr']],
      hints: ['“Destination Host Unreachable” comes from red itself: ARP got no answer. So this is a layer 2 problem.', 'Which ports belong to the switch? Compare bridge link with the two veth ends.'], fix: [['host', 'ip link set veth-blue master br0']],
      why: 'Being in the same subnet is a statement about addresses. It does not create a path. Here the link existed and was up, but the bridge did not have it as a port.' },
    { id: 'wronggw', group: 'Repair', title: 'A gateway that does not exist', story: 'red has a default route and local traffic works, but the internet is unreachable after a short delay.', setup: [['red', 'ip route replace default via 10.10.0.254']],
      tests: [['red reaches web', ok('curl http://web', 'red')]], run: [['red', 'curl http://web'], ['red', 'ip route'], ['red', 'ip neigh'], ['red', 'ping 10.10.0.254']],
      hints: ['The route lookup succeeds. Look at the step after it.', 'Which MAC address does red need, and who answers for it? ip neigh shows a FAILED entry.'], fix: [['red', 'ip route replace default via 10.10.0.1']],
      why: 'A route is a promise about the next hop, not a test. The kernel accepts any gateway address that looks on-link. Only ARP finds out whether anyone is there.' },
    { id: 'mtu', group: 'Repair', title: 'Small works, big hangs', story: 'The uplink now carries only 1400-byte packets. Pings and page loads work, but uploads connect and then freeze. A “security” rule was added on the host the same day.', setup: [['host', 'ip link set eth0 mtu 1400'], ['host', 'nft add table ip hardening'], ['host', "nft add chain ip hardening output '{ type filter hook output priority filter; policy accept; }'"], ['host', 'nft add rule ip hardening output icmp type destination-unreachable drop']],
      tests: [['Uploads from red finish', ok('curl -T big http://web', 'red')], ['Normal requests still work', ok('curl http://web', 'red')]], run: [['red', 'curl http://web'], ['red', 'curl -T big http://web'], ['red', 'ping -M do -s 1472 web'], ['host', 'nft list ruleset']],
      hints: ['The handshake uses 60-byte packets, the upload uses 1500-byte packets. Who notices that 1500 does not fit, and whom does it tell?', 'The host tries to send ICMP “fragmentation needed” to red. Follow that ICMP message.', 'Remove the rule that drops it: nft delete table ip hardening'], fix: [['host', 'nft delete table ip hardening']],
      why: 'Path MTU discovery depends on ICMP error messages. Block them and large packets vanish silently while small ones work: a path MTU black hole. Never drop ICMP destination-unreachable (IPv4) or packet-too-big (IPv6).' },
  ];

  root.createNetSim = createNetSim;
  root.NET_MISSIONS = MISSIONS;
  root.netSimUtil = { ip2n, n2ip, netOf, inNet, cidr };
})(typeof window !== 'undefined' ? window : globalThis);
