// Kubernetes cluster simulator for the course pages (k8s/cka-ckad.html).
// A small in-browser model of a cluster: nodes, the scheduler, the Deployment / ReplicaSet / DaemonSet controllers,
// the kubelet (image pulls, crash loops, static Pods from manifest files), Services with endpoints and DNS,
// and a kubectl that understands the commands a CKA / CKAD student types most.
// It is a teaching model, not Kubernetes: timings are shortened and only the listed kinds exist.
//
//   const sim = K8sSim.mount(element, { nodes, objects, files, tasks, chips, intro, ... });
//   sim.cluster   the Cluster (get / list / apply / remove / exec)
//   sim.term      the terminal (K.term)
//
// The page must define window.K (helpers: K.h, K.term, K.yaml, K.parseYaml, K.table) before mount() is called.
(() => {
  'use strict';
  const VERSION = 'v1.38.0';
  const ABC = 'bcdfghjklmnpqrstvwxz2456789';
  // image -> the port its process listens on (0 = no server). Any other image name fails to pull.
  const IMAGES = {
    nginx: 80, httpd: 80, caddy: 80, traefik: 80, haproxy: 80, wordpress: 80, redis: 6379, mysql: 3306, mariadb: 3306, postgres: 5432, mongo: 27017,
    memcached: 11211, rabbitmq: 5672, tomcat: 8080, registry: 5000, 'kodekloud/webapp-color': 8080, 'gcr.io/google-samples/hello-app': 8080,
    'kodekloud/event-simulator': 0, 'registry.k8s.io/pause': 0, 'registry.k8s.io/e2e-test-images/agnhost': 8080, 'nicolaka/netshoot': 0,
    busybox: 0, alpine: 0, ubuntu: 0, debian: 0, python: 0, node: 0, golang: 0, 'curlimages/curl': 0, 'bitnami/kubectl': 0,
    'registry.k8s.io/kube-apiserver': 6443, 'registry.k8s.io/kube-controller-manager': 10257, 'registry.k8s.io/kube-scheduler': 10259, 'registry.k8s.io/etcd': 2379,
    'registry.k8s.io/kube-proxy': 10256, 'registry.k8s.io/coredns/coredns': 53, 'registry.k8s.io/metrics-server/metrics-server': 10250,
    'fluent/fluentd': 0, 'quay.io/prometheus/node-exporter': 9100, 'docker.io/calico/node': 0, 'ghcr.io/flannel-io/flannel': 0,
  };
  // these exit at once when started without a long-running command (they have no server process)
  const EXITS = ['busybox', 'alpine', 'ubuntu', 'debian', 'python', 'node', 'golang', 'curlimages/curl', 'bitnami/kubectl'];

  const clone = o => o === undefined ? undefined : JSON.parse(JSON.stringify(o));
  const hashStr = (s, n = 10) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } let out = ''; for (let i = 0; i < n; i++) { out += ABC[h % ABC.length]; h = (Math.imul(h, 1103515245) + 12345 + i) >>> 0; h = (h ^ (h >>> 11)) >>> 0; } return out; };
  const rnd = n => { let s = ''; for (let i = 0; i < n; i++) s += ABC[Math.floor(Math.random() * ABC.length)]; return s; };
  const b64 = s => typeof btoa === 'function' ? btoa(unescape(encodeURIComponent(String(s)))) : Buffer.from(String(s)).toString('base64');
  const unb64 = s => { try { return typeof atob === 'function' ? decodeURIComponent(escape(atob(s))) : Buffer.from(s, 'base64').toString(); } catch { return s; } };
  const imageInfo = img => {
    let s = String(img || '').trim(), repo = s, tag = 'latest';
    const at = s.indexOf('@'); if (at >= 0) { repo = s.slice(0, at); tag = 'digest'; }
    else { const c = s.lastIndexOf(':'); if (c > s.lastIndexOf('/')) { repo = s.slice(0, c); tag = s.slice(c + 1); } }
    repo = repo.replace(/^docker\.io\//, '').replace(/^library\//, '');
    const ok = repo in IMAGES && /^\w[\w.\-]*$/.test(tag) && !/(broken|wrong|typo|doesnotexist|missing|invalid|notfound)/i.test(tag);
    return { repo, tag, ok, port: IMAGES[repo] || 0, exits: EXITS.includes(repo) };
  };
  const fmtAge = ms => {
    const s = Math.max(0, Math.floor(ms / 1000));
    if (s < 120) return s + 's';
    const m = Math.floor(s / 60); if (m < 10) return m + 'm' + (s % 60 ? (s % 60) + 's' : '');
    if (m < 180) return m + 'm';
    const h = Math.floor(m / 60); if (h < 8) return h + 'h' + (m % 60 ? (m % 60) + 'm' : '');
    if (h < 48) return h + 'h';
    const d = Math.floor(h / 24); if (d < 8) return d + 'd' + (h % 24 ? (h % 24) + 'h' : '');
    return d + 'd';
  };
  const parseAge = a => { if (typeof a === 'number') return a; const m = String(a || '').match(/^(\d+)([smhd])$/); return m ? +m[1] * { s: 1e3, m: 6e4, h: 36e5, d: 864e5 }[m[2]] : 0; };
  const cpuOf = v => { if (v == null) return 0; const s = String(v); return s.endsWith('m') ? parseInt(s, 10) : Math.round(parseFloat(s) * 1000); };
  const memOf = v => { if (v == null) return 0; const m = String(v).match(/^([\d.]+)\s*(Ki|Mi|Gi|Ti|k|M|G|T)?$/); if (!m) return 0; return parseFloat(m[1]) * ({ Ki: 1 / 1024, Mi: 1, Gi: 1024, Ti: 1048576, k: 1 / 1048.576, M: 0.9537, G: 953.7, T: 953674 }[m[2]] || 1 / 1048576); };
  const selFn = sel => {
    const terms = String(sel || '').split(',').map(s => s.trim()).filter(Boolean).map(t => {
      let m;
      if ((m = t.match(/^([\w.\/\-]+)\s*!=\s*(.*)$/))) return l => l[m[1]] !== m[2];
      if ((m = t.match(/^([\w.\/\-]+)\s*==?\s*(.*)$/))) return l => l[m[1]] === m[2];
      if ((m = t.match(/^!([\w.\/\-]+)$/))) return l => !(m[1] in l);
      return l => t in l;
    });
    return labels => terms.every(f => f(labels || {}));
  };
  const matchLabels = (sel, labels) => { const ks = Object.keys(sel || {}); return ks.length > 0 && ks.every(k => (labels || {})[k] === String(sel[k])); };
  const labelStr = l => Object.entries(l || {}).map(([k, v]) => k + '=' + v).join(',') || '<none>';
  const KubeErr = class extends Error {};
  const fail = msg => { throw new KubeErr(msg); };

  /* kinds: apiVersion, namespaced, names (plural first), the prefix kubectl prints */
  const KINDS = {
    Pod: { apiVersion: 'v1', namespaced: true, names: ['pods', 'pod', 'po'], out: 'pod' },
    Deployment: { apiVersion: 'apps/v1', namespaced: true, names: ['deployments', 'deployment', 'deploy', 'deployments.apps', 'deployment.apps'], out: 'deployment.apps' },
    ReplicaSet: { apiVersion: 'apps/v1', namespaced: true, names: ['replicasets', 'replicaset', 'rs', 'replicaset.apps'], out: 'replicaset.apps' },
    DaemonSet: { apiVersion: 'apps/v1', namespaced: true, names: ['daemonsets', 'daemonset', 'ds', 'daemonset.apps'], out: 'daemonset.apps' },
    Service: { apiVersion: 'v1', namespaced: true, names: ['services', 'service', 'svc'], out: 'service' },
    ConfigMap: { apiVersion: 'v1', namespaced: true, names: ['configmaps', 'configmap', 'cm'], out: 'configmap' },
    Secret: { apiVersion: 'v1', namespaced: true, names: ['secrets', 'secret'], out: 'secret' },
    Namespace: { apiVersion: 'v1', namespaced: false, names: ['namespaces', 'namespace', 'ns'], out: 'namespace' },
    Node: { apiVersion: 'v1', namespaced: false, names: ['nodes', 'node', 'no'], out: 'node' },
  };

  class Cluster {
    constructor(cfg = {}) {
      this.cfg = cfg;
      this.kinds = { ...KINDS, ...(cfg.kinds || {}) };
      this.objs = new Map(); this.events = []; this.files = new Map();
      this.skew = 0; this.uidN = 0; this.ipN = {}; this.svcN = 20; this.portN = 30000 + Math.floor(Math.random() * 2000);
      this.ctxNs = cfg.namespace || 'default'; this.host = null; this.env = {}; this.metrics = !!cfg.metrics;
      this.system = cfg.system !== false;
      const nodes = cfg.nodes || [{ name: 'controlplane', role: 'control-plane' }, { name: 'node01' }, { name: 'node02' }];
      this.cp = (nodes.find(n => n.role === 'control-plane') || nodes[0]).name;
      this.host = this.cp;
      ['default', 'kube-system', 'kube-public', 'kube-node-lease'].forEach(n => this.put({ kind: 'Namespace', apiVersion: 'v1', metadata: this.meta(n, null, {}, '12d'), status: { phase: 'Active' } }));
      nodes.forEach((n, i) => {
        const cp = n.role === 'control-plane';
        this.put({
          kind: 'Node', apiVersion: 'v1',
          metadata: this.meta(n.name, null, { 'kubernetes.io/hostname': n.name, 'kubernetes.io/os': 'linux', 'kubernetes.io/arch': 'amd64', ...(cp ? { 'node-role.kubernetes.io/control-plane': '' } : {}), ...(n.labels || {}) }, '12d'),
          spec: { unschedulable: !!n.unschedulable, taints: [...(cp && n.taint !== false ? [{ key: 'node-role.kubernetes.io/control-plane', effect: 'NoSchedule' }] : []), ...(n.taints || [])] },
          status: { ready: n.ready !== false, downSince: 0 },
          sim: { idx: i, ip: '192.168.56.' + (10 + i), cpu: cpuOf(n.cpu || 2), mem: memOf(n.memory || '4Gi'), kubelet: n.kubelet || 'active', kubeletLog: n.kubeletLog || [], version: n.version || cfg.version || VERSION, cp },
        });
        this.files.set(n.name + ':/var/lib/kubelet/config.yaml', 'apiVersion: kubelet.config.k8s.io/v1beta1\nkind: KubeletConfiguration\ncgroupDriver: systemd\nclusterDNS:\n- 10.96.0.10\nclusterDomain: cluster.local\nstaticPodPath: /etc/kubernetes/manifests\n');
      });
      if (this.system) this.bootSystem();
      Object.entries(cfg.files || {}).forEach(([k, v]) => this.files.set(k.includes(':') ? k : this.cp + ':' + this.abs(k), v));
      (cfg.objects || []).forEach(m => { try { this.apply(typeof m === 'string' ? K.parseYaml(m)[0] : clone(m), { age: m && m._age || cfg.age || '5m' }); } catch (e) { console.error('K8sSim object', e.message, m); } });
      if (cfg.setup) cfg.setup(this);
      for (let i = 0; i < 14; i++) { this.skew += 1500; this.tick(); }       // let everything settle before the student sees it
      this.events = this.events.filter(e => e.type !== 'Normal');
    }
    now() { return Date.now() + this.skew; }
    meta(name, ns, labels, age) { return { name, ...(ns ? { namespace: ns } : {}), labels: labels || {}, annotations: {}, uid: 'u' + (++this.uidN), creationTimestamp: this.now() - parseAge(age) }; }
    key(kind, ns, name) { return kind + '/' + (this.kinds[kind].namespaced ? ns : '') + '/' + name; }
    put(o) { this.objs.set(this.key(o.kind, o.metadata.namespace, o.metadata.name), o); return o; }
    get(kind, name, ns) { return this.objs.get(this.key(kind, ns || this.ctxNs, name)); }
    list(kind, ns) { const out = []; for (const o of this.objs.values()) if (o.kind === kind && (ns == null || !this.kinds[kind].namespaced || o.metadata.namespace === ns)) out.push(o); return out; }
    drop(o) { this.objs.delete(this.key(o.kind, o.metadata.namespace, o.metadata.name)); }
    owned(kind, owner) { return this.list(kind, owner.metadata.namespace).filter(o => (o.metadata.ownerReferences || []).some(r => r.uid === owner.metadata.uid)); }
    event(o, type, reason, message, from) {
      const ref = (this.kinds[o.kind].out || o.kind.toLowerCase()).split('.')[0] + '/' + o.metadata.name, ns = o.metadata.namespace || 'default';
      const last = this.events.find(e => e.ref === ref && e.ns === ns && e.reason === reason && e.message === message);
      if (last) { last.count++; last.ts = this.now(); return; }
      this.events.push({ ns, ref, uid: o.metadata.uid, type, reason, message, from: from || 'kubelet', ts: this.now(), count: 1 });
      if (this.events.length > 400) this.events.splice(0, 100);
    }
    abs(p) { if (p.startsWith('/')) return p; if (p.startsWith('~/')) return '/root/' + p.slice(2); return '/root/' + p.replace(/^\.\//, ''); }
    fkey(p, host) { return (host || this.host) + ':' + this.abs(p); }

    /* ── the system namespace: control plane static Pods are real files on the control plane node ── */
    bootSystem() {
      const cp = this.cp, v = this.cfg.version || VERSION;
      const stat = (name, image, command) => `apiVersion: v1\nkind: Pod\nmetadata:\n  name: ${name}\n  namespace: kube-system\n  labels:\n    component: ${name}\n    tier: control-plane\nspec:\n  containers:\n  - name: ${name}\n    image: ${image}\n    command:\n${command.map(c => '    - ' + c).join('\n')}\n  hostNetwork: true\n  priorityClassName: system-node-critical\n`;
      const dir = cp + ':/etc/kubernetes/manifests/';
      this.files.set(dir + 'etcd.yaml', stat('etcd', 'registry.k8s.io/etcd:3.6.5-0', ['etcd', '--data-dir=/var/lib/etcd', '--listen-client-urls=https://127.0.0.1:2379,https://192.168.56.10:2379', '--cert-file=/etc/kubernetes/pki/etcd/server.crt', '--key-file=/etc/kubernetes/pki/etcd/server.key', '--trusted-ca-file=/etc/kubernetes/pki/etcd/ca.crt']));
      this.files.set(dir + 'kube-apiserver.yaml', stat('kube-apiserver', 'registry.k8s.io/kube-apiserver:' + v, ['kube-apiserver', '--advertise-address=192.168.56.10', '--authorization-mode=Node,RBAC', '--enable-admission-plugins=NodeRestriction', '--etcd-servers=https://127.0.0.1:2379', '--client-ca-file=/etc/kubernetes/pki/ca.crt', '--service-cluster-ip-range=10.96.0.0/12']));
      this.files.set(dir + 'kube-controller-manager.yaml', stat('kube-controller-manager', 'registry.k8s.io/kube-controller-manager:' + v, ['kube-controller-manager', '--kubeconfig=/etc/kubernetes/controller-manager.conf', '--cluster-cidr=10.244.0.0/16', '--leader-elect=true']));
      this.files.set(dir + 'kube-scheduler.yaml', stat('kube-scheduler', 'registry.k8s.io/kube-scheduler:' + v, ['kube-scheduler', '--kubeconfig=/etc/kubernetes/scheduler.conf', '--leader-elect=true']));
      this.put({ kind: 'Service', apiVersion: 'v1', metadata: this.meta('kubernetes', 'default', { component: 'apiserver', provider: 'kubernetes' }, '12d'), spec: { type: 'ClusterIP', clusterIP: '10.96.0.1', ports: [{ name: 'https', port: 443, targetPort: 6443, protocol: 'TCP' }] } });
      this.put({ kind: 'Service', apiVersion: 'v1', metadata: this.meta('kube-dns', 'kube-system', { 'k8s-app': 'kube-dns' }, '12d'), spec: { type: 'ClusterIP', clusterIP: '10.96.0.10', selector: { 'k8s-app': 'kube-dns' }, ports: [{ name: 'dns', port: 53, targetPort: 53, protocol: 'UDP' }, { name: 'dns-tcp', port: 53, targetPort: 53, protocol: 'TCP' }] } });
      this.put({ kind: 'ConfigMap', apiVersion: 'v1', metadata: this.meta('coredns', 'kube-system', {}, '12d'), data: { Corefile: '.:53 {\n    errors\n    health\n    ready\n    kubernetes cluster.local in-addr.arpa ip6.arpa {\n       pods insecure\n       fallthrough in-addr.arpa ip6.arpa\n    }\n    prometheus :9153\n    forward . /etc/resolv.conf\n    cache 30\n    loop\n    reload\n    loadbalance\n}\n' } });
      const tol = [{ operator: 'Exists' }];
      this.apply({ apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name: 'coredns', namespace: 'kube-system', labels: { 'k8s-app': 'kube-dns' } }, spec: { replicas: 2, selector: { matchLabels: { 'k8s-app': 'kube-dns' } }, template: { metadata: { labels: { 'k8s-app': 'kube-dns' } }, spec: { containers: [{ name: 'coredns', image: 'registry.k8s.io/coredns/coredns:v1.13.1' }], tolerations: tol } } } }, { age: '12d' });
      this.apply({ apiVersion: 'apps/v1', kind: 'DaemonSet', metadata: { name: 'kube-proxy', namespace: 'kube-system', labels: { 'k8s-app': 'kube-proxy' } }, spec: { selector: { matchLabels: { 'k8s-app': 'kube-proxy' } }, template: { metadata: { labels: { 'k8s-app': 'kube-proxy' } }, spec: { containers: [{ name: 'kube-proxy', image: 'registry.k8s.io/kube-proxy:' + v }], tolerations: tol } } } }, { age: '12d' });
    }
    compUp(name) {                       /* is a control plane component running? */
      if (!this.system) return true;
      const p = this.get('Pod', name + '-' + this.cp, 'kube-system');
      return !!p && this.podReady(p);
    }
    dnsUp() { if (!this.system) return true; return this.list('Pod', 'kube-system').some(p => (p.metadata.labels || {})['k8s-app'] === 'kube-dns' && this.podReady(p)) && !!this.get('Service', 'kube-dns', 'kube-system'); }

    /* ── create / update from a manifest ── */
    resolveKind(word) { const w = String(word).toLowerCase(); for (const [k, d] of Object.entries(this.kinds)) if (d.names.includes(w) || k.toLowerCase() === w) return k; return null; }
    normalize(m, file) {
      if (!m || typeof m !== 'object' || Array.isArray(m)) fail('error: error parsing ' + (file || 'manifest') + ': the file does not contain a Kubernetes object');
      if (!m.kind) fail('error: error validating "' + (file || 'manifest') + '": error validating data: kind not set');
      if (!m.apiVersion) fail('error: error validating "' + (file || 'manifest') + '": error validating data: apiVersion not set');
      const kind = Object.keys(this.kinds).find(k => k === m.kind);
      const name = m.metadata && m.metadata.name;
      if (!kind || this.kinds[kind].apiVersion !== m.apiVersion) fail(`error: resource mapping not found for name: "${name || ''}" namespace: "${(m.metadata && m.metadata.namespace) || ''}" from "${file || 'manifest'}": no matches for kind "${m.kind}" in version "${m.apiVersion}"\nensure CRDs are installed first`);
      if (!name) fail(`error: error validating "${file || 'manifest'}": error validating data: [metadata.name: Required value]`);
      if (!/^[a-z0-9]([a-z0-9.\-]*[a-z0-9])?$/.test(String(name))) fail(`The ${kind} "${name}" is invalid: metadata.name: Invalid value: "${name}": a lowercase RFC 1123 subdomain must consist of lower case alphanumeric characters, '-' or '.', and must start and end with an alphanumeric character`);
      const def = this.kinds[kind], o = { kind, apiVersion: m.apiVersion, metadata: { name: String(name), labels: {}, annotations: {} } };
      if (def.namespaced) o.metadata.namespace = m.metadata.namespace || this.ctxNs;
      Object.entries(m.metadata.labels || {}).forEach(([k, v]) => { o.metadata.labels[k] = String(v); });
      Object.entries(m.metadata.annotations || {}).forEach(([k, v]) => { o.metadata.annotations[k] = String(v); });
      const podSpec = (spec, where) => {
        if (!spec || !Array.isArray(spec.containers) || !spec.containers.length) fail(`The ${kind} "${name}" is invalid: ${where}.containers: Required value`);
        const seen = new Set();
        spec.containers.forEach((c, i) => {
          if (!c || !c.name) fail(`The ${kind} "${name}" is invalid: ${where}.containers[${i}].name: Required value`);
          if (!c.image) fail(`The ${kind} "${name}" is invalid: ${where}.containers[${i}].image: Required value`);
          if (seen.has(c.name)) fail(`The ${kind} "${name}" is invalid: ${where}.containers[${i}].name: Duplicate value: "${c.name}"`);
          seen.add(c.name);
        });
        const s = clone(spec);
        return s;
      };
      const tpl = (spec, restart) => {
        if (!spec || !spec.selector || !spec.selector.matchLabels || !Object.keys(spec.selector.matchLabels).length) fail(`The ${kind} "${name}" is invalid: spec.selector: Required value`);
        if (!spec.template) fail(`The ${kind} "${name}" is invalid: spec.template: Required value`);
        const tl = (spec.template.metadata && spec.template.metadata.labels) || {};
        if (!matchLabels(spec.selector.matchLabels, Object.fromEntries(Object.entries(tl).map(([k, v]) => [k, String(v)])))) fail(`The ${kind} "${name}" is invalid: spec.template.metadata.labels: Invalid value: map[string]string{${Object.entries(tl).map(([k, v]) => `"${k}":"${v}"`).join(', ')}}: \`selector\` does not match template \`labels\``);
        const ps = podSpec(spec.template.spec, 'spec.template.spec');
        if (ps.restartPolicy && ps.restartPolicy !== 'Always') fail(`The ${kind} "${name}" is invalid: spec.template.spec.restartPolicy: Unsupported value: "${ps.restartPolicy}": supported values: "Always"`);
        return { metadata: { labels: Object.fromEntries(Object.entries(tl).map(([k, v]) => [k, String(v)])), annotations: clone((spec.template.metadata && spec.template.metadata.annotations) || undefined) }, spec: ps };
      };
      if (kind === 'Pod') { o.spec = podSpec(m.spec, 'spec'); o.spec.restartPolicy = o.spec.restartPolicy || 'Always'; if (!['Always', 'OnFailure', 'Never'].includes(o.spec.restartPolicy)) fail(`The Pod "${name}" is invalid: spec.restartPolicy: Unsupported value: "${o.spec.restartPolicy}": supported values: "Always", "OnFailure", "Never"`); }
      else if (kind === 'Deployment') { o.spec = { replicas: m.spec && m.spec.replicas != null ? +m.spec.replicas : 1, selector: clone(m.spec && m.spec.selector), strategy: clone((m.spec && m.spec.strategy) || { type: 'RollingUpdate' }), paused: !!(m.spec && m.spec.paused) || undefined, template: tpl(m.spec) }; if (!Number.isInteger(o.spec.replicas) || o.spec.replicas < 0) fail(`The Deployment "${name}" is invalid: spec.replicas: Invalid value: must be greater than or equal to 0`); }
      else if (kind === 'ReplicaSet') o.spec = { replicas: m.spec && m.spec.replicas != null ? +m.spec.replicas : 1, selector: clone(m.spec && m.spec.selector), template: tpl(m.spec) };
      else if (kind === 'DaemonSet') { if (m.spec && m.spec.replicas != null) fail(`Error from server (BadRequest): error when creating "${file || 'manifest'}": DaemonSet in version "v1" cannot be handled as a DaemonSet: strict decoding error: unknown field "spec.replicas"`); o.spec = { selector: clone(m.spec && m.spec.selector), template: tpl(m.spec) }; }
      else if (kind === 'Service') {
        const s = m.spec || {};
        if (!Array.isArray(s.ports) || !s.ports.length) fail(`The Service "${name}" is invalid: spec.ports: Required value`);
        const type = s.type || 'ClusterIP';
        if (!['ClusterIP', 'NodePort', 'LoadBalancer', 'ExternalName'].includes(type)) fail(`The Service "${name}" is invalid: spec.type: Unsupported value: "${type}": supported values: "ClusterIP", "ExternalName", "LoadBalancer", "NodePort"`);
        o.spec = { type, selector: s.selector ? Object.fromEntries(Object.entries(s.selector).map(([k, v]) => [k, String(v)])) : undefined, clusterIP: s.clusterIP, ports: s.ports.map((p, i) => {
          if (p.port == null) fail(`The Service "${name}" is invalid: spec.ports[${i}].port: Required value`);
          if (p.nodePort != null && (p.nodePort < 30000 || p.nodePort > 32767)) fail(`The Service "${name}" is invalid: spec.ports[${i}].nodePort: Invalid value: ${p.nodePort}: provided port is not in the valid range. The range of valid ports is 30000-32767`);
          if (p.nodePort != null && type === 'ClusterIP') fail(`The Service "${name}" is invalid: spec.ports[${i}].nodePort: Forbidden: may not be used when \`type\` is 'ClusterIP'`);
          return { name: p.name, protocol: p.protocol || 'TCP', port: +p.port, targetPort: p.targetPort != null ? p.targetPort : +p.port, nodePort: p.nodePort };
        }) };
      }
      else if (kind === 'ConfigMap') o.data = Object.fromEntries(Object.entries(m.data || {}).map(([k, v]) => [k, String(v)]));
      else if (kind === 'Secret') { o.type = m.type || 'Opaque'; o.data = { ...(m.data || {}) }; Object.entries(m.stringData || {}).forEach(([k, v]) => { o.data[k] = b64(v); }); }
      else if (kind === 'Namespace') o.status = { phase: 'Active' };
      else if (kind === 'Node') fail('error: nodes are created by joining a machine to the cluster (kubeadm join), not from a manifest');
      else { Object.keys(m).forEach(k => { if (!['kind', 'apiVersion', 'metadata', 'status'].includes(k)) o[k] = clone(m[k]); }); if (def.validate) def.validate(o, this, fail); }
      return o;
    }
    /* apply a manifest object. mode: apply | create | replace. Returns the line kubectl prints. */
    apply(m, opt = {}) {
      const o = this.normalize(m, opt.file), def = this.kinds[o.kind], ns = o.metadata.namespace;
      if (def.namespaced && !this.get('Namespace', ns)) fail(`Error from server (NotFound): error when creating "${opt.file || 'manifest'}": namespaces "${ns}" not found`);
      const old = this.get(o.kind, o.metadata.name, ns), ref = def.out + '/' + o.metadata.name, plural = def.names[0];
      if (!old) {
        if (opt.mode === 'replace') fail(`Error from server (NotFound): error when replacing "${opt.file || 'manifest'}": ${plural} "${o.metadata.name}" not found`);
        o.metadata.uid = 'u' + (++this.uidN); o.metadata.creationTimestamp = this.now() - parseAge(opt.age);
        if (opt.owner) o.metadata.ownerReferences = [{ kind: opt.owner.kind, name: opt.owner.metadata.name, uid: opt.owner.metadata.uid, controller: true }];
        if (o.kind === 'Pod') this.initPod(o);
        if (o.kind === 'Service') { if (o.spec.type !== 'ExternalName' && o.spec.clusterIP !== 'None' && !o.spec.clusterIP) o.spec.clusterIP = '10.' + (96 + (this.svcN >> 8)) + '.' + ((this.svcN * 37) % 250) + '.' + ((this.svcN++ * 53) % 250 + 2); if (o.spec.type === 'NodePort' || o.spec.type === 'LoadBalancer') o.spec.ports.forEach(p => { if (!p.nodePort) p.nodePort = this.portN++; }); }
        this.put(o);
        if (def.onCreate) def.onCreate(o, this);
        return ref + ' created';
      }
      if (opt.mode === 'create') fail(`Error from server (AlreadyExists): error when creating "${opt.file || 'manifest'}": ${plural} "${o.metadata.name}" already exists`);
      const before = JSON.stringify([old.spec, old.data, old.metadata.labels, old.metadata.annotations]);
      if (o.kind === 'Pod') {
        const strip = s => { const c = clone(s); c.containers.forEach(x => { delete x.image; }); delete c.nodeName; delete c.restartPolicy; delete c.tolerations; return JSON.stringify(c); };
        const os = clone(old.spec); if (!o.spec.nodeName) delete os.nodeName;
        if (strip(o.spec) !== strip(old.spec)) fail(`The Pod "${o.metadata.name}" is invalid: spec: Forbidden: pod updates may not change fields other than \`spec.containers[*].image\`,\`spec.initContainers[*].image\`,\`spec.activeDeadlineSeconds\`,\`spec.tolerations\` (only additions to existing tolerations),\`spec.terminationGracePeriodSeconds\` (allow it to be set to 1 if it was previously negative)`);
        o.spec.containers.forEach((c, i) => { old.spec.containers[i].image = c.image; });
      } else if (o.kind === 'Service') { o.spec.clusterIP = old.spec.clusterIP; o.spec.ports.forEach((p, i) => { if (!p.nodePort && old.spec.ports[i] && o.spec.type !== 'ClusterIP') p.nodePort = old.spec.ports[i].nodePort || this.portN++; }); old.spec = o.spec; }
      else { Object.keys(o).forEach(k => { if (!['kind', 'apiVersion', 'metadata', 'status'].includes(k)) old[k] = o[k]; }); }
      old.metadata.labels = o.metadata.labels;
      old.metadata.annotations = { ...Object.fromEntries(Object.entries(old.metadata.annotations).filter(([k]) => k.startsWith('deployment.kubernetes.io/'))), ...o.metadata.annotations };
      const after = JSON.stringify([old.spec, old.data, old.metadata.labels, old.metadata.annotations]);
      return ref + (opt.mode === 'replace' ? ' replaced' : before === after ? ' unchanged' : ' configured');
    }
    initPod(p) { p.status = { phase: 'Pending', cs: p.spec.containers.map(() => ({ state: 'waiting', reason: '', restarts: 0, ready: false, since: 0, exit: null })), scheduledAt: p.spec.nodeName ? this.now() : 0, startedAt: 0 }; }
    /* delete with cascade. opt.force removes a Pod at once. */
    remove(o, opt = {}) {
      if (o.kind === 'Pod') { if (opt.force || !o.spec.nodeName) { this.drop(o); return; } if (!o.metadata.deletionTimestamp) { o.metadata.deletionTimestamp = this.now(); this.event(o, 'Normal', 'Killing', 'Stopping container ' + o.spec.containers[0].name); } return; }
      if (o.kind === 'Namespace') { for (const x of [...this.objs.values()]) if (x.metadata.namespace === o.metadata.name) this.drop(x); if (this.ctxNs === o.metadata.name) this.ctxNs = 'default'; }
      if (o.kind === 'Deployment') this.owned('ReplicaSet', o).forEach(r => this.remove(r, opt));
      if (o.kind === 'ReplicaSet' || o.kind === 'DaemonSet') this.owned('Pod', o).forEach(p => this.remove(p, opt));
      const def = this.kinds[o.kind]; if (def.onDelete) def.onDelete(o, this);
      this.drop(o);
    }

    /* ── pod status helpers ── */
    podReady(p) { return !p.metadata.deletionTimestamp && p.status.phase === 'Running' && p.status.cs.every(c => c.ready); }
    podLive(p) { return !p.metadata.deletionTimestamp && p.status.phase !== 'Succeeded' && p.status.phase !== 'Failed'; }
    podStatus(p) {
      if (p.metadata.deletionTimestamp) return 'Terminating';
      const w = p.status.cs.find(c => c.state === 'waiting' && c.reason && c.reason !== 'ContainerCreating'); if (w) return w.reason;
      if (p.status.phase === 'Succeeded') return 'Completed';
      if (p.status.phase === 'Failed') return p.status.reason || 'Error';
      const t = p.status.cs.find(c => c.state === 'terminated'); if (t && p.status.phase === 'Running') return t.exit === 0 ? 'Completed' : 'Error';
      if (p.status.phase === 'Pending') return p.spec.nodeName && this.nodeReady(p.spec.nodeName) ? 'ContainerCreating' : 'Pending';
      return p.status.phase;
    }
    nodeReady(name) { const n = this.get('Node', name); return !!n && n.status.ready; }
    nodePods(name) { return this.list('Pod').filter(p => p.spec.nodeName === name); }
    endpoints(svc) {
      if (!svc.spec.selector) return [];
      const out = [];
      this.list('Pod', svc.metadata.namespace).filter(p => matchLabels(svc.spec.selector, p.metadata.labels) && this.podReady(p)).forEach(p => svc.spec.ports.forEach(sp => {
        let tp = sp.targetPort;
        if (typeof tp === 'string' && !/^\d+$/.test(tp)) { const named = p.spec.containers.flatMap(c => c.ports || []).find(x => x.name === tp); tp = named ? named.containerPort : null; }
        if (tp != null) out.push({ pod: p, ip: p.status.podIP, port: +tp, svcPort: sp.port });
      }));
      return out;
    }

    /* ── control loops ── */
    tick() {
      try {
        const now = this.now();
        this.nodeLoop(now);
        if (this.compUp('kube-controller-manager')) { this.list('Deployment').forEach(d => this.syncDeployment(d)); this.list('ReplicaSet').forEach(r => this.syncReplicaSet(r)); this.list('DaemonSet').forEach(d => this.syncDaemonSet(d)); }
        if (this.compUp('kube-scheduler')) this.schedule();
        this.list('Node').forEach(n => { if (n.sim.kubelet === 'active') this.kubelet(n, now); });
        for (const def of Object.values(this.kinds)) if (def.onTick) def.onTick(this);
        if (this.cfg.onTick) this.cfg.onTick(this);
      } catch (e) { console.error('K8sSim tick', e); }
    }
    nodeLoop(now) {
      this.list('Node').forEach(n => {
        let err = n.sim.kubelet === 'active' && this.cfg.kubeletCheck ? this.cfg.kubeletCheck(n, this) : null;
        if (err) { n.sim.kubelet = 'failed'; n.sim.kubeletErr = err; }
        const up = n.sim.kubelet === 'active';
        if (!up && n.status.ready) { if (!n.status.downSince) n.status.downSince = now; if (now - n.status.downSince > 3000) { n.status.ready = false; n.status.notReadySince = now; } }
        if (up) { n.status.downSince = 0; if (!n.status.ready) { n.status.ready = true; this.nodePods(n.metadata.name).filter(p => p.metadata.deletionTimestamp).forEach(p => this.drop(p)); } }
        // the node controller evicts Pods from a node that stays NotReady (5 minutes in a real cluster, about 8 seconds here)
        if (!n.status.ready && now - n.status.notReadySince > 8000 && this.compUp('kube-controller-manager')) this.nodePods(n.metadata.name).forEach(p => { const own = (p.metadata.ownerReferences || [])[0]; if (!p.metadata.deletionTimestamp && own && own.kind !== 'Node' && own.kind !== 'DaemonSet') { p.metadata.deletionTimestamp = now; this.event(p, 'Warning', 'NodeNotReady', 'Node is not ready', 'node-controller'); } });
      });
    }
    intOrPct(v, total, up) { if (v == null) return null; const s = String(v); if (s.endsWith('%')) { const x = total * parseFloat(s) / 100; return up ? Math.ceil(x) : Math.floor(x); } return parseInt(s, 10); }
    scaleRs(d, rs, n) { if (rs.spec.replicas === n) return; this.event(d, 'Normal', 'ScalingReplicaSet', `Scaled ${n > rs.spec.replicas ? 'up' : 'down'} replica set ${rs.metadata.name} from ${rs.spec.replicas} to ${n}`, 'deployment-controller'); rs.spec.replicas = n; }
    syncDeployment(d) {
      const hash = hashStr(JSON.stringify(d.spec.template)), rss = this.owned('ReplicaSet', d), rev = r => +(r.metadata.annotations['deployment.kubernetes.io/revision'] || 0);
      const maxRev = Math.max(0, ...rss.map(rev));
      let cur = rss.find(r => r.metadata.labels['pod-template-hash'] === hash);
      if (!cur) {
        const t = clone(d.spec.template); t.metadata.labels['pod-template-hash'] = hash;
        cur = { kind: 'ReplicaSet', apiVersion: 'apps/v1', metadata: { ...this.meta(d.metadata.name + '-' + hash, d.metadata.namespace, { ...t.metadata.labels }), ownerReferences: [{ kind: 'Deployment', name: d.metadata.name, uid: d.metadata.uid, controller: true }] }, spec: { replicas: 0, selector: { matchLabels: { ...d.spec.selector.matchLabels, 'pod-template-hash': hash } }, template: t } };
        cur.metadata.creationTimestamp = Math.max(d.metadata.creationTimestamp, cur.metadata.creationTimestamp - (rss.length ? 0 : this.now() - d.metadata.creationTimestamp));
        cur.metadata.annotations['deployment.kubernetes.io/revision'] = String(maxRev + 1);
        if (d.metadata.annotations['kubernetes.io/change-cause']) cur.metadata.annotations['kubernetes.io/change-cause'] = d.metadata.annotations['kubernetes.io/change-cause'];
        this.put(cur); rss.push(cur);
        d.metadata.annotations['deployment.kubernetes.io/revision'] = String(maxRev + 1);
      } else if (rev(cur) < maxRev) { cur.metadata.annotations['deployment.kubernetes.io/revision'] = String(maxRev + 1); d.metadata.annotations['deployment.kubernetes.io/revision'] = String(maxRev + 1); }
      { const cc = d.metadata.annotations['kubernetes.io/change-cause']; if (cc) cur.metadata.annotations['kubernetes.io/change-cause'] = cc; }
      const D = d.spec.replicas, olds = rss.filter(r => r !== cur && r.spec.replicas > 0).sort((a, b) => rev(a) - rev(b));
      if (d.spec.paused && olds.length) return;
      if (!olds.length) { if (rss.some(r => r !== cur && this.owned('Pod', r).length) && (d.spec.strategy || {}).type === 'Recreate') return; this.scaleRs(d, cur, D); return; }
      if ((d.spec.strategy || {}).type === 'Recreate') { olds.forEach(r => this.scaleRs(d, r, 0)); return; }
      const ru = (d.spec.strategy || {}).rollingUpdate || {};
      let surge = this.intOrPct(ru.maxSurge != null ? ru.maxSurge : '25%', D, true), unavail = this.intOrPct(ru.maxUnavailable != null ? ru.maxUnavailable : '25%', D, false);
      if (!surge && !unavail) unavail = 1;
      const ready = r => this.owned('Pod', r).filter(p => this.podReady(p)).length;
      const total = () => cur.spec.replicas + olds.reduce((s, r) => s + r.spec.replicas, 0);
      if (cur.spec.replicas < D) { const up = Math.min(D - cur.spec.replicas, D + surge - total()); if (up > 0) this.scaleRs(d, cur, cur.spec.replicas + up); }
      else if (cur.spec.replicas > D) this.scaleRs(d, cur, D);
      const minAvail = D - unavail, newUnavail = cur.spec.replicas - ready(cur);
      let cleanup = total() - minAvail - newUnavail;            // old Pods that are not ready can go first
      for (const r of olds) { if (cleanup <= 0) break; const bad = r.spec.replicas - ready(r), n = Math.min(bad, cleanup); if (n > 0) { this.scaleRs(d, r, r.spec.replicas - n); cleanup -= n; } }
      let room = ready(cur) + olds.reduce((s, r) => s + ready(r), 0) - minAvail;
      for (const r of olds) { if (room <= 0) break; const n = Math.min(r.spec.replicas, room); if (n > 0) { this.scaleRs(d, r, r.spec.replicas - n); room -= n; } }
    }
    newPod(owner, tpl, name, nodeName) {
      const p = { kind: 'Pod', apiVersion: 'v1', metadata: { ...this.meta(name, owner.metadata.namespace, { ...tpl.metadata.labels }), ownerReferences: [{ kind: owner.kind, name: owner.metadata.name, uid: owner.metadata.uid, controller: true }] }, spec: { ...clone(tpl.spec), restartPolicy: 'Always' } };
      if (tpl.metadata.annotations) p.metadata.annotations = { ...tpl.metadata.annotations };
      if (nodeName) p.spec.nodeName = nodeName;
      this.initPod(p); this.put(p);
      this.event(owner, 'Normal', 'SuccessfulCreate', 'Created pod: ' + name, owner.kind.toLowerCase() + '-controller');
      return p;
    }
    syncReplicaSet(rs) {
      const sel = rs.spec.selector.matchLabels;
      // adopt matching Pods that have no owner, as a real ReplicaSet does
      this.list('Pod', rs.metadata.namespace).forEach(p => { if (!(p.metadata.ownerReferences || []).length && matchLabels(sel, p.metadata.labels) && this.podLive(p)) p.metadata.ownerReferences = [{ kind: 'ReplicaSet', name: rs.metadata.name, uid: rs.metadata.uid, controller: true }]; });
      const pods = this.owned('Pod', rs).filter(p => this.podLive(p));
      let diff = rs.spec.replicas - pods.length;
      for (; diff > 0; diff--) this.newPod(rs, rs.spec.template, rs.metadata.name + '-' + rnd(5));
      if (diff < 0) pods.sort((a, b) => (this.podReady(a) - this.podReady(b)) || (!!a.spec.nodeName - !!b.spec.nodeName) || (b.metadata.creationTimestamp - a.metadata.creationTimestamp)).slice(0, -diff).forEach(p => { this.remove(p); this.event(rs, 'Normal', 'SuccessfulDelete', 'Deleted pod: ' + p.metadata.name, 'replicaset-controller'); });
    }
    tolerates(pod, taint) { return (pod.spec.tolerations || []).some(t => (!t.effect || t.effect === taint.effect) && ((t.operator === 'Exists' && (!t.key || t.key === taint.key)) || ((t.operator || 'Equal') === 'Equal' && t.key === taint.key && String(t.value == null ? '' : t.value) === String(taint.value == null ? '' : taint.value)))); }
    nodeSelects(pod, node) {
      const l = node.metadata.labels;
      if (pod.spec.nodeSelector && !Object.entries(pod.spec.nodeSelector).every(([k, v]) => l[k] === String(v))) return false;
      const req = pod.spec.affinity && pod.spec.affinity.nodeAffinity && pod.spec.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution;
      if (req && req.nodeSelectorTerms) {
        const expr = e => { const v = l[e.key], vals = (e.values || []).map(String); switch (e.operator) { case 'In': return vals.includes(v); case 'NotIn': return !vals.includes(v); case 'Exists': return e.key in l; case 'DoesNotExist': return !(e.key in l); case 'Gt': return +v > +vals[0]; case 'Lt': return +v < +vals[0]; default: return false; } };
        if (!req.nodeSelectorTerms.some(t => (t.matchExpressions || []).every(expr) && (t.matchFields || []).every(f => f.key === 'metadata.name' && (f.values || []).includes(node.metadata.name)))) return false;
      }
      return true;
    }
    podReq(p) { return p.spec.containers.reduce((s, c) => ({ cpu: s.cpu + cpuOf(c.resources && c.resources.requests && c.resources.requests.cpu), mem: s.mem + memOf(c.resources && c.resources.requests && c.resources.requests.memory) }), { cpu: 0, mem: 0 }); }
    nodeFree(n) { const used = this.nodePods(n.metadata.name).filter(p => this.podLive(p)).reduce((s, p) => { const r = this.podReq(p); return { cpu: s.cpu + r.cpu, mem: s.mem + r.mem }; }, { cpu: 0, mem: 0 }); return { cpu: n.sim.cpu - used.cpu, mem: n.sim.mem - used.mem }; }
    syncDaemonSet(ds) {
      const hash = hashStr(JSON.stringify(ds.spec.template), 9), pods = this.owned('Pod', ds).filter(p => this.podLive(p));
      const probe = { spec: ds.spec.template.spec };
      this.list('Node').forEach(n => {
        const want = n.spec.taints.filter(t => t.effect !== 'PreferNoSchedule').every(t => this.tolerates(probe, t)) && this.nodeSelects(probe, n);
        const mine = pods.filter(p => p.spec.nodeName === n.metadata.name);
        if (want && !mine.length) { const p = this.newPod(ds, ds.spec.template, ds.metadata.name + '-' + rnd(5), n.metadata.name); p.metadata.labels['controller-revision-hash'] = hash; }
        if (!want) mine.forEach(p => this.remove(p));
      });
      const stale = pods.find(p => p.metadata.labels['controller-revision-hash'] !== hash);      // rolling update, one Pod at a time
      if (stale && pods.every(p => p === stale || this.podReady(p) || p.metadata.labels['controller-revision-hash'] !== hash)) this.remove(stale);
    }
    schedule() {
      const nodes = this.list('Node');
      this.list('Pod').filter(p => !p.spec.nodeName && this.podLive(p)).forEach(p => {
        if (p.spec.schedulerName && p.spec.schedulerName !== 'default-scheduler' && !(this.cfg.schedulers || []).includes(p.spec.schedulerName)) return;
        const why = {}, ok = [], req = this.podReq(p);
        const note = k => { why[k] = (why[k] || 0) + 1; };
        nodes.forEach(n => {
          if (!n.status.ready) return note('node(s) had untolerated taint {node.kubernetes.io/unreachable: }');
          if (n.spec.unschedulable) return note('node(s) were unschedulable');
          const bad = n.spec.taints.find(t => t.effect !== 'PreferNoSchedule' && !this.tolerates(p, t));
          if (bad) return note(`node(s) had untolerated taint {${bad.key}: ${bad.value == null ? '' : bad.value}}`);
          if (!this.nodeSelects(p, n)) return note("node(s) didn't match Pod's node affinity/selector");
          const free = this.nodeFree(n);
          if (req.cpu > free.cpu) return note('Insufficient cpu');
          if (req.mem > free.mem) return note('Insufficient memory');
          ok.push(n);
        });
        if (!ok.length) { this.event(p, 'Warning', 'FailedScheduling', `0/${nodes.length} nodes are available: ${Object.entries(why).map(([k, v]) => v + ' ' + k).join(', ')}. preemption: 0/${nodes.length} nodes are available: ${nodes.length} Preemption is not helpful for scheduling.`, 'default-scheduler'); return; }
        const score = n => this.nodePods(n.metadata.name).filter(x => this.podLive(x) && x.metadata.namespace !== 'kube-system').length + (n.spec.taints.some(t => t.effect === 'PreferNoSchedule' && !this.tolerates(p, t)) ? 100 : 0);
        ok.sort((a, b) => score(a) - score(b) || a.sim.idx - b.sim.idx);
        p.spec.nodeName = ok[0].metadata.name; p.status.scheduledAt = this.now();
        this.event(p, 'Normal', 'Scheduled', `Successfully assigned ${p.metadata.namespace}/${p.metadata.name} to ${ok[0].metadata.name}`, 'default-scheduler');
      });
    }
    /* what a container does once started: { exitAfter, exitCode, log, ready } */
    behaviour(p, c) {
      const custom = this.cfg.behaviour && this.cfg.behaviour(p, c, this);
      if (custom) return custom;
      const info = imageInfo(c.image), cmd = [...(c.command || []), ...(c.args || [])].map(String), line = cmd.join(' ');
      if (!cmd.length) return info.exits ? { exitAfter: 600, exitCode: 0 } : {};
      const sl = line.match(/\bsleep\s+(\d+|infinity)\b/);
      if (/\bexit\s+([1-9]\d*)\b/.test(line) && !sl) return { exitAfter: 500, exitCode: +line.match(/\bexit\s+(\d+)/)[1] };
      if (/(^|\s|;)false(\s|;|$)/.test(line)) return { exitAfter: 500, exitCode: 1 };
      if (/while\s+true|tail\s+-f|\bwatch\b/.test(line)) return {};
      if (sl) return sl[1] === 'infinity' || +sl[1] > 600 ? {} : { exitAfter: +sl[1] * 1000, exitCode: /\bexit\s+([1-9])/.test(line) ? +line.match(/\bexit\s+(\d+)/)[1] : 0 };
      if (info.exits || /^(echo|date|ls|cat|env|printenv|true|sh -c echo|wget|curl|nslookup)\b/.test(line)) return { exitAfter: 600, exitCode: 0 };
      return {};
    }
    missingConfig(p) {
      for (const c of p.spec.containers) {
        for (const e of c.env || []) { const v = e.valueFrom || {}; if (v.configMapKeyRef && !v.configMapKeyRef.optional) { const cm = this.get('ConfigMap', v.configMapKeyRef.name, p.metadata.namespace); if (!cm) return `configmap "${v.configMapKeyRef.name}" not found`; if (!(v.configMapKeyRef.key in (cm.data || {}))) return `couldn't find key ${v.configMapKeyRef.key} in ConfigMap ${p.metadata.namespace}/${cm.metadata.name}`; } if (v.secretKeyRef && !v.secretKeyRef.optional) { const s = this.get('Secret', v.secretKeyRef.name, p.metadata.namespace); if (!s) return `secret "${v.secretKeyRef.name}" not found`; if (!(v.secretKeyRef.key in (s.data || {}))) return `couldn't find key ${v.secretKeyRef.key} in Secret ${p.metadata.namespace}/${s.metadata.name}`; } }
        for (const f of c.envFrom || []) { if (f.configMapRef && !f.configMapRef.optional && !this.get('ConfigMap', f.configMapRef.name, p.metadata.namespace)) return `configmap "${f.configMapRef.name}" not found`; if (f.secretRef && !f.secretRef.optional && !this.get('Secret', f.secretRef.name, p.metadata.namespace)) return `secret "${f.secretRef.name}" not found`; }
      }
      return null;
    }
    staticDir(n) { try { const t = this.files.get(n.metadata.name + ':/var/lib/kubelet/config.yaml'); const c = t && K.parseYaml(t)[0]; return c && c.staticPodPath ? String(c.staticPodPath).replace(/\/$/, '') : null; } catch { return null; } }
    kubelet(n, now) {
      const node = n.metadata.name;
      /* static Pods: one mirror Pod per manifest file in staticPodPath */
      const dir = this.staticDir(n), want = new Map();
      if (dir) for (const [k, text] of this.files) {
        if (!k.startsWith(node + ':' + dir + '/') || k.slice((node + ':' + dir + '/').length).includes('/')) continue;
        let m = null; try { m = K.parseYaml(text)[0]; } catch (e) { m = null; }
        if (!m || m.kind !== 'Pod' || !m.metadata || !m.metadata.name || !m.spec || !Array.isArray(m.spec.containers)) continue;
        want.set(m.metadata.name + '-' + node, { m, sig: hashStr(text, 8), file: k });
      }
      this.list('Pod').filter(p => p.spec.nodeName === node && (p.metadata.ownerReferences || []).some(r => r.kind === 'Node')).forEach(p => { const w = want.get(p.metadata.name); if (!w || w.sig !== p.metadata.annotations['kubernetes.io/config.hash'] || p.metadata.deletionTimestamp) this.drop(p); });
      for (const [name, w] of want) {
        const ns = w.m.metadata.namespace || 'default';
        if (this.get('Pod', name, ns) || !this.get('Namespace', ns)) continue;
        try {
          const o = this.normalize({ ...w.m, metadata: { ...w.m.metadata, name, namespace: ns } }, w.file);
          o.metadata.uid = 'u' + (++this.uidN); o.metadata.creationTimestamp = now; o.spec.nodeName = node;
          o.metadata.annotations['kubernetes.io/config.source'] = 'file'; o.metadata.annotations['kubernetes.io/config.hash'] = w.sig;
          o.metadata.ownerReferences = [{ kind: 'Node', name: node, uid: n.metadata.uid, controller: true }];
          this.initPod(o); this.put(o);
        } catch (e) { /* an invalid manifest gives no Pod, as on a real node */ }
      }
      /* containers */
      this.nodePods(node).forEach(p => {
        const st = p.status;
        if (p.metadata.deletionTimestamp) { if (now - p.metadata.deletionTimestamp > 1200) this.drop(p); return; }
        if (st.phase === 'Succeeded' || st.phase === 'Failed') return;
        if (!st.scheduledAt) st.scheduledAt = now;
        if (!st.podIP) { this.ipN[node] = (this.ipN[node] || 1) + 1; st.podIP = p.spec.hostNetwork ? n.sim.ip : `10.244.${n.sim.idx}.${this.ipN[node]}`; }
        if (now - st.scheduledAt < 1000) { st.cs.forEach(c => { c.state = 'waiting'; c.reason = 'ContainerCreating'; }); return; }
        const miss = this.missingConfig(p);
        p.spec.containers.forEach((c, i) => {
          const cs = st.cs[i] || (st.cs[i] = { state: 'waiting', reason: '', restarts: 0, ready: false, since: 0, exit: null });
          const info = imageInfo(c.image);
          if (cs.state !== 'running' && miss) { cs.state = 'waiting'; cs.reason = 'CreateContainerConfigError'; cs.ready = false; this.event(p, 'Warning', 'Failed', 'Error: ' + miss); return; }
          if (!info.ok) {
            if (cs.state === 'running') return;                       /* a running container keeps its old image until restarted */
            if (cs.reason !== 'ErrImagePull' && cs.reason !== 'ImagePullBackOff') { cs.since = now; cs.reason = 'ErrImagePull'; this.event(p, 'Normal', 'Pulling', `Pulling image "${c.image}"`); this.event(p, 'Warning', 'Failed', `Failed to pull image "${c.image}": rpc error: code = NotFound desc = failed to pull and unpack image "docker.io/library/${c.image}": failed to resolve reference: not found`); this.event(p, 'Warning', 'Failed', 'Error: ErrImagePull'); }
            else if (now - cs.since > 2500) { cs.reason = 'ImagePullBackOff'; this.event(p, 'Normal', 'BackOff', `Back-off pulling image "${c.image}"`); this.event(p, 'Warning', 'Failed', 'Error: ImagePullBackOff'); }
            cs.state = 'waiting'; cs.ready = false; return;
          }
          if (cs.state === 'waiting') {
            if (cs.reason === 'CrashLoopBackOff' && now < cs.until) return;
            if (cs.image && cs.image !== c.image) cs.restarts++;
            cs.state = 'running'; cs.reason = ''; cs.since = now; cs.image = c.image; cs.ready = false;
            if (!cs.restarts) { this.event(p, 'Normal', 'Pulled', `Container image "${c.image}" already present on machine`); this.event(p, 'Normal', 'Created', 'Created container ' + c.name); }
            this.event(p, 'Normal', 'Started', 'Started container ' + c.name);
          }
          if (cs.state === 'running') {
            if (cs.image !== c.image) { cs.state = 'waiting'; cs.reason = ''; cs.ready = false; this.event(p, 'Normal', 'Killing', `Container ${c.name} definition changed, will be restarted`); return; }
            const b = this.behaviour(p, c);
            cs.ready = b.ready !== false && now - cs.since > (typeof b.ready === 'number' ? b.ready : 700);
            if (b.exitAfter != null && now - cs.since >= b.exitAfter) {
              cs.exit = b.exitCode || 0; cs.ready = false; cs.lastReason = b.reason || (cs.exit === 0 ? 'Completed' : cs.exit === 137 ? 'OOMKilled' : 'Error');
              const again = p.spec.restartPolicy === 'Always' || (p.spec.restartPolicy === 'OnFailure' && cs.exit !== 0);
              if (again) { cs.restarts++; cs.state = 'waiting'; cs.reason = 'CrashLoopBackOff'; cs.until = now + Math.min(2000 * 2 ** Math.min(cs.restarts - 1, 4), 20000); this.event(p, 'Warning', 'BackOff', `Back-off restarting failed container ${c.name} in pod ${p.metadata.name}_${p.metadata.namespace}`); }
              else { cs.state = 'terminated'; cs.reason = cs.lastReason; }
            }
          }
        });
        if (st.cs.every(c => c.state === 'terminated')) { st.phase = st.cs.every(c => c.exit === 0) ? 'Succeeded' : 'Failed'; if (st.phase === 'Failed') st.reason = 'Error'; }
        else if (st.cs.some(c => c.state === 'running' || c.restarts > 0 || c.state === 'terminated')) { st.phase = 'Running'; if (!st.startedAt) st.startedAt = now; }
      });
      /* NoExecute taints evict Pods that do not tolerate them */
      n.spec.taints.filter(t => t.effect === 'NoExecute').forEach(t => this.nodePods(node).forEach(p => { if (!p.metadata.deletionTimestamp && !(p.metadata.ownerReferences || []).some(r => r.kind === 'Node') && !this.tolerates(p, t)) { this.event(p, 'Normal', 'TaintManagerEviction', 'Marking for deletion Pod ' + p.metadata.namespace + '/' + p.metadata.name, 'taint-eviction-controller'); this.remove(p); } }));
    }

    /* ── manifests for output ── */
    manifest(o, full) {
      const md = { name: o.metadata.name }; if (o.metadata.namespace) md.namespace = o.metadata.namespace;
      if (Object.keys(o.metadata.labels || {}).length) md.labels = { ...o.metadata.labels };
      const an = Object.fromEntries(Object.entries(o.metadata.annotations || {}).filter(([k]) => full || !k.startsWith('kubernetes.io/config.')));
      if (Object.keys(an).length) md.annotations = an;
      if (full) { md.uid = o.metadata.uid; md.creationTimestamp = new Date(o.metadata.creationTimestamp).toISOString().replace(/\.\d+Z$/, 'Z'); if (o.metadata.ownerReferences) md.ownerReferences = o.metadata.ownerReferences.map(r => ({ apiVersion: this.kinds[r.kind].apiVersion, kind: r.kind, name: r.name, uid: r.uid, controller: true })); }
      const out = { apiVersion: o.apiVersion, kind: o.kind, metadata: md };
      Object.keys(o).forEach(k => { if (!['kind', 'apiVersion', 'metadata', 'status', 'sim'].includes(k)) out[k] = clone(o[k]); });
      if (o.kind === 'Node') { out.spec = {}; if (o.spec.unschedulable) out.spec.unschedulable = true; if (o.spec.taints.length) out.spec.taints = clone(o.spec.taints); }
      if (full) out.status = this.statusOf(o);
      return out;
    }
    statusOf(o) {
      if (o.kind === 'Pod') return { phase: o.status.phase, ...(o.status.podIP ? { podIP: o.status.podIP, hostIP: (this.get('Node', o.spec.nodeName) || { sim: {} }).sim.ip } : {}), containerStatuses: o.spec.containers.map((c, i) => { const s = o.status.cs[i]; return { name: c.name, image: c.image, ready: s.ready, restartCount: s.restarts, state: s.state === 'running' ? { running: { startedAt: new Date(s.since).toISOString().replace(/\.\d+Z$/, 'Z') } } : s.state === 'terminated' ? { terminated: { exitCode: s.exit, reason: s.reason } } : { waiting: { reason: s.reason || 'ContainerCreating' } } }; }), conditions: [{ type: 'PodScheduled', status: o.spec.nodeName ? 'True' : 'False' }, { type: 'Ready', status: this.podReady(o) ? 'True' : 'False' }] };
      if (o.kind === 'Deployment') { const s = this.depStatus(o); return { replicas: s.total, updatedReplicas: s.updated, readyReplicas: s.ready, availableReplicas: s.ready, observedGeneration: 1 }; }
      if (o.kind === 'ReplicaSet') { const p = this.owned('Pod', o).filter(x => this.podLive(x)); return { replicas: p.length, readyReplicas: p.filter(x => this.podReady(x)).length }; }
      if (o.kind === 'Node') return { conditions: [{ type: 'MemoryPressure', status: 'False' }, { type: 'DiskPressure', status: 'False' }, { type: 'PIDPressure', status: 'False' }, { type: 'Ready', status: o.status.ready ? 'True' : 'Unknown', reason: o.status.ready ? 'KubeletReady' : 'NodeStatusUnknown' }], addresses: [{ type: 'InternalIP', address: o.sim.ip }, { type: 'Hostname', address: o.metadata.name }], capacity: { cpu: String(o.sim.cpu / 1000), memory: Math.round(o.sim.mem * 1024) + 'Ki', pods: '110' }, allocatable: { cpu: String(o.sim.cpu / 1000), memory: Math.round(o.sim.mem * 1024 - 102400) + 'Ki', pods: '110' }, nodeInfo: { kubeletVersion: o.sim.version, containerRuntimeVersion: 'containerd://2.1.4', osImage: 'Ubuntu 24.04.3 LTS', architecture: 'amd64', operatingSystem: 'linux' } };
      if (o.kind === 'Service' && o.spec.type === 'LoadBalancer') return { loadBalancer: {} };
      return o.status ? clone(o.status) : {};
    }
    depStatus(d) { const rss = this.owned('ReplicaSet', d), rev = r => +(r.metadata.annotations['deployment.kubernetes.io/revision'] || 0), cur = rss.slice().sort((a, b) => rev(b) - rev(a))[0]; const pods = rss.flatMap(r => this.owned('Pod', r).filter(p => this.podLive(p))); return { total: pods.length, ready: pods.filter(p => this.podReady(p)).length, updated: cur ? this.owned('Pod', cur).filter(p => this.podLive(p)).length : 0, cur, rss }; }
  }

  /* ───────────────────────── kubectl ───────────────────────── */
  const VALUE_FLAGS = new Set(['n', 'namespace', 'o', 'output', 'l', 'selector', 'f', 'filename', 'image', 'replicas', 'port', 'target-port', 'type', 'name', 'labels', 'env', 'from-literal', 'restart', 'tcp', 'to-revision', 'revision', 'c', 'container', 'tail', 'grace-period', 'node-port', 'sort-by', 'as', 'field-selector', 'requests', 'limits', 'cpu', 'cpu-percent', 'min', 'max', 'protocol', 'serviceaccount', 'as-group', 'schedule', 'timeout', 'k', 'kustomize', 'subresource', 'patch', 'p', 'verb', 'resource', 'role', 'clusterrole', 'user', 'group', 'from-file', 'docker-server', 'docker-username', 'docker-password', 'docker-email', 'cluster-ip', 'class', 'rule', 'duration', 'since', 'context', 'kubeconfig', 'overrides', 'annotation', 'cert', 'key', 'record', 'current-replicas', 'for', 'all-namespaces-x']);
  const BOOL_FLAGS = new Set(['A', 'all-namespaces', 'all', 'force', 'overwrite', 'show-labels', 'no-headers', 'ignore-daemonsets', 'delete-emptydir-data', 'delete-local-data', 'previous', 'p!', 'rm', 'i', 't', 'it', 'ti', 'command', 'current', 'minify', 'now', 'w', 'watch', 'f!', 'follow', 'list', 'recursive', 'R', 'wide', 'help', 'h', 'short', 'client', 'expose', 'disable-eviction', 'cascade', 'wait', 'stdin', 'tty', 'quiet', 'q', 'raw', 'flatten', 'record!']);
  const tokenize = line => { const out = []; let cur = '', q = '', had = false; for (let i = 0; i < line.length; i++) { const ch = line[i]; if (q) { if (ch === q) q = ''; else if (ch === '\\' && q === '"' && i + 1 < line.length && '"\\$'.includes(line[i + 1])) cur += line[++i]; else cur += ch; continue; } if (ch === '"' || ch === "'") { q = ch; had = true; continue; } if (ch === '\\' && i + 1 < line.length) { cur += line[++i]; continue; } if (/\s/.test(ch)) { if (cur !== '' || had) out.push(cur); cur = ''; had = false; continue; } if (ch === '|' || ch === '>' || ch === ';') { if (cur !== '' || had) out.push(cur); cur = ''; had = false; if (ch === '>' && line[i + 1] === '>') { out.push({ op: '>>' }); i++; } else if (ch === '|' && line[i + 1] === '|') { out.push({ op: ';' }); i++; } else out.push({ op: ch }); continue; } if (ch === '&' && line[i + 1] === '&') { if (cur !== '' || had) out.push(cur); cur = ''; had = false; out.push({ op: ';' }); i++; continue; } cur += ch; } if (cur !== '' || had) out.push(cur); return out; };
  const parseArgs = argv => {
    const pos = [], flags = {}, rest = []; let dd = false;
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i];
      if (dd) { rest.push(a); continue; }
      if (a === '--') { dd = true; continue; }
      if (a.startsWith('--')) { const eq = a.indexOf('='); const k = eq > 0 ? a.slice(2, eq) : a.slice(2); let v = eq > 0 ? a.slice(eq + 1) : (VALUE_FLAGS.has(k) && !BOOL_FLAGS.has(k) && i + 1 < argv.length ? argv[++i] : true); if (k === 'env' || k === 'from-literal' || k === 'tcp' || k === 'from-file' || k === 'rule') (flags[k] = flags[k] || []).push(v); else flags[k] = v; continue; }
      if (a.startsWith('-') && a.length > 1 && !/^-\d/.test(a)) {
        const k = a.slice(1);
        if (k.includes('=')) { const [kk, vv] = [k.slice(0, k.indexOf('=')), k.slice(k.indexOf('=') + 1)]; flags[kk] = vv; continue; }
        if (VALUE_FLAGS.has(k) && k !== 'p' && k !== 'f' || (k === 'f' && argv[0] !== 'logs') ) { if (i + 1 < argv.length) flags[k] = argv[++i]; else flags[k] = true; continue; }
        if (k.length > 1 && [...k].every(c => 'itAwfqR'.includes(c))) { [...k].forEach(c => { flags[c] = true; }); continue; }
        if (k.length > 1 && VALUE_FLAGS.has(k[0])) { flags[k[0]] = k.slice(1); continue; }
        flags[k] = true; continue;
      }
      pos.push(a);
    }
    const alias = { namespace: 'n', output: 'o', selector: 'l', filename: 'f', 'all-namespaces': 'A', container: 'c' };
    Object.entries(alias).forEach(([long, short]) => { if (flags[long] != null && flags[short] == null) flags[short] = flags[long]; });
    return { pos, flags, rest };
  };

  const podColumns = (c, p) => [p.metadata.name, p.status.cs.filter(s => s.ready).length + '/' + p.status.cs.length, c.podStatus(p), (() => { const r = p.status.cs.reduce((s, x) => s + x.restarts, 0); return String(r); })(), fmtAge(c.now() - p.metadata.creationTimestamp)];
  const TABLES = {
    Pod: { head: ['NAME', 'READY', 'STATUS', 'RESTARTS', 'AGE'], row: podColumns, wideHead: ['IP', 'NODE', 'NOMINATED NODE', 'READINESS GATES'], wide: (c, p) => [p.status.podIP || '<none>', p.spec.nodeName || '<none>', '<none>', '<none>'] },
    Deployment: { head: ['NAME', 'READY', 'UP-TO-DATE', 'AVAILABLE', 'AGE'], row: (c, d) => { const s = c.depStatus(d); return [d.metadata.name, s.ready + '/' + d.spec.replicas, String(s.updated), String(s.ready), fmtAge(c.now() - d.metadata.creationTimestamp)]; }, wideHead: ['CONTAINERS', 'IMAGES', 'SELECTOR'], wide: (c, d) => [d.spec.template.spec.containers.map(x => x.name).join(','), d.spec.template.spec.containers.map(x => x.image).join(','), labelStr(d.spec.selector.matchLabels)] },
    ReplicaSet: { head: ['NAME', 'DESIRED', 'CURRENT', 'READY', 'AGE'], row: (c, r) => { const p = c.owned('Pod', r).filter(x => c.podLive(x)); return [r.metadata.name, String(r.spec.replicas), String(p.length), String(p.filter(x => c.podReady(x)).length), fmtAge(c.now() - r.metadata.creationTimestamp)]; }, wideHead: ['CONTAINERS', 'IMAGES', 'SELECTOR'], wide: (c, d) => [d.spec.template.spec.containers.map(x => x.name).join(','), d.spec.template.spec.containers.map(x => x.image).join(','), labelStr(d.spec.selector.matchLabels)] },
    DaemonSet: { head: ['NAME', 'DESIRED', 'CURRENT', 'READY', 'UP-TO-DATE', 'AVAILABLE', 'NODE SELECTOR', 'AGE'], row: (c, d) => { const p = c.owned('Pod', d).filter(x => c.podLive(x)), r = p.filter(x => c.podReady(x)).length; return [d.metadata.name, String(p.length), String(p.length), String(r), String(p.length), String(r), labelStr(d.spec.template.spec.nodeSelector), fmtAge(c.now() - d.metadata.creationTimestamp)]; } },
    Service: { head: ['NAME', 'TYPE', 'CLUSTER-IP', 'EXTERNAL-IP', 'PORT(S)', 'AGE'], row: (c, s) => [s.metadata.name, s.spec.type, s.spec.clusterIP || '<none>', s.spec.type === 'LoadBalancer' ? '<pending>' : '<none>', s.spec.ports.map(p => p.port + (p.nodePort ? ':' + p.nodePort : '') + '/' + p.protocol).join(','), fmtAge(c.now() - s.metadata.creationTimestamp)], wideHead: ['SELECTOR'], wide: (c, s) => [labelStr(s.spec.selector)] },
    ConfigMap: { head: ['NAME', 'DATA', 'AGE'], row: (c, o) => [o.metadata.name, String(Object.keys(o.data || {}).length), fmtAge(c.now() - o.metadata.creationTimestamp)] },
    Secret: { head: ['NAME', 'TYPE', 'DATA', 'AGE'], row: (c, o) => [o.metadata.name, o.type, String(Object.keys(o.data || {}).length), fmtAge(c.now() - o.metadata.creationTimestamp)] },
    Namespace: { head: ['NAME', 'STATUS', 'AGE'], row: (c, o) => [o.metadata.name, 'Active', fmtAge(c.now() - o.metadata.creationTimestamp)] },
    Node: { head: ['NAME', 'STATUS', 'ROLES', 'AGE', 'VERSION'], row: (c, n) => [n.metadata.name, (n.status.ready ? 'Ready' : 'NotReady') + (n.spec.unschedulable ? ',SchedulingDisabled' : ''), n.sim.cp ? 'control-plane' : '<none>', fmtAge(c.now() - n.metadata.creationTimestamp), n.sim.version], wideHead: ['INTERNAL-IP', 'EXTERNAL-IP', 'OS-IMAGE', 'KERNEL-VERSION', 'CONTAINER-RUNTIME'], wide: (c, n) => [n.sim.ip, '<none>', 'Ubuntu 24.04.3 LTS', '6.8.0-87-generic', 'containerd://2.1.4'] },
  };

  function kubectl(c, argv, sim) {
    const { pos, flags, rest } = parseArgs(argv);
    const verb = pos.shift();
    const ext = (c.cfg.kubectl || {})[verb];
    if (!verb || flags.help && !verb) return 'kubectl controls the Kubernetes cluster manager.\n\nTry: get, describe, run, create, apply, delete, expose, scale, set image, rollout, label, taint, cordon, drain, logs, exec, top, explain, config, api-resources';
    if (verb === 'version') return `Client Version: ${VERSION}\nKustomize Version: v5.8.1` + (c.compUp('kube-apiserver') ? `\nServer Version: ${c.cfg.version || VERSION}` : '');
    if (verb === 'config') return kConfig(c, pos, flags);
    if (verb === 'completion' || verb === 'options') return '';
    if (c.host !== c.cp) fail('The connection to the server localhost:8080 was refused - did you specify the right host or port?\n(kubectl has a kubeconfig only on ' + c.cp + ' in this simulator: type exit to go back)');
    if (!c.compUp('kube-apiserver')) fail(`The connection to the server ${c.cp}:6443 was refused - did you specify the right host or port?`);
    if (ext) { const r = ext({ pos, flags, rest, cluster: c, sim, fail, argv }); if (r !== undefined) return r; }
    const ns = flags.n && flags.n !== true ? String(flags.n) : c.ctxNs;
    const allNs = !!(flags.A);
    const needKind = w => c.resolveKind(w) || fail(`error: the server doesn't have a resource type "${w}"`);
    const find = (kind, name, n = ns) => c.get(kind, name, n) || fail(`Error from server (NotFound): ${c.kinds[kind].names[0]}${c.kinds[kind].apiVersion.includes('/') ? '.' + c.kinds[kind].apiVersion.split('/')[0] : ''} "${name}" not found`);
    /* "deploy web", "deploy/web", "pods a b" -> [{kind, name}] */
    const targets = (words, defKind) => { const out = []; let kind = defKind || null; words.forEach(w => { if (w.includes('/')) { const [k, nm] = w.split('/'); out.push({ kind: needKind(k), name: nm }); } else if (!kind) kind = needKind(w); else out.push({ kind, name: w }); }); return { kind, list: out }; };
    const dry = flags['dry-run'] && flags['dry-run'] !== 'none';
    const emit = (m, mode) => { if (dry || (flags.o && !['name'].includes(flags.o) && dry)) return flags.o === 'json' ? JSON.stringify(m, null, 2) : flags.o === 'yaml' ? K.yaml(m) : c.kinds[m.kind].out + '/' + m.metadata.name + ' created (dry run)'; const msg = c.apply(m, { mode: mode || 'create', file: 'STDIN' }); if (flags.o === 'yaml') return K.yaml(c.manifest(c.get(m.kind, m.metadata.name, m.metadata.namespace || ns))); return msg; };
    const fileDocs = () => { const f = flags.f; if (!f || f === true) fail('error: must specify one of -f and -k'); if (f === '-') fail('error: reading a manifest from stdin is not simulated: save it as a file in the Files panel and use -f FILE'); const text = c.files.get(c.fkey(f)); if (text == null) fail(`error: the path "${f}" does not exist`); let docs; try { docs = K.parseYaml(text); } catch (e) { fail(`error: error parsing ${f}: error converting YAML to JSON: yaml: ${e.message}`); } if (!docs.length) fail('error: no objects passed to ' + verb); return docs.map(d => ({ d, f })); };
    const sel = flags.l && flags.l !== true ? selFn(flags.l) : null;

    switch (verb) {
      case 'get': {
        if (!pos.length) fail('You must specify the type of resource to get. Use "kubectl api-resources" for a complete list of supported resources.');
        if (flags.w || flags.watch) sim && sim.note && sim.note('(a watch is not simulated: the picture next to the terminal updates live)');
        let kinds, names = [];
        if (pos[0] === 'all') kinds = ['Pod', 'Service', 'DaemonSet', 'Deployment', 'ReplicaSet'];
        else if (pos[0] === 'events' || pos[0] === 'event' || pos[0] === 'ev') return kEvents(c, allNs ? null : ns, flags);
        else if (['endpoints', 'ep', 'endpointslices', 'endpointslice'].includes(pos[0])) return kEndpoints(c, allNs ? null : ns, pos[1], pos[0].startsWith('endpointslice'));
        else if (pos[0].includes('/')) { const t = targets(pos); kinds = [...new Set(t.list.map(x => x.kind))]; names = t.list; }
        else { kinds = pos[0].split(',').map(needKind); names = pos.slice(1).map(nm => ({ kind: kinds[0], name: nm })); }
        const blocks = [], all = [];
        kinds.forEach(kind => {
          const def = c.kinds[kind];
          let items = names.length ? names.filter(x => x.kind === kind).map(x => find(kind, x.name)) : c.list(kind, allNs ? null : ns);
          if (sel) items = items.filter(o => sel(o.metadata.labels));
          if (flags['field-selector'] && flags['field-selector'] !== true) { const m = String(flags['field-selector']).match(/^([\w.]+)(!?=+)(.*)$/); if (m) items = items.filter(o => { const v = m[1] === 'status.phase' ? o.status && o.status.phase : m[1] === 'spec.nodeName' ? o.spec && o.spec.nodeName : m[1] === 'metadata.name' ? o.metadata.name : m[1] === 'metadata.namespace' ? o.metadata.namespace : undefined; return m[2].startsWith('!') ? v !== m[3] : v === m[3]; }); }
          items.sort((a, b) => (a.metadata.namespace || '').localeCompare(b.metadata.namespace || '') || a.metadata.name.localeCompare(b.metadata.name));
          if (flags['sort-by'] && K.jsonpath) { const ex = '{' + String(flags['sort-by']).replace(/^\{|\}$/g, '') + '}'; const val = o => { const v = K.jsonpath(ex, c.manifest(o, true)); return isNaN(+v) || v === '' ? v : +v; }; items.sort((a, b) => { const x = val(a), y = val(b); return x < y ? -1 : x > y ? 1 : 0; }); }
          all.push(...items);
          const tb = TABLES[kind] || def.table;
          if (!tb || !items.length) return;
          const wide = flags.o === 'wide' && tb.wideHead;
          const rows = [[...(allNs && def.namespaced ? ['NAMESPACE'] : []), ...tb.head, ...(wide ? tb.wideHead : []), ...(flags['show-labels'] ? ['LABELS'] : [])]];
          items.forEach(o => { const r = tb.row(c, o); if (kinds.length > 1 || pos[0] === 'all') r[0] = def.out + '/' + r[0]; rows.push([...(allNs && def.namespaced ? [o.metadata.namespace] : []), ...r, ...(wide ? tb.wide(c, o) : []), ...(flags['show-labels'] ? [labelStr(o.metadata.labels)] : [])]); });
          if (flags['no-headers']) rows.shift();
          blocks.push(K.table(rows));
        });
        const o = flags.o && flags.o !== true ? String(flags.o) : '';
        const single = names.length === 1 && all.length === 1;
        const doc = () => single ? c.manifest(all[0], true) : { apiVersion: 'v1', kind: 'List', items: all.map(x => c.manifest(x, true)) };
        if (o === 'yaml') return K.yaml(doc());
        if (o === 'json') return JSON.stringify(doc(), null, 4);
        if (o === 'name') return all.map(x => c.kinds[x.kind].out + '/' + x.metadata.name).join('\n');
        if (o.startsWith('jsonpath')) { if (!K.jsonpath) fail('error: the JSONPath engine is not loaded on this page'); return K.jsonpath(o.replace(/^jsonpath(-as-json)?=?/, ''), doc()); }
        if (o.startsWith('custom-columns')) { if (!K.jsonpath) fail('error: the JSONPath engine is not loaded on this page'); const cols = o.replace(/^custom-columns=?/, '').split(',').map(s => { const i = s.indexOf(':'); return [s.slice(0, i), s.slice(i + 1)]; }); const rows = [cols.map(x => x[0])]; all.forEach(x => rows.push(cols.map(([, e]) => K.jsonpath('{' + e.replace(/^\{|\}$/g, '') + '}', c.manifest(x, true)) || '<none>'))); if (flags['no-headers']) rows.shift(); return K.table(rows); }
        if (o && o !== 'wide') fail(`error: unable to match a printer suitable for the output format "${o}", allowed formats are: custom-columns,json,jsonpath,name,wide,yaml`);
        if (!all.length) return allNs ? 'No resources found' : `No resources found${c.kinds[kinds[0]].namespaced ? ' in ' + ns + ' namespace' : ''}.`;
        return blocks.join('\n\n');
      }
      case 'describe': { const t = targets(pos); if (!t.kind && !t.list.length) fail('error: You must specify the type of resource to describe.'); const items = t.list.length ? t.list.map(x => find(x.kind, x.name)) : c.list(t.kind, ns).filter(o => !sel || sel(o.metadata.labels)); if (!items.length) return `No resources found in ${ns} namespace.`; return items.map(o => describe(c, o)).join('\n\n'); }
      case 'run': {
        const name = pos[0]; if (!name) fail('error: NAME is required for run'); if (!flags.image || flags.image === true) fail('error: required flag(s) "image" not set');
        const labels = { run: name }; if (flags.labels || flags.l) { Object.keys(labels).forEach(k => delete labels[k]); String(flags.labels || flags.l).split(',').forEach(kv => { const [k, v] = kv.split('='); labels[k] = v || ''; }); }
        const ctr = { name, image: String(flags.image) };
        if (rest.length) { if (flags.command) ctr.command = rest; else ctr.args = rest; }
        if (flags.env) ctr.env = flags.env.map(kv => ({ name: kv.split('=')[0], value: kv.slice(kv.indexOf('=') + 1) }));
        if (flags.port && flags.port !== true) ctr.ports = [{ containerPort: +flags.port }];
        if (flags.requests || flags.limits) { ctr.resources = {}; ['requests', 'limits'].forEach(k => { if (flags[k]) ctr.resources[k] = Object.fromEntries(String(flags[k]).split(',').map(x => x.split('='))); }); }
        const m = { apiVersion: 'v1', kind: 'Pod', metadata: { name, ...(flags.n ? { namespace: ns } : {}), labels }, spec: { containers: [ctr], ...(flags.restart && flags.restart !== 'Always' ? { restartPolicy: String(flags.restart) } : {}) } };
        if (dry) return emit(m);
        if (flags.rm) { if (!rest.length) fail('error: --rm needs a command after --, for example: kubectl run tmp --rm -it --image=busybox -- wget -qO- http://web'); const probe = c.normalize({ ...m, metadata: { ...m.metadata, namespace: ns } }); if (!imageInfo(ctr.image).ok) fail(`error: timed out waiting for the condition (image "${ctr.image}" could not be pulled)`); c.initPod(probe); probe.status.podIP = '10.244.1.250'; probe.spec.nodeName = 'node01'; return podExec(c, probe, rest) + `\npod "${name}" deleted`; }
        const msg = emit(m);
        if (flags.expose && flags.port) c.apply({ apiVersion: 'v1', kind: 'Service', metadata: { name, namespace: ns }, spec: { selector: labels, ports: [{ port: +flags.port, targetPort: +flags.port }] } }, { mode: 'create' });
        return (flags.expose && flags.port ? 'service/' + name + ' created\n' : '') + msg;
      }
      case 'create': {
        if (flags.f) return fileDocs().map(({ d, f }) => c.apply(d, { mode: 'create', file: f })).join('\n');
        const what = pos.shift(); if (!what) fail('error: must specify one of -f and -k');
        const cx = (c.cfg.create || {})[what]; if (cx) return cx({ pos, flags, rest, cluster: c, sim, fail, ns, dry, emit });
        const name = pos[0];
        const meta = extra => ({ name, ...(flags.n ? { namespace: ns } : {}), ...extra });
        if (what === 'namespace' || what === 'ns') { if (!name) fail('error: exactly one NAME is required, got 0'); return emit({ apiVersion: 'v1', kind: 'Namespace', metadata: { name } }); }
        if (what === 'deployment' || what === 'deploy') { if (!name) fail('error: exactly one NAME is required, got 0'); if (!flags.image || flags.image === true) fail('error: required flag(s) "image" not set'); const img = String(flags.image), cn = img.split('/').pop().split(':')[0].split('@')[0]; const ctr = { name: cn, image: img }; if (rest.length) ctr.command = rest; if (flags.port && flags.port !== true) ctr.ports = [{ containerPort: +flags.port }]; return emit({ apiVersion: 'apps/v1', kind: 'Deployment', metadata: meta({ labels: { app: name } }), spec: { replicas: flags.replicas ? +flags.replicas : 1, selector: { matchLabels: { app: name } }, template: { metadata: { labels: { app: name } }, spec: { containers: [ctr] } } } }); }
        if (what === 'configmap' || what === 'cm') { if (!name) fail('error: exactly one NAME is required, got 0'); const data = {}; (flags['from-literal'] || []).forEach(kv => { data[kv.split('=')[0]] = kv.slice(kv.indexOf('=') + 1); }); (flags['from-file'] || []).forEach(f => { const [k, p] = f.includes('=') ? f.split('=') : [f.split('/').pop(), f]; const t = c.files.get(c.fkey(p)); if (t == null) fail(`error: error reading ${p}: no such file or directory`); data[k] = t; }); return emit({ apiVersion: 'v1', kind: 'ConfigMap', metadata: meta({}), data }); }
        if (what === 'secret') { const st = pos.shift(), nm = pos[0]; if (st === 'docker-registry') { if (!nm) fail('error: exactly one NAME is required, got 0'); return emit({ apiVersion: 'v1', kind: 'Secret', metadata: { name: nm, ...(flags.n ? { namespace: ns } : {}) }, type: 'kubernetes.io/dockerconfigjson', data: { '.dockerconfigjson': b64(JSON.stringify({ auths: { [flags['docker-server'] || 'https://index.docker.io/v1/']: { username: flags['docker-username'], password: flags['docker-password'], email: flags['docker-email'] } } })) } }); } if (st !== 'generic') fail('error: unknown secret type: use "kubectl create secret generic NAME --from-literal=key=value"'); if (!nm) fail('error: exactly one NAME is required, got 0'); const data = {}; (flags['from-literal'] || []).forEach(kv => { data[kv.split('=')[0]] = b64(kv.slice(kv.indexOf('=') + 1)); }); return emit({ apiVersion: 'v1', kind: 'Secret', metadata: { name: nm, ...(flags.n ? { namespace: ns } : {}) }, type: 'Opaque', data }); }
        if (what === 'service' || what === 'svc') { const st = pos.shift(), nm = pos[0]; if (!['clusterip', 'nodeport', 'loadbalancer'].includes(st)) fail('error: use "kubectl create service clusterip|nodeport|loadbalancer NAME --tcp=port:targetPort"'); if (!nm) fail('error: exactly one NAME is required, got 0'); if (!flags.tcp) fail('error: at least one tcp port specifier must be provided'); return emit({ apiVersion: 'v1', kind: 'Service', metadata: { name: nm, ...(flags.n ? { namespace: ns } : {}), labels: { app: nm } }, spec: { type: { clusterip: 'ClusterIP', nodeport: 'NodePort', loadbalancer: 'LoadBalancer' }[st], selector: { app: nm }, ports: flags.tcp.map(t => { const [p, tp] = String(t).split(':'); return { name: p + '-' + (tp || p), port: +p, targetPort: +(tp || p), protocol: 'TCP', ...(flags['node-port'] ? { nodePort: +flags['node-port'] } : {}) }; }) } }); }
        if (what === 'daemonset' || what === 'ds') fail('error: unknown command "daemonset"\nThere is no "kubectl create daemonset". Generate a Deployment with --dry-run=client -o yaml, change kind to DaemonSet and remove replicas and strategy.');
        fail(`error: "kubectl create ${what}" is not part of this simulator. Supported: namespace, deployment, configmap, secret generic, service, and -f FILE.`);
      }
      case 'apply': case 'replace': {
        if (flags.k) fail('error: -k is not simulated here. See the Kustomize chapter for a build simulator.');
        const docs = fileDocs();
        return docs.map(({ d, f }) => { if (verb === 'replace' && flags.force) { const k = c.kinds[d.kind] && d.kind, old = k && d.metadata && c.get(k, d.metadata.name, d.metadata.namespace || ns); if (old) { c.remove(old, { force: true }); return c.kinds[k].out + '/' + d.metadata.name + ' deleted\n' + c.apply(d, { mode: 'create', file: f }).replace(' created', ' replaced'); } } return c.apply(d, { mode: verb, file: f }); }).join('\n');
      }
      case 'delete': {
        let items = [];
        if (flags.f) items = fileDocs().map(({ d }) => { const k = Object.keys(c.kinds).find(x => x === d.kind) || fail(`error: no matches for kind "${d.kind}"`); return find(k, d.metadata.name, c.kinds[k].namespaced ? d.metadata.namespace || ns : null); });
        else { if (!pos.length) fail('error: You must provide one or more resources by argument or filename.'); const kinds = pos[0].includes('/') ? null : pos[0].split(','); const t = kinds && kinds.length > 1 ? { kind: null, list: [], kinds: kinds.map(needKind) } : targets(pos); if (t.list.length) items = t.list.map(x => find(x.kind, x.name)); else if (flags.all || sel) items = (t.kinds || [t.kind]).flatMap(k => c.list(k, allNs ? null : ns)).filter(o => !sel || sel(o.metadata.labels)); else fail('error: resource(s) were provided, but no name was specified'); }
        if (!items.length) return 'No resources found';
        const force = flags.force || flags.now || String(flags['grace-period']) === '0';
        return items.map(o => { if (o.kind === 'Node') { c.nodePods(o.metadata.name).forEach(p => c.drop(p)); c.drop(o); return `node "${o.metadata.name}" deleted`; } if (o.kind === 'Namespace' && ['default', 'kube-system', 'kube-public'].includes(o.metadata.name)) fail(`Error from server (Forbidden): namespaces "${o.metadata.name}" is forbidden: this namespace may not be deleted`); c.remove(o, { force }); return `${c.kinds[o.kind].out.replace(/^(\w+)\.apps$/, '$1.apps')} "${o.metadata.name}" ${force && o.kind === 'Pod' ? 'force deleted' : 'deleted'}`; }).join('\n');
      }
      case 'expose': {
        const t = targets(pos); const x = t.list[0]; if (!x) fail('error: you must specify a resource to expose, for example: kubectl expose deployment web --port=80');
        const o = find(x.kind, x.name); let selector;
        if (flags.l && flags.l !== true) selector = Object.fromEntries(String(flags.l).split(',').map(kv => [kv.split('=')[0], kv.split('=')[1] || '']));
        else if (o.kind === 'Pod') selector = o.metadata.labels; else if (o.kind === 'Service') selector = o.spec.selector; else if (o.spec && o.spec.selector) selector = o.spec.selector.matchLabels; else fail(`error: cannot expose a ${o.kind}`);
        if (!selector || !Object.keys(selector).length) fail("error: couldn't retrieve selectors via --selector flag or introspection: the pod has no labels and cannot be exposed");
        let port = flags.port && flags.port !== true ? +flags.port : null;
        if (!port) { const cp = (o.kind === 'Pod' ? o.spec : o.spec.template.spec).containers.flatMap(q => q.ports || [])[0]; if (cp) port = cp.containerPort; }
        if (!port) fail("error: couldn't find port via --port flag or introspection");
        const tp = flags['target-port'] && flags['target-port'] !== true ? (/^\d+$/.test(flags['target-port']) ? +flags['target-port'] : flags['target-port']) : port;
        const m = { apiVersion: 'v1', kind: 'Service', metadata: { name: flags.name && flags.name !== true ? String(flags.name) : x.name, ...(flags.n ? { namespace: ns } : {}), ...(Object.keys(o.metadata.labels).length ? { labels: { ...o.metadata.labels } } : {}) }, spec: { ...(flags.type && flags.type !== 'ClusterIP' ? { type: String(flags.type) } : {}), selector: { ...selector }, ports: [{ port, targetPort: tp, protocol: flags.protocol || 'TCP' }] } };
        const out = emit(m); return dry || flags.o ? out : 'service/' + m.metadata.name + ' exposed';
      }
      case 'scale': {
        if (flags.replicas == null || flags.replicas === true) fail('error: required flag(s) "replicas" not set');
        const t = targets(pos); if (!t.list.length) fail('error: resource(s) were provided, but no name was specified');
        return t.list.map(x => { const o = find(x.kind, x.name); if (!['Deployment', 'ReplicaSet'].includes(o.kind) && !(c.kinds[o.kind].scalable)) fail(`error: could not find proper group-version for scale subresource of ${o.kind}`); const n = +flags.replicas; if (!Number.isInteger(n) || n < 0) fail('error: The --replicas=COUNT flag is required, and COUNT must be greater than or equal to 0'); o.spec.replicas = n; return `${c.kinds[o.kind].out}/${o.metadata.name} scaled`; }).join('\n');
      }
      case 'set': {
        const sub = pos.shift(); const t = targets(pos.filter(p => !/^[\w*.\-]+=/.test(p))); const x = t.list[0]; const kvs = pos.filter(p => /^[\w*.\-]+=/.test(p));
        if (!x) fail('error: you must name a resource, for example: kubectl set image deployment/web nginx=nginx:1.27');
        const o = find(x.kind, x.name), ps = o.kind === 'Pod' ? o.spec : o.spec && o.spec.template && o.spec.template.spec; if (!ps) fail(`error: ${o.kind} has no pod template`);
        if (sub === 'image') { if (!kvs.length) fail('error: at least one image update is required'); kvs.forEach(kv => { const [cn, img] = [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)]; const hit = ps.containers.filter(q => cn === '*' || q.name === cn); if (!hit.length) fail(`error: unable to find container named "${cn}"`); hit.forEach(q => { q.image = img; }); }); return `${c.kinds[o.kind].out}/${o.metadata.name} image updated`; }
        if (sub === 'env') { kvs.forEach(kv => { const k = kv.slice(0, kv.indexOf('=')), v = kv.slice(kv.indexOf('=') + 1); ps.containers.forEach(q => { q.env = (q.env || []).filter(e => e.name !== k); q.env.push({ name: k, value: v }); }); }); pos.filter(p => /^\w+-$/.test(p)).forEach(p => ps.containers.forEach(q => { q.env = (q.env || []).filter(e => e.name !== p.slice(0, -1)); })); if (o.kind === 'Pod') fail('error: a running Pod cannot get new environment variables: delete it and create it again'); return `${c.kinds[o.kind].out}/${o.metadata.name} env updated`; }
        if (sub === 'resources') { ps.containers.forEach(q => { q.resources = q.resources || {}; ['requests', 'limits'].forEach(k => { if (flags[k]) q.resources[k] = Object.fromEntries(String(flags[k]).split(',').map(z => z.split('='))); }); }); return `${c.kinds[o.kind].out}/${o.metadata.name} resource requirements updated`; }
        fail('error: use "kubectl set image", "kubectl set env" or "kubectl set resources"');
      }
      case 'rollout': {
        const sub = pos.shift(); const t = targets(pos); const x = t.list[0]; if (!x) fail('error: required resource not specified, for example: kubectl rollout status deployment/web');
        const d = find(x.kind, x.name); if (!['Deployment', 'DaemonSet'].includes(d.kind)) fail(`error: rollouts are simulated for deployments and daemonsets, not ${d.kind}`);
        const ref = c.kinds[d.kind].out + '/' + d.metadata.name;
        if (sub === 'restart') { d.spec.template.metadata.annotations = { ...(d.spec.template.metadata.annotations || {}), 'kubectl.kubernetes.io/restartedAt': new Date(c.now()).toISOString() }; return ref + ' restarted'; }
        if (d.kind !== 'Deployment') fail('error: only "rollout restart" is simulated for daemonsets');
        const s = c.depStatus(d), rev = r => +(r.metadata.annotations['deployment.kubernetes.io/revision'] || 0), D = d.spec.replicas;
        if (sub === 'status') { if (s.updated < D) return `Waiting for deployment "${d.metadata.name}" rollout to finish: ${s.updated} out of ${D} new replicas have been updated...\n(the simulator does not block: run the command again)`; if (s.total > s.updated) return `Waiting for deployment "${d.metadata.name}" rollout to finish: ${s.total - s.updated} old replicas are pending termination...\n(the simulator does not block: run the command again)`; if (s.ready < D) return `Waiting for deployment "${d.metadata.name}" rollout to finish: ${s.ready} of ${D} updated replicas are available...\n(the simulator does not block: run the command again)`; return `deployment "${d.metadata.name}" successfully rolled out`; }
        if (sub === 'history') { const list = s.rss.slice().sort((a, b) => rev(a) - rev(b)); if (flags.revision && flags.revision !== true) { const r = list.find(q => rev(q) === +flags.revision) || fail(`error: unable to find the specified revision`); return `${ref} with revision #${flags.revision}\nPod Template:\n  Labels:\t${labelStr(r.spec.template.metadata.labels)}\n  Containers:\n` + r.spec.template.spec.containers.map(q => `   ${q.name}:\n    Image:\t${q.image}`).join('\n'); } return ref + '\n' + K.table([['REVISION', 'CHANGE-CAUSE'], ...list.map(r => [String(rev(r)), r.metadata.annotations['kubernetes.io/change-cause'] || '<none>'])]); }
        if (sub === 'undo') { const list = s.rss.slice().sort((a, b) => rev(b) - rev(a)); const to = flags['to-revision'] && flags['to-revision'] !== true ? list.find(q => rev(q) === +flags['to-revision']) : list[1]; if (!to) fail(flags['to-revision'] ? 'error: unable to find specified revision ' + flags['to-revision'] + ' in history' : `error: no rollout history found for deployment "${d.metadata.name}"`); if (to === list[0]) return ref + ` skipped rollback (current template already matches revision ${rev(to)})`; const t2 = clone(to.spec.template); delete t2.metadata.labels['pod-template-hash']; d.spec.template = t2; if (to.metadata.annotations['kubernetes.io/change-cause']) d.metadata.annotations['kubernetes.io/change-cause'] = to.metadata.annotations['kubernetes.io/change-cause']; else delete d.metadata.annotations['kubernetes.io/change-cause']; return ref + ' rolled back'; }
        if (sub === 'pause') { d.spec.paused = true; return ref + ' paused'; }
        if (sub === 'resume') { delete d.spec.paused; return ref + ' resumed'; }
        fail('error: use rollout status | history | undo | restart | pause | resume');
      }
      case 'label': case 'annotate': {
        const t = targets(pos.filter(p => !/^[\w.\/\-]+(=.*|-)$/.test(p) || p.includes('/') && !p.includes('=') && !p.endsWith('-'))); const ops = pos.filter(p => /^[\w.\/\-]+=/.test(p) || (/^[\w.\/\-]+-$/.test(p) && !t.list.some(x => x.name === p)));
        let items = t.list.map(x => find(x.kind, x.name)); if (!items.length && (flags.all || sel) && t.kind) items = c.list(t.kind, ns).filter(o => !sel || sel(o.metadata.labels));
        if (!items.length) fail('error: one or more resources must be specified as <resource> <name> or <resource>/<name>'); if (!ops.length) fail(`error: at least one ${verb} update is required`);
        const field = verb === 'label' ? 'labels' : 'annotations';
        return items.map(o => { let changed = false; ops.forEach(op => { if (op.endsWith('-') && !op.includes('=')) { const k = op.slice(0, -1); if (k in o.metadata[field]) { delete o.metadata[field][k]; changed = true; } return; } const k = op.slice(0, op.indexOf('=')), v = op.slice(op.indexOf('=') + 1); if (k in o.metadata[field] && o.metadata[field][k] !== v && !flags.overwrite) fail(`error: '${k}' already has a value (${o.metadata[field][k]}), and --overwrite is false`); if (o.metadata[field][k] !== v) changed = true; o.metadata[field][k] = v; }); return `${c.kinds[o.kind].out}/${o.metadata.name} ${changed ? verb === 'label' ? 'labeled' : 'annotated' : 'not ' + (verb === 'label' ? 'labeled' : 'annotated')}`; }).join('\n');
      }
      case 'taint': {
        const words = pos.slice(); if (['nodes', 'node', 'no'].includes(words[0])) words.shift();
        const specs = words.filter(w => /[:=]|-$/.test(w)), names = words.filter(w => !specs.includes(w));
        const nodes = flags.all ? c.list('Node') : names.map(nm => find('Node', nm)); if (!nodes.length || !specs.length) fail('error: at least one taint update is required, for example: kubectl taint nodes node01 app=blue:NoSchedule');
        return nodes.map(n => { let did = 'tainted'; specs.forEach(sp => { if (sp.endsWith('-')) { const body = sp.slice(0, -1), [kv, eff] = body.split(':'), key = kv.split('=')[0]; const before = n.spec.taints.length; n.spec.taints = n.spec.taints.filter(t => !(t.key === key && (!eff || t.effect === eff))); if (n.spec.taints.length === before) fail(`error: taint "${body}" not found`); did = 'untainted'; return; } const m = sp.match(/^([\w.\/\-]+)(?:=([\w.\-]*))?:(\w+)$/); if (!m) fail(`error: invalid taint spec: ${sp}, expected key=value:Effect`); if (!['NoSchedule', 'PreferNoSchedule', 'NoExecute'].includes(m[3])) fail(`error: invalid taint effect: ${m[3]}, unsupported taint effect`); if (n.spec.taints.some(t => t.key === m[1] && t.effect === m[3]) && !flags.overwrite) fail(`error: node ${n.metadata.name} already has ${m[1]} taint(s) with same effect(s) and --overwrite is false`); n.spec.taints = n.spec.taints.filter(t => !(t.key === m[1] && t.effect === m[3])); n.spec.taints.push({ key: m[1], ...(m[2] !== undefined ? { value: m[2] } : {}), effect: m[3] }); }); return `node/${n.metadata.name} ${did}`; }).join('\n');
      }
      case 'cordon': case 'uncordon': { if (!pos.length) fail(`error: USAGE: ${verb} NODE`); return pos.map(nm => { const n = find('Node', nm), want = verb === 'cordon'; if (n.spec.unschedulable === want) return `node/${nm} already ${want ? 'cordoned' : 'uncordoned'}`; n.spec.unschedulable = want; return `node/${nm} ${want ? 'cordoned' : 'uncordoned'}`; }).join('\n'); }
      case 'drain': {
        if (!pos.length) fail('error: USAGE: drain NODE'); const n = find('Node', pos[0]), out = [];
        const pods = c.nodePods(n.metadata.name).filter(p => !p.metadata.deletionTimestamp), own = p => ((p.metadata.ownerReferences || [])[0] || {}).kind;
        const ds = pods.filter(p => own(p) === 'DaemonSet'), bare = pods.filter(p => !own(p)), stat = pods.filter(p => own(p) === 'Node');
        const wasOff = n.spec.unschedulable; n.spec.unschedulable = true; out.push(`node/${n.metadata.name} ${wasOff ? 'already cordoned' : 'cordoned'}`);
        const errs = [];
        if (ds.length && !flags['ignore-daemonsets']) errs.push('cannot delete DaemonSet-managed Pods (use --ignore-daemonsets to ignore): ' + ds.map(p => p.metadata.namespace + '/' + p.metadata.name).join(', '));
        if (bare.length && !flags.force) errs.push('cannot delete Pods that declare no controller (use --force to override): ' + bare.map(p => p.metadata.namespace + '/' + p.metadata.name).join(', '));
        if (errs.length) fail(out.join('\n') + `\nerror: unable to drain node "${n.metadata.name}" due to error: ${errs.join(', ')}, continuing command...\nThere are pending nodes to be drained:\n ${n.metadata.name}\n` + errs.join('\n'));
        if (ds.length) out.push('Warning: ignoring DaemonSet-managed Pods: ' + ds.map(p => p.metadata.namespace + '/' + p.metadata.name).join(', '));
        if (bare.length) out.push('Warning: deleting Pods that declare no controller: ' + bare.map(p => p.metadata.namespace + '/' + p.metadata.name).join(', '));
        pods.filter(p => !ds.includes(p) && !stat.includes(p)).forEach(p => { out.push(`evicting pod ${p.metadata.namespace}/${p.metadata.name}`); c.remove(p); });
        pods.filter(p => !ds.includes(p) && !stat.includes(p)).forEach(p => out.push(`pod/${p.metadata.name} evicted`));
        out.push(`node/${n.metadata.name} drained`); return out.join('\n');
      }
      case 'logs': {
        let nm = pos[0]; if (!nm) fail('error: expected a pod name, for example: kubectl logs web'); let p;
        if (nm.includes('/')) { const [k, n2] = nm.split('/'); const kind = needKind(k), o = find(kind, n2); if (kind === 'Pod') p = o; else { const s = o.spec.selector && o.spec.selector.matchLabels; p = c.list('Pod', ns).find(q => matchLabels(s, q.metadata.labels)); if (!p) fail(`error: no pods found for ${nm}`); } } else p = find('Pod', nm);
        const cn = flags.c && flags.c !== true ? String(flags.c) : pos[1]; let i = 0;
        if (cn) { i = p.spec.containers.findIndex(q => q.name === cn); if (i < 0) fail(`error: container ${cn} is not valid for pod ${p.metadata.name}`); }
        else if (p.spec.containers.length > 1) sim && sim.note && sim.note(`Defaulted container "${p.spec.containers[0].name}" out of: ${p.spec.containers.map(q => q.name).join(', ')}`);
        return podLogs(c, p, i, flags);
      }
      case 'exec': {
        const p = find('Pod', (pos[0] || '').replace(/^pods?\//, '') || fail('error: expected a pod name')); if (!rest.length) fail('error: you must specify at least one command for the container, after --');
        if (p.status.phase === 'Succeeded' || p.status.phase === 'Failed') fail(`error: cannot exec into a container in a completed pod; current phase is ${p.status.phase}`);
        const cn = flags.c && flags.c !== true ? String(flags.c) : p.spec.containers[0].name, i = p.spec.containers.findIndex(q => q.name === cn); if (i < 0) fail(`Error from server (BadRequest): container ${cn} is not valid for pod ${p.metadata.name}`);
        if (p.status.cs[i].state !== 'running') fail(`error: unable to upgrade connection: container not found ("${cn}")`);
        return podExec(c, p, rest, i);
      }
      case 'top': {
        if (!c.metrics) fail('error: Metrics API not available');
        const what = pos[0], n = s => parseInt(hashStr(s, 6).replace(/\D/g, '') || '37', 10);
        if (what === 'node' || what === 'nodes' || what === 'no') return K.table([['NAME', 'CPU(cores)', 'CPU(%)', 'MEMORY(bytes)', 'MEMORY(%)'], ...c.list('Node').filter(x => x.status.ready).map(x => { const pods = c.nodePods(x.metadata.name).filter(p => c.podReady(p)).length, cpu = 60 + pods * 35 + n(x.metadata.name) % 40, mem = 480 + pods * 90 + n(x.metadata.name) % 100; return [x.metadata.name, cpu + 'm', Math.round(cpu / x.sim.cpu * 100) + '%', mem + 'Mi', Math.round(mem / x.sim.mem * 100) + '%']; })]);
        if (what === 'pod' || what === 'pods' || what === 'po') { const pods = c.list('Pod', allNs ? null : ns).filter(p => c.podReady(p) && (!pos[1] || p.metadata.name === pos[1]) && (!sel || sel(p.metadata.labels))); if (!pods.length) return `No resources found in ${ns} namespace.`; const use = (c.cfg.usage || (p => null)); return K.table([[...(allNs ? ['NAMESPACE'] : []), 'NAME', 'CPU(cores)', 'MEMORY(bytes)'], ...pods.map(p => { const u = use(p, c) || { cpu: 1 + n(p.metadata.name) % 12, mem: 6 + n(p.metadata.name) % 40 }; return [...(allNs ? [p.metadata.namespace] : []), p.metadata.name, u.cpu + 'm', u.mem + 'Mi']; })]); }
        fail('error: use "kubectl top node" or "kubectl top pod"');
      }
      case 'api-resources': return K.table([['NAME', 'SHORTNAMES', 'APIVERSION', 'NAMESPACED', 'KIND'], ...Object.entries(c.kinds).map(([k, d]) => [d.names[0], d.names.filter(x => x.length <= 6 && x !== d.names[0] && x !== d.names[1] && !x.includes('.')).join(','), d.apiVersion, String(d.namespaced), k])]);
      case 'api-versions': return [...new Set(Object.values(c.kinds).map(d => d.apiVersion))].sort().join('\n');
      case 'cluster-info': return `Kubernetes control plane is running at https://${c.cp}:6443\nCoreDNS is running at https://${c.cp}:6443/api/v1/namespaces/kube-system/services/kube-dns:dns/proxy\n\nTo further debug and diagnose cluster problems, use 'kubectl cluster-info dump'.`;
      case 'auth': { if (pos[0] === 'can-i') return 'yes'; if (pos[0] === 'whoami') return K.table([['ATTRIBUTE', 'VALUE'], ['Username', 'kubernetes-admin'], ['Groups', '[kubeadm:cluster-admins system:authenticated]']]); fail('error: use "kubectl auth can-i VERB RESOURCE"'); }
      case 'edit': fail('error: an interactive editor is not simulated.\nDo it the way you would in the exam when edit is refused: kubectl get ' + (pos.join(' ') || 'RESOURCE NAME') + ' -o yaml > file.yaml, change the file in the Files panel, then kubectl apply -f file.yaml (or kubectl replace --force -f file.yaml for a Pod).\nFor simple changes use kubectl set image, kubectl scale or kubectl label.');
      case 'explain': { const ex = c.cfg.explain && c.cfg.explain(pos[0] || '', flags); if (ex) return ex; fail('error: kubectl explain is not simulated here. On a real cluster try: kubectl explain ' + (pos[0] || 'pod.spec') + ' --recursive | less'); }
      case 'patch': case 'wait': case 'port-forward': case 'cp': case 'proxy': case 'attach': case 'debug': case 'diff': case 'certificate': case 'autoscale': fail(`error: "kubectl ${verb}" is not part of this simulator. The lesson text shows how it behaves on a real cluster.`);
      default: fail(`error: unknown command "${verb}" for "kubectl"\n\nDid you mean one of: get, describe, run, create, apply, delete, expose, scale, set, rollout, label, taint, cordon, drain, logs, exec?`);
    }
  }
  function kConfig(c, pos, flags) {
    const sub = pos[0];
    if (sub === 'set-context') { if (flags.namespace || flags.n) { c.ctxNs = String(flags.namespace || flags.n); return `Context "kubernetes-admin@kubernetes" modified.`; } return 'Context "kubernetes-admin@kubernetes" modified.'; }
    if (sub === 'current-context') return 'kubernetes-admin@kubernetes';
    if (sub === 'get-contexts') return K.table([['CURRENT', 'NAME', 'CLUSTER', 'AUTHINFO', 'NAMESPACE'], ['*', 'kubernetes-admin@kubernetes', 'kubernetes', 'kubernetes-admin', c.ctxNs === 'default' ? '' : c.ctxNs]]);
    if (sub === 'use-context') return `Switched to context "${pos[1] || 'kubernetes-admin@kubernetes'}".`;
    if (sub === 'view') return K.yaml({ apiVersion: 'v1', kind: 'Config', clusters: [{ cluster: { 'certificate-authority-data': 'DATA+OMITTED', server: `https://${c.cp}:6443` }, name: 'kubernetes' }], contexts: [{ context: { cluster: 'kubernetes', ...(c.ctxNs !== 'default' ? { namespace: c.ctxNs } : {}), user: 'kubernetes-admin' }, name: 'kubernetes-admin@kubernetes' }], 'current-context': 'kubernetes-admin@kubernetes', users: [{ name: 'kubernetes-admin', user: { 'client-certificate-data': 'DATA+OMITTED', 'client-key-data': 'DATA+OMITTED' } }] });
    fail('error: use kubectl config view | current-context | get-contexts | set-context --current --namespace=NAME');
  }
  function kEvents(c, ns, flags) {
    const ev = c.events.filter(e => ns == null || e.ns === ns).sort((a, b) => a.ts - b.ts);
    if (!ev.length) return ns == null ? 'No resources found' : `No resources found in ${ns} namespace.`;
    return K.table([[...(ns == null ? ['NAMESPACE'] : []), 'LAST SEEN', 'TYPE', 'REASON', 'OBJECT', 'MESSAGE'], ...ev.slice(-40).map(e => [...(ns == null ? [e.ns] : []), fmtAge(c.now() - e.ts), e.type, e.reason, e.ref, e.message])]);
  }
  function kEndpoints(c, ns, name, slices) {
    let svcs = c.list('Service', ns).filter(s => !name || s.metadata.name === name || s.metadata.name === String(name).replace(/-\w{5}$/, ''));
    if (name && !svcs.length) fail(`Error from server (NotFound): endpoints "${name}" not found`);
    if (!svcs.length) return 'No resources found in ' + ns + ' namespace.';
    const eps = s => s.metadata.name === 'kubernetes' ? ['192.168.56.10:6443'] : [...new Set(c.endpoints(s).map(e => e.ip + ':' + e.port))];
    if (slices) return K.table([['NAME', 'ADDRESSTYPE', 'PORTS', 'ENDPOINTS', 'AGE'], ...svcs.map(s => { const e = c.endpoints(s); return [s.metadata.name + '-' + hashStr(s.metadata.uid, 5), 'IPv4', [...new Set(e.map(x => x.port))].join(',') || '<unset>', [...new Set(e.map(x => x.ip))].join(',') || '<unset>', fmtAge(c.now() - s.metadata.creationTimestamp)]; })]);
    return K.table([['NAME', 'ENDPOINTS', 'AGE'], ...svcs.map(s => [s.metadata.name, eps(s).join(',') || '<none>', fmtAge(c.now() - s.metadata.creationTimestamp)])]);
  }
  function describe(c, o) {
    const L = [], add = (k, v) => L.push((k + ':').padEnd(18) + v), now = c.now();
    const evs = () => { const ev = c.events.filter(e => e.uid === o.metadata.uid).sort((a, b) => a.ts - b.ts); L.push('Events:' + (ev.length ? '' : '             <none>')); if (ev.length) L.push(K.table([['  Type', 'Reason', 'Age', 'From', 'Message'], ['  ----', '------', '----', '----', '-------'], ...ev.slice(-12).map(e => ['  ' + e.type, e.reason, fmtAge(now - e.ts) + (e.count > 1 ? ` (x${e.count})` : ''), e.from, e.message])])); };
    const ctrs = (list, cs, ind) => list.forEach((q, i) => { const s = cs && cs[i]; L.push(`${ind}${q.name}:`); L.push(`${ind}  Image:          ${q.image}`); if (q.ports) L.push(`${ind}  Port:           ${q.ports.map(p => p.containerPort + '/TCP').join(', ')}`); if (q.command) L.push(`${ind}  Command:        ${q.command.join(' ')}`); if (q.args) L.push(`${ind}  Args:           ${q.args.join(' ')}`); if (s) { L.push(`${ind}  State:          ${s.state === 'running' ? 'Running' : s.state === 'terminated' ? 'Terminated' : 'Waiting'}`); if (s.state !== 'running') L.push(`${ind}    Reason:       ${s.reason || 'ContainerCreating'}`); if (s.state === 'terminated' || s.reason === 'CrashLoopBackOff') { L.push(`${ind}  Last State:     Terminated`); L.push(`${ind}    Reason:       ${s.lastReason || 'Error'}`); L.push(`${ind}    Exit Code:    ${s.exit == null ? 1 : s.exit}`); } L.push(`${ind}  Ready:          ${s.ready ? 'True' : 'False'}`); L.push(`${ind}  Restart Count:  ${s.restarts}`); } const r = q.resources || {}; if (r.limits) { L.push(`${ind}  Limits:`); Object.entries(r.limits).forEach(([k, v]) => L.push(`${ind}    ${k}:  ${v}`)); } if (r.requests) { L.push(`${ind}  Requests:`); Object.entries(r.requests).forEach(([k, v]) => L.push(`${ind}    ${k}:  ${v}`)); } if (q.envFrom) { L.push(`${ind}  Environment Variables from:`); q.envFrom.forEach(f => L.push(`${ind}    ${(f.configMapRef || f.secretRef).name}  ${f.configMapRef ? 'ConfigMap' : 'Secret'}  Optional: false`)); } L.push(`${ind}  Environment:${q.env && q.env.length ? '' : '    <none>'}`); (q.env || []).forEach(e => { const v = e.valueFrom || {}; L.push(`${ind}    ${e.name}:  ${v.configMapKeyRef ? `<set to the key '${v.configMapKeyRef.key}' of config map '${v.configMapKeyRef.name}'>` : v.secretKeyRef ? `<set to the key '${v.secretKeyRef.key}' in secret '${v.secretKeyRef.name}'>` : e.value}`); }); });
    add('Name', o.metadata.name); if (o.metadata.namespace) add('Namespace', o.metadata.namespace);
    if (o.kind === 'Pod') {
      const n = o.spec.nodeName && c.get('Node', o.spec.nodeName);
      add('Priority', '0'); add('Node', n ? `${o.spec.nodeName}/${n.sim.ip}` : '<none>'); add('Labels', labelStr(o.metadata.labels).replace(/,/g, '\n                  ')); add('Annotations', labelStr(o.metadata.annotations).replace(/,/g, '\n                  ').replace(/=/g, ': '));
      add('Status', o.metadata.deletionTimestamp ? 'Terminating' : o.status.phase); add('IP', o.status.podIP || '<none>');
      const own = (o.metadata.ownerReferences || [])[0]; if (own) add('Controlled By', own.kind + '/' + own.name);
      L.push('Containers:'); ctrs(o.spec.containers, o.status.cs, '  ');
      L.push('Conditions:'); L.push(K.table([['  Type', 'Status'], ['  PodScheduled', o.spec.nodeName ? 'True' : 'False'], ['  Initialized', o.spec.nodeName ? 'True' : 'False'], ['  ContainersReady', c.podReady(o) ? 'True' : 'False'], ['  Ready', c.podReady(o) ? 'True' : 'False']]));
      add('QoS Class', (() => { const cs = o.spec.containers, has = q => q.resources && (q.resources.requests || q.resources.limits); if (!cs.some(has)) return 'BestEffort'; return cs.every(q => { const r = q.resources || {}, l = r.limits || {}, rq = r.requests || l; return l.cpu && l.memory && String(rq.cpu) === String(l.cpu) && String(rq.memory) === String(l.memory); }) ? 'Guaranteed' : 'Burstable'; })());
      add('Node-Selectors', labelStr(o.spec.nodeSelector));
      add('Tolerations', [...(o.spec.tolerations || []).map(t => (t.key || '') + (t.operator === 'Exists' ? ' op=Exists' : t.value != null ? '=' + t.value : '') + (t.effect ? ':' + t.effect : '')), 'node.kubernetes.io/not-ready:NoExecute op=Exists for 300s', 'node.kubernetes.io/unreachable:NoExecute op=Exists for 300s'].join('\n                  '));
      evs();
    } else if (o.kind === 'Deployment') {
      const s = c.depStatus(o), ru = (o.spec.strategy || {}).rollingUpdate || {};
      add('CreationTimestamp', new Date(o.metadata.creationTimestamp).toUTCString()); add('Labels', labelStr(o.metadata.labels)); add('Annotations', labelStr(o.metadata.annotations).replace(/=/g, ': ')); add('Selector', labelStr(o.spec.selector.matchLabels));
      add('Replicas', `${o.spec.replicas} desired | ${s.updated} updated | ${s.total} total | ${s.ready} available | ${s.total - s.ready} unavailable`);
      add('StrategyType', (o.spec.strategy || {}).type || 'RollingUpdate'); if (((o.spec.strategy || {}).type || 'RollingUpdate') === 'RollingUpdate') L.push(`RollingUpdateStrategy:  ${ru.maxUnavailable != null ? ru.maxUnavailable : '25%'} max unavailable, ${ru.maxSurge != null ? ru.maxSurge : '25%'} max surge`);
      L.push('Pod Template:'); L.push('  Labels:  ' + labelStr(o.spec.template.metadata.labels)); L.push('  Containers:'); ctrs(o.spec.template.spec.containers, null, '   ');
      const rev = r => +(r.metadata.annotations['deployment.kubernetes.io/revision'] || 0), olds = s.rss.filter(r => r !== s.cur && r.spec.replicas > 0);
      add('OldReplicaSets', olds.length ? olds.map(r => `${r.metadata.name} (${c.owned('Pod', r).filter(p => c.podLive(p)).length}/${r.spec.replicas} replicas created)`).join(', ') : '<none>'); add('NewReplicaSet', s.cur ? `${s.cur.metadata.name} (${s.updated}/${s.cur.spec.replicas} replicas created)` : '<none>'); void rev;
      evs();
    } else if (o.kind === 'ReplicaSet' || o.kind === 'DaemonSet') {
      const pods = c.owned('Pod', o).filter(p => c.podLive(p)); add('Selector', labelStr(o.spec.selector.matchLabels)); add('Labels', labelStr(o.metadata.labels)); const own = (o.metadata.ownerReferences || [])[0]; if (own) add('Controlled By', own.kind + '/' + own.name);
      if (o.kind === 'ReplicaSet') add('Replicas', `${pods.length} current / ${o.spec.replicas} desired`); else add('Desired Number of Nodes Scheduled', String(pods.length));
      add('Pods Status', `${pods.filter(p => p.status.phase === 'Running').length} Running / ${pods.filter(p => p.status.phase === 'Pending').length} Waiting / 0 Succeeded / 0 Failed`);
      L.push('Pod Template:'); L.push('  Labels:  ' + labelStr(o.spec.template.metadata.labels)); L.push('  Containers:'); ctrs(o.spec.template.spec.containers, null, '   '); evs();
    } else if (o.kind === 'Service') {
      add('Labels', labelStr(o.metadata.labels)); add('Selector', labelStr(o.spec.selector)); add('Type', o.spec.type); add('IP', o.spec.clusterIP || 'None');
      o.spec.ports.forEach(p => { add('Port', `${p.name || '<unset>'}  ${p.port}/${p.protocol}`); add('TargetPort', `${p.targetPort}/${p.protocol}`); if (p.nodePort) add('NodePort', `${p.name || '<unset>'}  ${p.nodePort}/${p.protocol}`); });
      add('Endpoints', o.metadata.name === 'kubernetes' ? '192.168.56.10:6443' : ([...new Set(c.endpoints(o).map(e => e.ip + ':' + e.port))].join(',') || '<none>')); add('Session Affinity', 'None'); evs();
    } else if (o.kind === 'Node') {
      add('Roles', o.sim.cp ? 'control-plane' : '<none>'); add('Labels', labelStr(o.metadata.labels).replace(/,/g, '\n                  ')); add('Taints', o.spec.taints.length ? o.spec.taints.map(t => t.key + (t.value != null ? '=' + t.value : '') + ':' + t.effect).join('\n                  ') : '<none>'); add('Unschedulable', String(!!o.spec.unschedulable));
      L.push('Conditions:'); L.push(K.table([['  Type', 'Status', 'Reason', 'Message'], ['  ----', '------', '------', '-------'], ...['MemoryPressure', 'DiskPressure', 'PIDPressure'].map(t => ['  ' + t, o.status.ready ? 'False' : 'Unknown', o.status.ready ? 'KubeletHas' + (t === 'PIDPressure' ? 'SufficientPID' : t === 'DiskPressure' ? 'NoDiskPressure' : 'SufficientMemory') : 'NodeStatusUnknown', o.status.ready ? 'kubelet is healthy' : 'Kubelet stopped posting node status.']), ['  Ready', o.status.ready ? 'True' : 'Unknown', o.status.ready ? 'KubeletReady' : 'NodeStatusUnknown', o.status.ready ? 'kubelet is posting ready status' : 'Kubelet stopped posting node status.']]));
      L.push('Addresses:'); L.push('  InternalIP:  ' + o.sim.ip); L.push('  Hostname:    ' + o.metadata.name);
      L.push('Capacity:'); L.push('  cpu:     ' + o.sim.cpu / 1000); L.push('  memory:  ' + Math.round(o.sim.mem * 1024) + 'Ki'); L.push('  pods:    110');
      const pods = c.nodePods(o.metadata.name).filter(p => c.podLive(p)); L.push(`Non-terminated Pods:          (${pods.length} in total)`);
      if (pods.length) L.push(K.table([['  Namespace', 'Name', 'CPU Requests', 'Memory Requests'], ...pods.map(p => { const r = c.podReq(p); return ['  ' + p.metadata.namespace, p.metadata.name, r.cpu + 'm (' + Math.round(r.cpu / o.sim.cpu * 100) + '%)', Math.round(r.mem) + 'Mi']; })]));
      const free = c.nodeFree(o); L.push('Allocated resources:'); L.push(`  cpu     ${o.sim.cpu - free.cpu}m (${Math.round((o.sim.cpu - free.cpu) / o.sim.cpu * 100)}%)`); L.push(`  memory  ${Math.round(o.sim.mem - free.mem)}Mi (${Math.round((o.sim.mem - free.mem) / o.sim.mem * 100)}%)`); evs();
    } else if (o.kind === 'ConfigMap' || o.kind === 'Secret') {
      add('Labels', labelStr(o.metadata.labels)); if (o.kind === 'Secret') add('Type', o.type); L.push('', 'Data', '===='); Object.entries(o.data || {}).forEach(([k, v]) => { if (o.kind === 'Secret') L.push(`${k}:  ${unb64(v).length} bytes`); else L.push(k + ':', '----', v, ''); });
    } else { const def = c.kinds[o.kind]; if (def.describe) L.push(def.describe(o, c)); else { add('Labels', labelStr(o.metadata.labels)); L.push(K.yaml(Object.fromEntries(Object.entries(c.manifest(o)).filter(([k]) => !['apiVersion', 'kind', 'metadata'].includes(k)))).trimEnd()); } evs(); }
    return L.join('\n');
  }
  function podLogs(c, p, i, flags) {
    const q = p.spec.containers[i], s = p.status.cs[i], info = imageInfo(q.image), prev = flags.previous || flags.p;
    if (s.state === 'waiting' && !s.restarts) fail(`Error from server (BadRequest): container "${q.name}" in pod "${p.metadata.name}" is waiting to start: ${s.reason === 'ErrImagePull' || s.reason === 'ImagePullBackOff' ? 'trying and failing to pull image' : s.reason || 'ContainerCreating'}`);
    if (prev && !s.restarts) fail(`Error from server (BadRequest): previous terminated container "${q.name}" in pod "${p.metadata.name}" not found`);
    const b = c.behaviour(p, q); let lines;
    if (b.log) lines = typeof b.log === 'function' ? b.log(p, q, c) : b.log;
    else {
      const cmd = [...(q.command || []), ...(q.args || [])].join(' '), ts = new Date(s.since || c.now()).toISOString().slice(0, 19).replace('T', ' ');
      const echo = cmd.match(/echo\s+("([^"]*)"|'([^']*)'|[^;&|]+)/);
      if (echo) lines = [(echo[2] || echo[3] || echo[1]).trim()];
      else if (info.repo === 'nginx') lines = ['/docker-entrypoint.sh: Configuration complete; ready for start up', `${ts.replace(/-/g, '/')} [notice] 1#1: nginx/${info.tag === 'latest' ? '1.29.3' : info.tag}`, `${ts.replace(/-/g, '/')} [notice] 1#1: start worker processes`];
      else if (info.repo === 'httpd') lines = [`[${ts}] [mpm_event:notice] [pid 1:tid 1] AH00489: Apache/2.4.65 (Unix) configured -- resuming normal operations`];
      else if (info.repo === 'redis') lines = ['1:C * oO0OoO0OoO0Oo Redis is starting oO0OoO0OoO0Oo', '1:M * Ready to accept connections tcp'];
      else if (info.repo === 'mysql' || info.repo === 'mariadb') lines = (q.env || []).some(e => /^(MYSQL|MARIADB)_(ROOT_PASSWORD|ALLOW_EMPTY_PASSWORD|RANDOM_ROOT_PASSWORD)$/.test(e.name)) || (q.envFrom || []).length ? [`${ts} [Note] [Entrypoint]: Entrypoint script for MySQL Server started.`, `${ts} [System] [Server] /usr/sbin/mysqld: ready for connections. port: 3306`] : [`${ts} [ERROR] [Entrypoint]: Database is uninitialized and password option is not specified`, '    You need to specify one of the following as an environment variable:', '    - MYSQL_ROOT_PASSWORD', '    - MYSQL_ALLOW_EMPTY_PASSWORD', '    - MYSQL_RANDOM_ROOT_PASSWORD'];
      else if (info.repo === 'postgres') lines = ['PostgreSQL init process complete; ready for start up.', `${ts} UTC [1] LOG:  database system is ready to accept connections`];
      else if (info.repo.startsWith('registry.k8s.io/')) lines = [`I${ts.slice(5, 10).replace('-', '')} ${ts.slice(11)}.000000       1 server.go:1] "Starting" component="${q.name}" version="${info.tag}"`];
      else if (info.port) lines = [`${ts} listening on :${info.port}`];
      else lines = [];
    }
    lines = lines.slice(); if (flags.tail && flags.tail !== true) lines = lines.slice(-(+flags.tail));
    return lines.join('\n');
  }
  function podEnv(c, p, i = 0) {
    const env = { PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', HOSTNAME: p.metadata.name }, q = p.spec.containers[i], ns = p.metadata.namespace;
    (q.envFrom || []).forEach(f => { const src = f.configMapRef ? c.get('ConfigMap', f.configMapRef.name, ns) : c.get('Secret', f.secretRef.name, ns); Object.entries((src && src.data) || {}).forEach(([k, v]) => { env[(f.prefix || '') + k] = f.secretRef ? unb64(v) : v; }); });
    (q.env || []).forEach(e => { const v = e.valueFrom || {}; if (v.configMapKeyRef) { const cm = c.get('ConfigMap', v.configMapKeyRef.name, ns); env[e.name] = cm ? cm.data[v.configMapKeyRef.key] : ''; } else if (v.secretKeyRef) { const s = c.get('Secret', v.secretKeyRef.name, ns); env[e.name] = s ? unb64(s.data[v.secretKeyRef.key]) : ''; } else if (v.fieldRef) env[e.name] = ({ 'metadata.name': p.metadata.name, 'metadata.namespace': ns, 'spec.nodeName': p.spec.nodeName, 'status.podIP': p.status.podIP })[v.fieldRef.fieldPath] || ''; else env[e.name] = String(e.value == null ? '' : e.value); });
    env.KUBERNETES_SERVICE_HOST = '10.96.0.1'; env.KUBERNETES_SERVICE_PORT = '443'; env.HOME = '/root';
    return env;
  }
  /* resolve a name the way a Pod's resolver does: search list of the Pod's namespace */
  function resolve(c, p, host) {
    if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) { const svc = c.list('Service').find(s => s.spec.clusterIP === host), pod = c.list('Pod').find(x => x.status.podIP === host && !x.spec.hostNetwork), node = c.list('Node').find(n => n.sim.ip === host); return svc ? { svc, ip: host, fqdn: host } : pod ? { pod, ip: host, fqdn: host } : node ? { node, ip: host, fqdn: host } : { ip: host, fqdn: host, nowhere: true }; }
    if (!c.dnsUp()) return { dnsDown: true };
    const parts = host.replace(/\.$/, '').split('.'), ns = p.metadata.namespace; let svcName, svcNs;
    if (parts.length === 1) { svcName = parts[0]; svcNs = ns; }
    else if (parts.length === 2 || (parts.length === 3 && parts[2] === 'svc') || (parts.length === 5 && parts.slice(2).join('.') === 'svc.cluster.local')) { svcName = parts[0]; svcNs = parts[1]; }
    else if (/\.(com|org|io|net|dev)$/.test(host)) return { external: true, ip: '93.184.215.14', fqdn: host };
    else return null;
    const svc = c.get('Service', svcName, svcNs); if (!svc) return /\./.test(host) && !host.endsWith('.local') && parts.length === 2 && /^(com|org|io|net|dev)$/.test(parts[1]) ? { external: true, ip: '93.184.215.14', fqdn: host } : null;
    return { svc, ip: svc.spec.clusterIP, fqdn: `${svcName}.${svcNs}.svc.cluster.local` };
  }
  function connect(c, p, host, port) {                 /* -> { ok, body, pod } or { err } */
    const r = resolve(c, p, host);
    if (!r) return { err: 'resolve' }; if (r.dnsDown) return { err: 'dns' };
    if (r.external) return { ok: true, body: '<!doctype html><html><head><title>Example Domain</title></head></html>', ip: r.ip };
    let target = null, tport = port;
    if (r.svc) {
      if (r.svc.metadata.name === 'kubernetes') return port === 443 ? { ok: true, body: '{"kind":"Status","status":"Failure","message":"forbidden: User \\"system:anonymous\\" cannot get path \\"/\\"","code":403}', ip: r.ip } : { err: 'timeout', ip: r.ip };
      const sp = r.svc.spec.ports.find(x => x.port === port); if (!sp) return { err: 'timeout', ip: r.ip };
      const eps = c.endpoints(r.svc).filter(e => e.svcPort === port); if (!eps.length) return { err: 'refused', ip: r.ip };
      const e = eps[Math.floor(Math.random() * eps.length)]; target = e.pod; tport = e.port;
    } else if (r.pod) { target = r.pod; if (!c.podReady(target) && target.status.phase !== 'Running') return { err: 'timeout', ip: r.ip }; }
    else if (r.node) { const svc = c.list('Service').find(s => s.spec.ports.some(x => x.nodePort === port)); if (!svc) return { err: 'refused', ip: r.ip }; const sp = svc.spec.ports.find(x => x.nodePort === port), eps = c.endpoints(svc).filter(e => e.svcPort === sp.port); if (!eps.length) return { err: 'refused', ip: r.ip }; const e = eps[Math.floor(Math.random() * eps.length)]; target = e.pod; tport = e.port; }
    else return { err: 'timeout', ip: r.ip };
    if (c.cfg.netcheck && c.cfg.netcheck(p, target, tport, c) === false) return { err: 'timeout', ip: r.ip };
    const listen = target.spec.containers.map(q => { const custom = (q.env || []).find(e => e.name === 'PORT'); return custom ? +custom.value : imageInfo(q.image).port; });
    const idx = listen.indexOf(tport); if (idx < 0) return { err: 'refused', ip: r.ip };
    const q = target.spec.containers[idx], repo = imageInfo(q.image).repo, env = podEnv(c, target, idx);
    const body = repo === 'nginx' ? '<!DOCTYPE html>\n<html>\n<head>\n<title>Welcome to nginx!</title>\n</head>\n<body>\n<h1>Welcome to nginx!</h1>\n</body>\n</html>' : repo === 'httpd' ? '<html><body><h1>It works!</h1></body></html>' : repo === 'gcr.io/google-samples/hello-app' ? `Hello, world!\nVersion: ${imageInfo(q.image).tag === '2.0' ? '2.0.0' : '1.0.0'}\nHostname: ${target.metadata.name}` : repo === 'kodekloud/webapp-color' ? `<h1 style="color:${env.APP_COLOR || 'blue'}">Hello from ${target.metadata.name}!</h1>` : [80, 8080].includes(tport) ? `Hello from ${target.metadata.name}` : null;
    return { ok: true, body, pod: target, ip: r.ip, http: body != null };
  }
  function podExec(c, p, argv, i = 0) {
    let a = argv.slice(); if ((a[0] === 'sh' || a[0] === 'bash' || a[0] === '/bin/sh' || a[0] === '/bin/bash') && a[1] === '-c') a = tokenize(a.slice(2).join(' ')).filter(x => typeof x === 'string');
    const cmd = a[0], env = podEnv(c, p, i), ns = p.metadata.namespace;
    if (cmd === 'sh' || cmd === 'bash' || cmd === '/bin/sh' || cmd === '/bin/bash') fail('An interactive shell is not simulated. Run one command instead, for example:\n  kubectl exec ' + p.metadata.name + ' -- env\n  kubectl exec ' + p.metadata.name + ' -- cat /etc/resolv.conf');
    if (cmd === 'env' || cmd === 'printenv') { if (a[1]) return env[a[1]] == null ? '' : env[a[1]]; return Object.entries(env).map(([k, v]) => k + '=' + v).join('\n'); }
    if (cmd === 'echo') return a.slice(1).map(w => w.replace(/\$\{?(\w+)\}?/g, (m, k) => env[k] == null ? '' : env[k])).join(' ');
    if (cmd === 'hostname') return a[1] === '-i' ? p.status.podIP : p.metadata.name;
    if (cmd === 'whoami') return 'root'; if (cmd === 'id') return 'uid=0(root) gid=0(root) groups=0(root)'; if (cmd === 'date') return new Date(c.now()).toUTCString(); if (cmd === 'pwd') return '/'; if (cmd === 'ls') return 'bin\ndev\netc\nhome\nproc\nroot\nsys\ntmp\nusr\nvar'; if (cmd === 'ps') return 'PID   USER     TIME  COMMAND\n    1 root      0:00 ' + ([...(p.spec.containers[i].command || []), ...(p.spec.containers[i].args || [])].join(' ') || imageInfo(p.spec.containers[i].image).repo);
    if (cmd === 'cat') { const f = a[1]; if (f === '/etc/resolv.conf') return `search ${ns}.svc.cluster.local svc.cluster.local cluster.local\nnameserver 10.96.0.10\noptions ndots:5`; if (f === '/etc/hostname') return p.metadata.name; if (f === '/etc/hosts') return `127.0.0.1\tlocalhost\n${p.status.podIP}\t${p.metadata.name}`; if (f === '/var/run/secrets/kubernetes.io/serviceaccount/namespace') return ns; if (f === '/var/run/secrets/kubernetes.io/serviceaccount/token') return 'eyJhbGciOiJSUzI1NiIsImtpZCI6Ii1zaW11bGF0ZWQtIn0.eyJzdWIiOiJzeXN0ZW06c2VydmljZWFjY291bnQ6' + b64(ns + ':default').slice(0, 24) + '...'; fail(`cat: ${f || ''}: No such file or directory\ncommand terminated with exit code 1`); }
    if (cmd === 'nslookup') { const name = a[1]; if (!name) fail('nslookup: a name is required'); const r = resolve(c, p, name); if (r && r.dnsDown) fail(';; connection timed out; no servers could be reached\ncommand terminated with exit code 1'); if (!r) fail(`Server:\t\t10.96.0.10\nAddress:\t10.96.0.10:53\n\n** server can't find ${name}: NXDOMAIN\ncommand terminated with exit code 1`); return `Server:\t\t10.96.0.10\nAddress:\t10.96.0.10:53\n\nName:\t${r.fqdn}\nAddress: ${r.ip}`; }
    if (cmd === 'curl' || cmd === 'wget' || cmd === 'nc') {
      const words = a.slice(1).filter((w, k, arr) => !w.startsWith('-') && !['-O', '-o', '-m', '--max-time', '-T', '-w', '--connect-timeout', '-H', '-X'].includes(arr[k - 1]) || /^-O-$/.test(w) && false);
      let url = words[0]; if (!url) fail(cmd + ': a URL or host is required');
      let host, port = 80, https = false;
      if (cmd === 'nc') { host = url; port = +(words[1] || 80); } else { https = /^https:/.test(url); url = url.replace(/^https?:\/\//, ''); const hp = url.split('/')[0]; host = hp.split(':')[0]; port = hp.includes(':') ? +hp.split(':')[1] : https ? 443 : 80; }
      const r = connect(c, p, host, port);
      if (r.err === 'resolve') fail((cmd === 'curl' ? `curl: (6) Could not resolve host: ${host}` : cmd === 'wget' ? `wget: bad address '${host}'` : `nc: bad address '${host}'`) + '\ncommand terminated with exit code ' + (cmd === 'curl' ? 6 : 1));
      if (r.err === 'dns') fail((cmd === 'curl' ? `curl: (6) Could not resolve host: ${host}` : `wget: bad address '${host}'`) + '\n(the cluster DNS did not answer)\ncommand terminated with exit code 1');
      if (r.err === 'refused') fail((cmd === 'curl' ? `curl: (7) Failed to connect to ${host} port ${port} after 2 ms: Could not connect to server` : cmd === 'wget' ? `Connecting to ${host}${port === 80 ? '' : ':' + port} (${r.ip}:${port})\nwget: can't connect to remote host (${r.ip}): Connection refused` : `nc: ${host} (${r.ip}:${port}): Connection refused`) + '\ncommand terminated with exit code ' + (cmd === 'curl' ? 7 : 1));
      if (r.err === 'timeout') fail((cmd === 'curl' ? `curl: (28) Failed to connect to ${host} port ${port} after 5002 ms: Timeout was reached` : cmd === 'wget' ? `Connecting to ${host}${port === 80 ? '' : ':' + port} (${r.ip}:${port})\nwget: download timed out` : `nc: ${host} (${r.ip}:${port}): Operation timed out`) + '\ncommand terminated with exit code ' + (cmd === 'curl' ? 28 : 1));
      if (cmd === 'nc') return `${host} (${r.ip}:${port}) open`;
      if (!r.http) fail(cmd === 'curl' ? `curl: (52) Empty reply from server\ncommand terminated with exit code 52` : 'wget: error getting response: Invalid argument\ncommand terminated with exit code 1');
      if (cmd === 'wget' && a.includes('--spider')) return `Connecting to ${host} (${r.ip}:${port})\nremote file exists`;
      if (cmd === 'curl' && a.some(w => /^-\w*I/.test(w))) return 'HTTP/1.1 200 OK\nContent-Type: text/html';
      return r.body;
    }
    if (cmd === 'sleep' || cmd === 'true') return '';
    if (cmd === 'ping') fail('ping: permission denied (are you root?)\n(ICMP is not simulated: use nc -zv HOST PORT, wget or curl)');
    fail(`error: Internal error occurred: Internal error occurred: error executing command in container: failed to exec in container: exec: "${cmd}": executable file not found in $PATH`);
  }

  /* ───────────────────────── the shell around kubectl ───────────────────────── */
  function shell(c, line, sim) {
    line = line.replace(/\$\{?(\w+)\}?/g, (m, k) => k in c.env ? c.env[k] : m);
    const toks = tokenize(line), outs = []; let seg = [], redirect = null, pipeIn = null, stopped = false;
    const run = (argv, input) => {
      if (!argv.length) return input || '';
      let a = argv.slice(); while (a[0] === 'sudo' || a[0] === 'time') a.shift(); if (a[0] === 'watch') { a.shift(); while (a[0] && a[0].startsWith('-')) a.splice(0, a[0] === '-n' ? 2 : 1); }
      const cmd = a.shift(); if (cmd === undefined) return '';
      const custom = (c.cfg.commands || {})[cmd]; if (custom) return custom({ argv: a, cluster: c, sim, fail, input });
      const here = c.host + ':';
      switch (cmd) {
        case 'kubectl': case 'k': return kubectl(c, a, sim);
        case 'alias': return ''; case 'source': return ''; case 'complete': return '';
        case 'export': a.forEach(kv => { const i = kv.indexOf('='); if (i > 0) c.env[kv.slice(0, i)] = kv.slice(i + 1); }); return '';
        case 'echo': return (a[0] === '-n' || a[0] === '-e' ? a.slice(1) : a).join(' ');
        case 'hostname': return c.host; case 'whoami': return 'root'; case 'pwd': return '/root';
        case 'help': return sim && sim.help ? sim.help() : 'kubectl get | describe | run | create | apply | delete | expose | scale | set image | rollout | label | taint | cordon | drain | logs | exec';
        case 'ssh': { const h = (a[0] || '').replace(/^.*@/, ''); if (!c.get('Node', h)) fail(`ssh: Could not resolve hostname ${a[0] || ''}: Name or service not known`); if (c.host !== c.cp && h !== c.cp) fail('Nested ssh is not supported, as in the exam: type exit first.'); c.host = h; return `Welcome to Ubuntu 24.04.3 LTS (GNU/Linux 6.8.0-87-generic x86_64)\nroot@${h}:~#`; }
        case 'exit': case 'logout': if (c.host !== c.cp) { c.host = c.cp; return 'logout\nConnection closed.'; } return '(you are on ' + c.cp + ' already)';
        case 'ls': { const flagsLs = a.filter(x => x.startsWith('-')); const dir = c.abs(a.filter(x => !x.startsWith('-'))[0] || '/root').replace(/\/$/, '') || '/'; const names = new Set(); for (const k of c.files.keys()) { if (!k.startsWith(here)) continue; const path = k.slice(here.length); if (path === dir) { names.add(path.split('/').pop()); continue; } if (path.startsWith(dir === '/' ? '/' : dir + '/')) names.add(path.slice(dir === '/' ? 1 : dir.length + 1).split('/')[0]); } if (!names.size && ![...c.files.keys()].some(k => k.startsWith(here + dir))) { if (['/root', '/etc/kubernetes/manifests', '/tmp'].includes(dir)) return ''; fail(`ls: cannot access '${a.filter(x => !x.startsWith('-'))[0]}': No such file or directory`); } void flagsLs; return [...names].sort().join('\n'); }
        case 'cat': { if (!a.length) return input || ''; return a.map(f => { const t = c.files.get(c.fkey(f)); if (t == null) fail(`cat: ${f}: No such file or directory`); return t.replace(/\n$/, ''); }).join('\n'); }
        case 'rm': { a.filter(x => !x.startsWith('-')).forEach(f => { if (!c.files.delete(c.fkey(f))) fail(`rm: cannot remove '${f}': No such file or directory`); }); return ''; }
        case 'mv': case 'cp': { const [src, dst] = a.filter(x => !x.startsWith('-')); if (!src || !dst) fail(cmd + ': missing file operand'); const t = c.files.get(c.fkey(src)); if (t == null) fail(`${cmd}: cannot stat '${src}': No such file or directory`); const isDir = dst.endsWith('/') || [...c.files.keys()].some(k => k.startsWith(here + c.abs(dst) + '/')) || ['/tmp', '/root', '/etc/kubernetes/manifests'].includes(c.abs(dst)); const target = isDir ? c.abs(dst).replace(/\/$/, '') + '/' + src.split('/').pop() : c.abs(dst); c.files.set(here + target, t); if (cmd === 'mv') c.files.delete(c.fkey(src)); return ''; }
        case 'touch': a.forEach(f => { if (!c.files.has(c.fkey(f))) c.files.set(c.fkey(f), ''); }); return '';
        case 'mkdir': return '';
        case 'vi': case 'vim': case 'nano': { const f = a[0]; if (!f) fail(cmd + ': which file?'); if (!c.files.has(c.fkey(f))) c.files.set(c.fkey(f), ''); if (sim && sim.openFile) sim.openFile(c.fkey(f)); return `(${f} is open in the Files panel below the terminal: change it there and press Save)`; }
        case 'systemctl': { const act = a[0], unit = (a[1] || '').replace(/\.service$/, ''), n = c.get('Node', c.host); if (act === 'daemon-reload') return ''; if (!['kubelet', 'containerd'].includes(unit)) fail(`Unit ${a[1] || ''}.service could not be found.`); if (unit === 'containerd') return act === 'status' ? '● containerd.service - containerd container runtime\n     Active: active (running)' : ''; if (act === 'status') return `● kubelet.service - kubelet: The Kubernetes Node Agent\n     Loaded: loaded (/usr/lib/systemd/system/kubelet.service; enabled)\n    Drop-In: /usr/lib/systemd/system/kubelet.service.d\n             └─10-kubeadm.conf\n     Active: ${n.sim.kubelet === 'active' ? 'active (running)' : n.sim.kubelet === 'failed' ? 'activating (auto-restart) (Result: exit-code)' : 'inactive (dead)'}` + (n.sim.kubelet === 'failed' ? '\n    Process: ExecStart=/usr/bin/kubelet (code=exited, status=1/FAILURE)' : ''); if (act === 'stop') { n.sim.kubelet = 'inactive'; return ''; } if (act === 'start' || act === 'restart' || act === 'enable') { const err = c.cfg.kubeletCheck ? c.cfg.kubeletCheck(n, c) : null; if (err) { n.sim.kubelet = 'failed'; n.sim.kubeletErr = err; return ''; } n.sim.kubelet = 'active'; n.sim.kubeletErr = null; return ''; } fail('systemctl: use status | start | stop | restart'); }
        case 'journalctl': { const n = c.get('Node', c.host); const ts = new Date(c.now()).toString().slice(4, 24); if (!a.join(' ').includes('kubelet')) fail('journalctl: try journalctl -u kubelet'); const base = [`${ts} ${c.host} systemd[1]: Started kubelet.service - kubelet: The Kubernetes Node Agent.`, ...n.sim.kubeletLog]; if (n.sim.kubelet === 'failed') base.push(`${ts} ${c.host} kubelet[2104]: E1226 "command failed" err="${n.sim.kubeletErr}"`, `${ts} ${c.host} systemd[1]: kubelet.service: Main process exited, code=exited, status=1/FAILURE`); else if (n.sim.kubelet === 'inactive') base.push(`${ts} ${c.host} systemd[1]: Stopped kubelet.service - kubelet: The Kubernetes Node Agent.`); else base.push(`${ts} ${c.host} kubelet[2104]: I1226 "Successfully registered node" node="${c.host}"`); return base.join('\n'); }
        case 'crictl': { const sub = a[0], pods = c.nodePods(c.host); if (sub === 'ps') { const all = a.includes('-a'); const rows = [['CONTAINER', 'IMAGE', 'CREATED', 'STATE', 'NAME', 'ATTEMPT', 'POD']]; pods.forEach(p => p.spec.containers.forEach((q, i) => { const s = p.status.cs[i]; if (s.state === 'running' || (all && (s.restarts || s.state === 'terminated'))) rows.push([hashStr(p.metadata.uid + i, 13), hashStr(q.image, 13), fmtAge(c.now() - (s.since || c.now())) + ' ago', s.state === 'running' ? 'Running' : 'Exited', q.name, String(s.restarts), p.metadata.name]); })); return K.table(rows); } if (sub === 'pods') return K.table([['POD ID', 'CREATED', 'STATE', 'NAME', 'NAMESPACE', 'ATTEMPT'], ...pods.map(p => [hashStr(p.metadata.uid, 13), fmtAge(c.now() - p.metadata.creationTimestamp) + ' ago', 'Ready', p.metadata.name, p.metadata.namespace, '0'])]); if (sub === 'logs') { const p = pods.find(x => x.spec.containers.some((q, i) => hashStr(x.metadata.uid + i, 13).startsWith(a[1] || '!'))); if (!p) fail(`E1226 "ContainerStatus from runtime service failed" err="rpc error: code = NotFound desc = an error occurred when try to find container \\"${a[1] || ''}\\": not found"`); return podLogs(c, p, 0, {}); } if (sub === 'images') return K.table([['IMAGE', 'TAG', 'IMAGE ID', 'SIZE'], ...[...new Set(pods.flatMap(p => p.spec.containers.map(q => q.image)))].map(im => { const info = imageInfo(im); return [info.repo.includes('/') ? info.repo : 'docker.io/library/' + info.repo, info.tag, hashStr(im, 13), (20 + parseInt(hashStr(im, 4).replace(/\D/g, '') || '9', 10) % 60) + 'MB']; })]); fail('crictl: use ps [-a] | pods | images | logs CONTAINER-ID'); }
        case 'grep': { const flagsG = a.filter(x => /^-[ivcEwn]+$/.test(x)).join(''), pat = a.filter(x => !x.startsWith('-'))[0], file = a.filter(x => !x.startsWith('-'))[1]; if (pat == null) fail('usage: grep PATTERN'); let text = input; if (file) { text = c.files.get(c.fkey(file)); if (text == null) fail(`grep: ${file}: No such file or directory`); } let re; try { re = new RegExp(pat, flagsG.includes('i') ? 'i' : ''); } catch { re = new RegExp(pat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flagsG.includes('i') ? 'i' : ''); } const hit = String(text || '').split('\n').filter(l => re.test(l) !== flagsG.includes('v')); return flagsG.includes('c') ? String(hit.length) : hit.join('\n'); }
        case 'wc': return String(String(input || '').split('\n').filter((l, i, arr) => !(i === arr.length - 1 && l === '')).length);
        case 'head': case 'tail': { const n = a.includes('-n') ? +a[a.indexOf('-n') + 1] : a[0] && /^-\d+$/.test(a[0]) ? +a[0].slice(1) : 10, ls = String(input || '').split('\n'); return (cmd === 'head' ? ls.slice(0, n) : ls.slice(-n)).join('\n'); }
        case 'sort': return String(input || '').split('\n').sort().join('\n');
        case 'awk': { const m = a.join(' ').match(/\{\s*print\s+\$(\d+)\s*\}/); if (!m) fail('awk: only {print $N} is simulated'); return String(input || '').split('\n').map(l => l.trim().split(/\s+/)[+m[1] - 1] || '').join('\n'); }
        case 'base64': { const t = String(input || '').trim(); return a.includes('-d') || a.includes('--decode') ? unb64(t) : b64(t); }
        case 'less': case 'more': case 'yq': case 'jq': if (cmd === 'less' || cmd === 'more') return input || ''; fail(cmd + ': not simulated');
        default: fail(`${cmd}: command not found`);
      }
    };
    const flush = () => { if (stopped) return; let out; try { out = run(seg, pipeIn); } catch (e) { if (e instanceof KubeErr) { outs.push({ text: e.message, err: true }); stopped = true; seg = []; return; } throw e; } seg = []; return out; };
    for (let i = 0; i <= toks.length; i++) {
      const t = toks[i];
      if (t && typeof t === 'object' && t.op === '|') { pipeIn = flush(); if (stopped) break; continue; }
      if (t && typeof t === 'object' && (t.op === '>' || t.op === '>>')) { redirect = { append: t.op === '>>', file: toks[++i] }; continue; }
      if (t === undefined || (typeof t === 'object' && t.op === ';')) {
        const out = flush(); if (stopped) break;
        if (redirect && typeof redirect.file === 'string') { const k = c.fkey(redirect.file); c.files.set(k, (redirect.append ? (c.files.get(k) || '') : '') + (out || '') + (out && !out.endsWith('\n') ? '\n' : '')); if (sim && sim.filesChanged) sim.filesChanged(k); }
        else if (out) outs.push({ text: out });
        redirect = null; pipeIn = null; continue;
      }
      seg.push(t);
    }
    return outs;
  }
  Cluster.prototype.exec = function (line, sim) { return shell(this, line, sim); };
  /* run a command and return plain text (errors included): handy for tests and task checks */
  Cluster.prototype.run = function (line) { return this.exec(line).map(o => o.text).join('\n'); };

  /* ───────────────────────── the visible simulator ───────────────────────── */
  function mount(host, cfg = {}) {
    const h = K.h;
    let c = new Cluster(cfg), timer = null, lastSig = '', showSys = !!cfg.showSystem, fileSel = null;
    const tasks = (cfg.tasks || []).map(t => ({ ...t, done: false }));
    host.classList.add('ks'); host.textContent = '';
    const taskBox = tasks.length ? h('ol', { class: 'space-y-1.5' }) : null;
    const termEl = h('div'), view = h('div', { class: 'min-w-0 space-y-3' }), fileBox = h('div');
    const sim = {
      get cluster() { return c; }, term: null, tasks,
      note(t) { sim.term.print(t, 't-dim'); },
      help: () => 'Commands: kubectl (alias k) get, describe, run, create, apply -f, delete, expose, scale, set image, rollout, label, taint, cordon, drain, logs, exec, top, config.\nAlso: ls, cat, rm, mv, cp, vi FILE (opens the Files panel), ssh NODE, exit, systemctl, journalctl -u kubelet, crictl ps, grep, wc -l, head, tail, clear.\nTry: kubectl run web --image=nginx --dry-run=client -o yaml > web.yaml',
      openFile(k) { fileSel = k; paintFiles(true); },
      filesChanged(k) { fileSel = k; paintFiles(); },
      reset() { c = new Cluster(cfg); tasks.forEach(t => { t.done = false; }); lastSig = ''; sim.term.clear(); if (cfg.intro) sim.term.print(cfg.intro, 't-dim'); prompt(); paint(); paintFiles(); },
      exec: line => sim.term.exec(line),
    };
    const prompt = () => sim.term.setPrompt(c.host + ' $');
    sim.term = K.term(termEl, { prompt: '$', height: cfg.height || '19rem', intro: cfg.intro || 'A simulated cluster. Type kubectl commands (k works too), or help.', label: 'Simulated terminal', run: line => { const outs = c.exec(line, sim); prompt(); c.tick(); paint(); paintFiles(); outs.forEach(o => sim.term.print(o.text, o.err ? 't-err' : '')); } });
    prompt();
    const chips = cfg.chips && cfg.chips.length ? h('div') : null; if (chips) K.chips(chips, sim.term, cfg.chips);
    const tone = st => /^(Running)$/.test(st) ? 'bg-emerald-500' : /^(Completed|Succeeded)$/.test(st) ? 'bg-sky-500' : /^(Pending|ContainerCreating|Terminating)$/.test(st) ? 'bg-amber-400' : 'bg-rose-500';
    const podChip = p => { const st = c.podStatus(p), ready = c.podReady(p); return h('span', { class: 'inline-flex max-w-full items-center gap-1 rounded-md border bg-white px-1.5 py-0.5 font-mono text-[10.5px] leading-4 text-slate-700 motion-safe:animate-pop ' + (st === 'Running' && ready ? 'border-emerald-200' : /Pending|Creating|Terminating/.test(st) ? 'border-amber-300' : st === 'Running' ? 'border-slate-300' : /Completed/.test(st) ? 'border-sky-200' : 'border-rose-300'), title: `${p.metadata.namespace}/${p.metadata.name}: ${st}` }, h('i', { class: 'size-2 shrink-0 rounded-full ' + tone(st) + (st === 'Running' && !ready ? ' opacity-50' : '') + (/Pending|Creating|Terminating|BackOff|Err/.test(st) ? ' motion-safe:animate-blink' : '') }), h('span', { class: 'truncate' }, p.metadata.name), st !== 'Running' ? h('span', { class: 'shrink-0 text-[9.5px] font-semibold text-slate-500' }, st) : null); };
    function paint() {
      const vis = p => showSys || p.metadata.namespace !== 'kube-system';
      const pods = c.list('Pod').filter(vis), nodes = c.list('Node'), deps = c.list('Deployment').filter(vis), svcs = c.list('Service').filter(s => vis(s) && s.metadata.name !== 'kubernetes'), dss = c.list('DaemonSet').filter(vis);
      const sig = JSON.stringify([showSys, c.ctxNs, c.host, nodes.map(n => [n.metadata.name, n.status.ready, n.spec.unschedulable, n.spec.taints, n.sim.kubelet]), pods.map(p => [p.metadata.namespace, p.metadata.name, p.spec.nodeName, c.podStatus(p), c.podReady(p)]), deps.map(d => { const s = c.depStatus(d); return [d.metadata.name, d.spec.replicas, s.ready, s.updated, d.spec.template.spec.containers.map(q => q.image)]; }), svcs.map(s => [s.metadata.name, s.spec.type, s.spec.ports, c.endpoints(s).length]), dss.map(d => d.metadata.name), [...c.kinds && Object.keys(c.kinds)].length, cfg.viewSig ? cfg.viewSig(c) : 0]);
      if (sig !== lastSig) {
        lastSig = sig;
        const nodeCard = n => { const mine = pods.filter(p => p.spec.nodeName === n.metadata.name); return h('div', { class: 'min-w-0 rounded-xl border-2 p-2.5 ' + (n.status.ready ? (n.sim.cp ? 'border-indigo-200 bg-indigo-50/60' : 'border-sky-200 bg-sky-50/60') : 'border-rose-300 bg-rose-50') },
          h('div', { class: 'flex flex-wrap items-center gap-1.5' }, h('span', { class: 'font-mono text-xs font-bold text-slate-900' }, n.metadata.name), n.sim.cp ? h('span', { class: 'rounded bg-indigo-100 px-1.5 text-[10px] font-bold text-indigo-800' }, 'control-plane') : null, h('span', { class: 'rounded px-1.5 text-[10px] font-bold ' + (n.status.ready ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-200 text-rose-900 motion-safe:animate-blink') }, n.status.ready ? 'Ready' : 'NotReady'), n.spec.unschedulable ? h('span', { class: 'rounded bg-amber-100 px-1.5 text-[10px] font-bold text-amber-900' }, 'SchedulingDisabled') : null),
          n.spec.taints.length ? h('div', { class: 'mt-1 flex flex-wrap gap-1' }, n.spec.taints.map(t => h('span', { class: 'rounded bg-white px-1.5 font-mono text-[10px] text-slate-600 ring-1 ring-slate-200', title: 'taint' }, '⛔ ' + t.key.replace('node-role.kubernetes.io/', '') + (t.value != null ? '=' + t.value : '') + ':' + t.effect))) : null,
          h('div', { class: 'mt-2 flex min-h-6 flex-wrap gap-1' }, mine.length ? mine.map(podChip) : h('span', { class: 'text-[11px] text-slate-400' }, showSys ? 'no Pods' : 'no Pods of yours'))); };
        const unplaced = pods.filter(p => !p.spec.nodeName);
        const rows = [];
        deps.forEach(d => { const s = c.depStatus(d); rows.push(h('div', { class: 'flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px]' }, h('span', { class: 'rounded bg-blue-100 px-1.5 font-bold text-blue-800' }, 'deploy'), h('span', { class: 'font-mono font-semibold text-slate-900' }, (d.metadata.namespace !== c.ctxNs ? d.metadata.namespace + '/' : '') + d.metadata.name), h('span', { class: 'font-mono ' + (s.ready === d.spec.replicas ? 'text-emerald-700' : 'text-amber-700') }, `${s.ready}/${d.spec.replicas} ready`), h('span', { class: 'truncate font-mono text-slate-500' }, d.spec.template.spec.containers.map(q => q.image).join(', ')), s.rss.filter(r => r.spec.replicas > 0).length > 1 ? h('span', { class: 'rounded bg-amber-100 px-1.5 font-bold text-amber-900 motion-safe:animate-blink' }, 'rolling out') : null)); });
        dss.forEach(d => rows.push(h('div', { class: 'flex flex-wrap items-center gap-x-2 text-[11.5px]' }, h('span', { class: 'rounded bg-violet-100 px-1.5 font-bold text-violet-800' }, 'ds'), h('span', { class: 'font-mono font-semibold text-slate-900' }, d.metadata.name), h('span', { class: 'font-mono text-slate-500' }, c.owned('Pod', d).filter(p => c.podLive(p)).length + ' Pods, one per node'))));
        svcs.forEach(s => { const n = new Set(c.endpoints(s).map(e => e.ip)).size; rows.push(h('div', { class: 'flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px]' }, h('span', { class: 'rounded bg-teal-100 px-1.5 font-bold text-teal-800' }, 'svc'), h('span', { class: 'font-mono font-semibold text-slate-900' }, (s.metadata.namespace !== c.ctxNs ? s.metadata.namespace + '/' : '') + s.metadata.name), h('span', { class: 'font-mono text-slate-500' }, `${s.spec.type} ${s.spec.clusterIP || ''} ${s.spec.ports.map(p => p.port + (p.nodePort ? ':' + p.nodePort : '') + '→' + p.targetPort).join(',')}`), h('span', { class: 'font-mono ' + (n ? 'text-emerald-700' : 'text-rose-700') }, n ? `→ ${n} endpoint${n > 1 ? 's' : ''}` : '→ no endpoints'))); });
        (cfg.viewRows ? cfg.viewRows(c, h) : []).forEach(r => rows.push(r));
        view.replaceChildren(...[
          h('div', { class: 'flex flex-wrap items-center gap-2' }, h('span', { class: 'lbl' }, 'Cluster, live'), h('span', { class: 'rounded bg-slate-200 px-1.5 font-mono text-[10px] font-semibold text-slate-700' }, 'namespace: ' + c.ctxNs), h('label', { class: 'ml-auto flex cursor-pointer items-center gap-1.5 text-[11px] font-semibold text-slate-600' }, h('input', { type: 'checkbox', checked: showSys, onchange: e => { showSys = e.target.checked; lastSig = ''; paint(); } }), 'show kube-system')),
          h('div', { class: 'grid gap-2 @2xl:grid-cols-2 ' + (nodes.length > 2 ? '@5xl:grid-cols-3' : '') }, nodes.map(nodeCard)),
          unplaced.length ? h('div', { class: 'rounded-xl border-2 border-dashed border-amber-300 bg-amber-50 p-2.5' }, h('p', { class: 'text-[11px] font-bold text-amber-900' }, 'Not on any node yet'), h('div', { class: 'mt-1.5 flex flex-wrap gap-1' }, unplaced.map(podChip))) : null,
          rows.length ? h('div', { class: 'space-y-1 rounded-xl border border-slate-200 bg-white p-2.5' }, rows) : null].filter(Boolean));
      }
      let changed = false;
      tasks.forEach(t => { if (!t.done) { let ok = false; try { ok = !!t.check(c, sim); } catch { ok = false; } if (ok) { t.done = true; changed = true; } } });
      if (taskBox && (changed || !taskBox.children.length)) {
        taskBox.replaceChildren(...tasks.map((t, i) => h('li', { class: 'flex items-start gap-2 text-sm leading-6 ' + (t.done ? 'text-emerald-800' : 'text-slate-700') }, h('span', { class: 'mt-0.5 grid size-5 shrink-0 place-items-center rounded-full text-[11px] font-bold ' + (t.done ? 'bg-emerald-600 text-white motion-safe:animate-pop' : 'bg-slate-200 text-slate-600') }, t.done ? '✓' : String(i + 1)), h('span', { class: 'min-w-0', html: t.text + (t.hint && !t.done ? ` <details class="inline"><summary class="inline cursor-pointer text-xs font-semibold text-blue-700">hint</summary> <code class="font-mono text-xs">${K.esc(t.hint)}</code></details>` : '') }))));
        if (tasks.every(t => t.done)) taskBox.append(h('li', { class: 'verdict ok motion-safe:animate-pop' }, cfg.doneText || 'All tasks done. Press Reset to try it again from memory.'));
      }
    }
    const area = h('textarea', { class: 'inp inp-mono mt-2 h-56 resize-y whitespace-pre', spellcheck: 'false', 'aria-label': 'File contents' });
    const pick = h('select', { class: 'inp inp-mono max-w-xs', 'aria-label': 'File', onchange: () => { fileSel = pick.value; paintFiles(true); } });
    const fileDetails = h('details', { class: 'more' }, h('summary', {}, 'Files on this machine (manifests you create with > file.yaml appear here)'), h('div', { class: 'more-body pt-3' },
      h('div', { class: 'flex flex-wrap items-center gap-2' }, pick, h('button', { type: 'button', class: 'btn btn-sm btn-pri', onclick: () => { if (!fileSel) return; c.files.set(fileSel, area.value.replace(/\t/g, '  ')); sim.term.print('(saved ' + fileSel.split(':')[1] + ')', 't-dim'); if (cfg.onFileSave) cfg.onFileSave(fileSel, area.value, c, sim); c.tick(); paint(); } }, 'Save'),
        h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { const nm = prompt2('File name, for example pod.yaml'); if (!nm) return; fileSel = c.fkey(nm); if (!c.files.has(fileSel)) c.files.set(fileSel, ''); paintFiles(true); } }, 'New file')), area));
    const prompt2 = q => { try { return window.prompt(q); } catch { return null; } };
    let fileSig = '';
    function paintFiles(open) {
      const mine = [...c.files.keys()].filter(k => k.startsWith(c.host + ':')).sort((a, b) => (a.includes('/root/') ? 0 : 1) - (b.includes('/root/') ? 0 : 1) || a.localeCompare(b));
      const sig = mine.join('|') + '#' + c.host;
      if (sig !== fileSig) { fileSig = sig; pick.replaceChildren(...mine.map(k => h('option', { value: k }, k.split(':')[1].replace(/^\/root\//, '~/')))); }
      if (!fileSel || !mine.includes(fileSel)) fileSel = mine.find(k => k.includes(':/root/')) || mine[0] || null;
      if (fileSel) { pick.value = fileSel; if (open || document.activeElement !== area) area.value = c.files.get(fileSel) || ''; } else area.value = '';
      if (open) fileDetails.open = true;
    }
    fileBox.append(fileDetails);
    host.append(...[
      taskBox ? h('div', { class: 'mb-3 rounded-xl border border-violet-200 bg-white p-3' }, h('p', { class: 'lbl mb-2 text-violet-800' }, cfg.tasksTitle || 'Your tasks: each one is checked against the cluster'), taskBox) : null,
      h('div', { class: 'grid gap-3 @4xl:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]' }, h('div', { class: 'min-w-0' }, termEl, chips, h('div', { class: 'mt-2 flex flex-wrap gap-2' }, h('button', { type: 'button', class: 'btn btn-sm', onclick: () => sim.reset() }, '↺ Reset the cluster'), h('button', { type: 'button', class: 'btn btn-sm', onclick: () => sim.term.print(sim.help(), 't-dim') }, '? Commands'))), view),
      cfg.files === false ? null : fileBox].filter(Boolean));
    paint(); paintFiles();
    timer = setInterval(() => { if (!host.isConnected) { clearInterval(timer); return; } if (host.offsetParent === null) return; c.tick(); paint(); }, cfg.tickMs || 600);
    return sim;
  }

  window.K8sSim = { Cluster, mount, IMAGES, imageInfo, fmtAge, hashStr, matchLabels, VERSION };
})();
