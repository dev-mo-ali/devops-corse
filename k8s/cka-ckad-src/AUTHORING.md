# Writing a chapter part for k8s/cka-ckad.html

Work folder (S): C:\Users\dev\AppData\Local\Temp\claude\s\483174706348\scratchpad\k8s
- S\shell.html        page shell: theme, component CSS, shared JS (window.K), page behaviour. DO NOT EDIT.
- S\build.py          assembles shell + S\parts\*.part.html. DO NOT EDIT.
- S\parts\chNN-name.part.html   one file per chapter. You write ONLY your own file(s).
- S\FACTS.md          facts verified on the web on 2026-12-26. Use them where version or status matters.
- S\cdp-lib.js        headless Chrome helper for testing.
- assets\k8s-sim-engine.js (in the repo)  the kubectl cluster simulator. DO NOT EDIT. Extend it through config hooks.
The source index is the repo file `k8s/CKA + CKAD — Combined curriculum.md`.

## Part file format
```
<!--@CSS-->
      .xx-thing { @apply ...; }          (optional; lands inside @layer components; prefix every class with your chapter short name)
<!--@HTML-->
      <section class="ch" id="ch-xxx" data-num="3" data-title="Scheduling and admission"
               data-src="CKA §3 Scheduling" data-blurb="One sentence for the home page card.">
        <p class="ch-lead">Two or three sentences: what this chapter is about and why it matters.</p>
        <article class="lesson" id="xxx-topic" data-refs="CKA 3.8, CKAD 3.29"> <h3>Title</h3> ... </article>
        ...
      </section>
<!--@JS-->
// plain JavaScript; the build wraps it in an IIFE. Use K.onShow(elementId, fn) so a simulator starts when its chapter opens.
```
The shell adds the chapter header, the table of contents, the kind badge, the ref chips, the Mark done button, the code box
header with a Copy button, stepper controls and tab behaviour. Do not write those yourself.

## Coverage rule (the point of the page)
Every curriculum entry in your group(s) must be covered by a `data-refs` somewhere in your part. `python build.py --only chNN`
prints how many refs your build covers; the final build lists missing ones.
- `data-refs` takes a comma list: `"CKA 5.6, CKAD 3.3"`. A range works inside one section: `"CKA 16.3-16.9"`.
- Concept entry -> a full `<article class="lesson">`.
- "Lab - X" and "Lab Solution - X" entries -> ONE `<article class="lesson" data-kind="lab">` carrying both refs: your own practice
  tasks for a real cluster plus `<details class="sol"><summary>Solution</summary><div class="sol-body">...</div></details>`.
  You have not seen the course's hosted labs. Write original tasks that practise the lesson. Never claim they are the course's labs.
- Demo entries -> a lesson that walks through the commands with expected output (`pre.code.out`).
- Announcement entries (release notes, "A Quick Reminder", "Stay Updated!", "If you like it, Share it!", bonus lecture, inspiration ...)
  -> one `<article class="lesson" data-kind="note">` per chapter that lists them in a small table, each row `<tr data-refs="...">`,
  saying plainly that it is a course notice with no exam content, plus one useful pointer if there is one. Do not invent what the video says.
- An entry that repeats a topic taught in another chapter (for example CKAD 3.29 Taints, taught in ch03) still gets a short lesson
  here: a 4 to 8 sentence recap with the one YAML that matters and a link to the other chapter (`<a href="#ch-sched">`).
  Link to chapter ids only, never to lesson ids of other chapters.
- Entries that differ only by course ("Pods — CKA 2.13 · CKAD 2.4") are one lesson with both refs.
- Mock exams / lightning labs / challenges: original exam-style tasks with hidden solutions (data-kind="exam").

## What a lesson contains (write for students: plain words, short sentences, the problem first)
1. The problem this thing solves, in one or two sentences. 2. How it works: the mechanism, who does what (which component).
3. The manifest, complete and valid, with the important fields explained. 4. The imperative commands (exam speed).
5. How to check it worked, and the typical mistakes with the exact error text or status you would see.
6. `<p class="tip"><strong>Exam tip.</strong> ...</p>` where there is a real one.
Depth over padding: say why, give defaults and limits, name the component. No filler, no repetition of other lessons.
Mark current-state changes with `<div class="new">` (see FACTS.md). If a lesson title names something outdated (Weave, ingress-nginx,
`etcdctl snapshot restore`, Helm 2 vs 3), teach it honestly: what it was, what replaced it, what the exam environment uses now.
State facts you are sure of. Kubernetes shown is v1.38; the exams run v1.37.

## Components (all defined in shell.html)
Text: `<p>`, `<h4>` (sub-heading), `<h5>`, `<ul class="facts">`, `<ol class="steps">`, inline `<code>`, `<kbd>`.
Callouts: `.note` (blue, info), `.warn` (amber, pitfalls), `.tip` (green, exam tip), `.deep` (violet, go deeper), `.new` (rose, changed recently).
Layout: `<div class="cols">` (2 columns when wide), `<div class="cols-3">`, `<div class="card"><h5>..</h5><p>..</p></div>`.
        The content column is a container: use container variants (`@2xl:grid-cols-2`, `@4xl:...`, `max-@2xl:hidden`), NOT `md:`/`lg:`.
        Sizes: @md 28rem, @lg 32rem, @xl 36rem, @2xl 42rem, @3xl 48rem, @4xl 56rem, @5xl 64rem. "Below" is `max-@2xl:`? NO: write `@max-2xl:`.
Code: `<pre class="code yaml" data-title="pod.yaml">`, `<pre class="code sh">`, `<pre class="code out">` (output, no Copy), also json, toml, text, docker, go.
      Plain-text content is coloured automatically (YAML keys and comments; shell comments, a leading `$ ` prompt is dimmed and not copied).
      Escape `<`, `>` and `&` as entities. Start the content right after the opening tag. To highlight yourself use spans
      `.c` comment `.k` key `.o` output `.hl` line highlight `.bad` `.good` (then nothing is auto-coloured).
Tables: `<div class="tbl-wrap"><table class="cmp"><thead><tr><th>..</th></tr></thead><tbody><tr><th>row head</th><td>..</td></tr></tbody></table></div>`.
Collapsible: `<details class="more"><summary>..</summary><div class="more-body">..</div></details>`; solutions use `details.sol` + `.sol-body`.
Tabs: `<div data-tabs><div class="flex flex-wrap gap-1.5"><button data-tab="a">A</button><button data-tab="b">B</button></div><div data-pane="a">..</div><div data-pane="b">..</div></div>`.

## Diagrams: Tailwind boxes, always animated (project rule: Tailwind v4 for diagrams and for their animation)
`<figure class="dg" aria-label="what the diagram shows"><figcaption>Title</figcaption> ...grid/flex of boxes... <p class="dg-note">..</p></figure>`
Primitives: `.bx` box (+ `<small>` second line), `.zone` container, `.lbl` small caps label, `.chip` mono chip, `.num` step number badge,
`.pod` dot (+ `.run .pend .fail .off`), connectors `<span class="wire-h"><i></i></span>` (dot runs left to right; add `back` for right to left),
`<span class="wire-v"><i></i></span>` (dot falls; add `up`), `<span class="dash-h"></span>` (moving dashes).
Colours (put after bx/zone/chip): `c-slate c-blue c-indigo c-sky c-teal c-emerald c-amber c-rose c-violet c-dark`.
Animation utilities: `animate-signal` (pulse passing along; stagger with `ad-2000`, cycle with `adur-12000`), `animate-run`, `animate-drop`,
`animate-rise`, `animate-flow`, `animate-pop`, `animate-blink`, `animate-float`, `animate-shake`, `animate-spin-slow`, `animate-sweep`,
`animate-build-1` ... `animate-build-6` (part appears at its step of an 18 s cycle and stays), `animate-fill`. Always write `motion-safe:animate-...`.
Colour convention used across the page: control plane = indigo, worker nodes = sky, networking = teal, storage = violet,
you / kubectl = slate or dark, healthy = emerald, waiting = amber, broken = rose.
Stepper (a diagram the student steps or plays through; the best tool for "what happens when"):
```
<figure class="dg" data-stepper data-interval="2600" aria-label="...">
  <figcaption>What happens when you run kubectl apply</figcaption>
  <div class="grid gap-3 @2xl:grid-cols-3">
    <div class="bx c-dark" data-on="1">kubectl<small>sends the manifest</small></div>
    <div class="bx c-indigo" data-on="1,2">kube-apiserver</div>     (lit in steps 1 and 2; data-from="3" = lit from step 3 on)
  </div>
  <p data-cap="1"><strong>1.</strong> kubectl sends ...</p>
  <p data-cap="2"><strong>2.</strong> The API server ...</p>
</figure>
```
Give each chapter several animated diagrams (aim for one on every topic that has moving parts), and make them carry real
information: names, ports, paths, numbers. Check them at 390 px: stack with `grid-cols-1 @2xl:grid-cols-...`.

## Simulators
Chrome: `<div class="sim" id="xxx-sim-a"><div class="sim-head"><span class="sim-tag">Simulator</span><h4>Title</h4></div><div class="sim-body"> ... </div></div>`
Controls: `.btn`, `.btn-pri`, `.btn-danger`, `.btn-sm`, `.btn.is-on`, `.inp`, `.inp-mono`, `<label class="field">Name<input class="inp"></label>`,
`.meter > i`, `.verdict.ok|.no|.wait`, `.cmd-chips`.
Put a simulator inside the lesson it belongs to, or in its own `<article class="lesson" data-kind="sim">`.
Two kinds:
(a) Purpose-built visual simulators written in your JS (sliders, toggles, click to test): scheduler filter/score, rollout, HPA maths,
    RBAC can-i, network policy, PV binding, DNS search path, quorum, cron, ... Prefer these for a single idea. Make state visible,
    explain every verdict in words ("node02 rejected: taint env=prod:NoSchedule is not tolerated").
(b) The kubectl cluster simulator: `K.onShow('xxx-sim-a', () => K8sSim.mount(document.getElementById('xxx-host'), cfg));`
    cfg: nodes [{name, role:'control-plane', labels, taints:[{key,value,effect}], unschedulable, cpu:2, memory:'4Gi', kubelet:'inactive', ready}],
         objects [manifest objects or YAML strings created at start], files {'name.yaml': text, 'node01:/abs/path': text},
         intro, chips [commands shown as buttons], tasks [{text (html), hint, check: (c, sim) => bool}], doneText, namespace,
         system (false = no kube-system objects), metrics (true = kubectl top works), showSystem, height.
    Cluster API for checks: c.get(kind, name, ns), c.list(kind, ns), c.podReady(p), c.podStatus(p), c.depStatus(d) -> {ready, updated, total},
         c.endpoints(svc), c.nodePods(nodeName), c.events, c.files (Map 'host:/path' -> text), c.run('kubectl ...') -> text, c.ctxNs.
    Kinds: Pod, Deployment, ReplicaSet, DaemonSet, Service, ConfigMap, Secret, Namespace, Node. Known images: see IMAGES in the engine
         (nginx, httpd, redis, busybox, alpine, mysql, postgres, kodekloud/webapp-color, gcr.io/google-samples/hello-app, ...).
         Any other image name, or a tag containing broken/wrong/typo/doesnotexist/missing/invalid, fails to pull.
         busybox/alpine/ubuntu without a long-running command exit and crash-loop, as in real life. `sleep N` exits after N seconds (N <= 600).
    kubectl verbs: get (-o wide|yaml|json|name|jsonpath|custom-columns, -l, -A, --show-labels, --no-headers, --field-selector), describe,
         run (--dry-run=client -o yaml, --restart, --labels, --env, --port, --command, --rm -it -- cmd), create (namespace, deployment,
         configmap, secret generic, service, -f), apply/replace/delete -f FILE, expose, scale, set image|env|resources, rollout
         (status, history, undo, restart, pause, resume), label, annotate, taint, cordon, uncordon, drain, logs, exec (env, cat
         /etc/resolv.conf, nslookup, wget, curl, nc), top, config set-context --current --namespace, api-resources, cluster-info.
         Shell: `> file`, `| grep`, `| wc -l`, head, tail, ls, cat, rm, mv, cp, vi FILE (opens the Files panel), ssh NODE, exit,
         systemctl status|stop|start|restart kubelet, journalctl -u kubelet, crictl ps|pods|images, export X=..., $X.
    Behaviour modelled: scheduler (taints/tolerations, nodeSelector, required node affinity, cpu/memory requests, cordon), Deployment
         rolling update with maxSurge/maxUnavailable and Recreate, ReplicaSet self-healing and adoption, DaemonSet, static Pods read
         from files in staticPodPath on each node (/etc/kubernetes/manifests on the control plane holds etcd, apiserver,
         controller-manager, scheduler: move a file away and that component really stops), Services/endpoints/DNS names,
         missing ConfigMap/Secret -> CreateContainerConfigError, kubelet stopped -> NotReady -> Pods evicted after ~8 s.
    Hooks to extend it WITHOUT editing the engine: cfg.kinds {Kind: {apiVersion, namespaced, names:[plural, singular, short], out,
         table:{head:[], row:(c,o)=>[]}, validate(o,c,fail), onCreate(o,c), onDelete(o,c), onTick(c), describe(o,c), scalable}},
         cfg.kubectl {verb: ({pos, flags, rest, cluster, sim, fail}) => text | undefined}, cfg.create {word: ({pos, flags, cluster, emit, ns, fail}) => text},
         cfg.commands {name: ({argv, cluster, sim, fail, input}) => text}, cfg.behaviour(pod, container, cluster) -> {exitAfter, exitCode, reason, log:[..], ready:false},
         cfg.netcheck(srcPod, dstPod, port, c) -> false blocks, cfg.kubeletCheck(node, c) -> error string or null, cfg.onTick(c),
         cfg.onFileSave(key, text, c, sim), cfg.viewRows(c, h) -> [elements], cfg.explain(path) -> text, cfg.usage(pod, c) -> {cpu, mem}, cfg.setup(c).
    Give a mounted simulator 3 to 6 `tasks` with checks so it works as a guided lab. Test every check by really running the commands.
Shared JS helpers: K.h(tag, props, ...children) (null children are skipped; el.append/replaceChildren do NOT skip null),
K.$, K.$$, K.esc, K.term(el, {prompt, intro, run(line, api)}), K.chips(el, term, [cmds]), K.yaml(obj), K.parseYaml(text) -> [docs],
K.table(rows), K.sleep(ms), K.store.get/set, K.onShow(idOrEl, fn), K.go(id).
Timers: stop work when hidden (`if (el.offsetParent === null) return;`). No external libraries, no network requests.

## CSS and markup pitfalls (each one has broken a page here before)
- A wrong variant inside `@apply` makes the browser build drop the WHOLE stylesheet. Keep part CSS small and plain; prefer utilities in markup.
- Inside the components layer a later rule wins over an earlier one of equal specificity; utilities in markup always win.
- Classes created at runtime by JS are compiled when they appear; that is fine. Dynamic class names must be complete strings, not concatenated pieces.
- Long unbreakable text inside flex/grid children needs `min-w-0`; wide tables go in `.tbl-wrap`.
- ids must be unique on the whole page: prefix every id and CSS class with your chapter short name (`sched-`, `sec-`, ...).
- Do not use `</script>` inside JS strings. Do not use `md:`/`lg:` for content layout.

## Test before you report (required)
1. `cd S && python build.py --only chNN` -> S\test-chNN.html (your part + home). Check "this build covers N refs" equals the
   number of refs in your group(s), and that there are no DUPLICATE IDS / BAD REFS / REFS NOT IN CURRICULUM lines.
2. Write `S\t-chNN.js` with the Write tool (not a heredoc), using cdp-lib:
   `const { withPage } = require('./cdp-lib.js'); withPage(D + '/test-chNN.html#ch-xxx', { width: 1366, height: 1000 }, async p => { ... })`
   - `p.logs` must contain no EXCEPTION / error lines (the Tailwind "should not be used in production" warning is expected).
   - Confirm the stylesheet compiled: `getComputedStyle(document.querySelector('.lesson')).borderRadius` is not '0px'.
   - Drive each simulator: type commands (`p.type('#host .term-inp', 'kubectl get pods\n')`), click controls, read results with `p.eval`.
   - `await p.size(390, 800)` then `p.pageOverflow()` must be 0 and `p.overflow()` should list nothing serious (2 to 8 px from pulse animations is fine).
   - Take a few screenshots with `p.shot(path, selector)` and LOOK at them (Read the PNG): at least one diagram, one simulator, one phone view.
3. Fix what you find, rebuild, retest. Keep test output short.
Report back (final message, under 200 words): part file path and size, number of lesson blocks / diagrams / simulators, refs covered,
what you tested, anything you could not verify, and any engine or shell problem you hit (do not patch those files).
