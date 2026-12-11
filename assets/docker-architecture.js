/* Behaviour for the diagrams in docker/docker-architecture.html.
   The diagrams are drawn with Tailwind v4 utilities and all motion is a Tailwind v4 animation
   (animate-nudge, animate-pop, animate-travel …, defined in the page's @theme block).
   This script only moves state: it sets data-on / data-past / data-gone / data-playing attributes,
   and the Tailwind classes react to them. */
(() => {
  'use strict';
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const flag = (element, name, on) => element.toggleAttribute(name, Boolean(on));
  const words = value => (value || '').split(' ').filter(Boolean);

  /* ---------- Step players: any element with data-player ----------
     Steps are the [data-step] items. Each one names the nodes and wires it lights:
     data-nodes="a b"  data-wires="x"  data-gone="c" (nodes that have finished and left). */
  function setUpPlayer(player) {
    const steps = [...player.querySelectorAll('[data-step]')];
    const controls = player.querySelector('[data-controls]');
    if (!steps.length || !controls) return;
    const nodes = [...player.querySelectorAll('[data-node]')];
    const wires = [...player.querySelectorAll('[data-wire]')];
    const back = controls.querySelector('[data-action="back"]');
    const play = controls.querySelector('[data-action="play"]');
    const next = controls.querySelector('[data-action="next"]');
    const status = controls.querySelector('output');
    const cached = player.querySelector('[data-cached]');
    const cacheOption = player.querySelector('[data-cache-option]');
    const interval = Number(player.dataset.interval) || 2600;
    let sequence = steps;
    let position = 0;
    let timer = null;
    let interacted = false;

    function render() {
      const current = sequence[position];
      const on = words(current.dataset.nodes);
      const gone = words(current.dataset.gone);
      const lit = words(current.dataset.wires);
      const past = new Set(sequence.slice(0, position).flatMap(step => words(step.dataset.nodes)));
      const atEnd = position === sequence.length - 1;
      for (const step of steps) {
        flag(step, 'data-on', step === current);
        if (step === current) step.setAttribute('aria-current', 'step');
        else step.removeAttribute('aria-current');
      }
      for (const node of nodes) {
        const id = node.dataset.node;
        flag(node, 'data-on', on.includes(id));
        flag(node, 'data-gone', gone.includes(id));
        flag(node, 'data-past', past.has(id) && !on.includes(id) && !gone.includes(id));
      }
      for (const wire of wires) flag(wire, 'data-on', lit.includes(wire.dataset.wire));
      flag(player, 'data-playing', timer !== null);
      back.disabled = position === 0;
      next.disabled = atEnd;
      play.textContent = timer !== null ? 'Pause' : atEnd ? 'Replay' : 'Play';
      const title = current.querySelector('strong');
      status.value = 'Step ' + (position + 1) + ' of ' + sequence.length + (title ? ' · ' + title.textContent.replace(/\.$/, '') : '');
    }

    function pause() {
      clearInterval(timer);
      timer = null;
    }

    function togglePlay() {
      if (timer !== null) {
        pause();
      } else {
        if (position === sequence.length - 1) position = 0;
        timer = setInterval(() => {
          position += 1;
          if (position === sequence.length - 1) pause();
          render();
        }, interval);
      }
      render();
    }

    function move(delta) {
      interacted = true;
      pause();
      position = Math.max(0, Math.min(sequence.length - 1, position + delta));
      render();
    }

    function resetSequence() {
      pause();
      position = 0;
      const skip = Boolean(cached && cached.checked);
      for (const step of steps) step.hidden = skip && step.hasAttribute('data-skip-cached');
      sequence = steps.filter(step => !step.hidden);
      flag(player, 'data-cached', skip);
      render();
    }

    back.addEventListener('click', () => move(-1));
    next.addEventListener('click', () => move(1));
    play.addEventListener('click', () => {
      interacted = true;
      togglePlay();
    });
    if (cached) cached.addEventListener('change', () => {
      interacted = true;
      resetSequence();
    });
    /* Play once when the figure scrolls into view, unless the reader took over or prefers no motion. */
    new IntersectionObserver(entries => {
      if (entries[0].isIntersecting && !interacted && !motion.matches) {
        interacted = true;
        togglePlay();
      }
    }, { threshold: 0.4 }).observe(player);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && timer !== null) {
        pause();
        render();
      }
    });
    resetSequence();
    flag(player, 'data-ready', true);
    if (cacheOption) cacheOption.hidden = false;
    controls.hidden = false;
  }
  document.querySelectorAll('[data-player]').forEach(setUpPlayer);

  /* ---------- The complete architecture map: the element with data-map ----------
     Each wire is a [data-edge] group whose data-points lists the corners of its path.
     The marker is a span with Tailwind's animate-travel. For every step this script gives it the
     active wire as its offset-path and restarts the animation; when the animation ends,
     the next step begins. Pausing only removes data-playing, which pauses the animation. */
  const root = document.querySelector('[data-map]');
  if (!root) return;
  const find = selector => root.querySelector(selector);
  const scroll = find('[data-scroll]');
  const stage = find('[data-stage]');
  const size = find('[data-size]');
  const cached = find('[data-cached]');
  const speed = find('[data-speed]');
  const play = find('[data-control="play"]');
  const previous = find('[data-control="previous"]');
  const next = find('[data-control="next"]');
  const packet = find('[data-packet]');
  const buttons = [...root.querySelectorAll('[data-workflow]')];
  const nodes = [...root.querySelectorAll('[data-component]')];
  const phases = [...root.querySelectorAll('[data-phase]')];
  const STAGE_WIDTH = 1040;
  const STAGE_HEIGHT = 650;

  const wires = [...root.querySelectorAll('[data-edge]')].map(element => ({
    element,
    path: 'path("M' + words(element.dataset.points).map(pair => pair.replace(',', ' ')).join(' L') + '")'
  }));

  const steps = {
    request: { edge: 'request', nodes: ['cli', 'api'], title: 'Send the command', text: 'The Docker CLI sends a request to the selected host through the Engine API.' },
    api: { edge: 'api', nodes: ['api', 'daemon'], title: 'The daemon receives the request', text: 'dockerd coordinates the operation on this Docker host.' },
    lookup: { edge: 'lookup', nodes: ['daemon', 'images'], title: 'Check the local image store', text: 'With the default pull policy, Docker checks for nginx:alpine locally before contacting the registry.' },
    fetch: { edge: 'pull', nodes: ['registry', 'images'], title: 'Fetch the missing image', text: 'The registry supplies the image manifest and any layers this host still needs. A cached image lets this run skip the registry.' },
    network: { edge: 'network', nodes: ['daemon', 'network'], title: 'Prepare the container', text: 'Docker prepares a writable layer, configures networking and the published port, and applies any requested mounts. This command uses no named volume.' },
    runtime: { edge: 'runtime', nodes: ['daemon', 'containerd'], title: 'Hand the launch to containerd', text: 'The daemon asks containerd to manage the container task and its lifecycle.' },
    shim: { edge: 'shim', nodes: ['containerd', 'runtime'], title: 'Launch through the runtime', text: 'containerd uses a shim and an OCI runtime such as runc. The shim continues supervising the container process after runc exits.' },
    kernel: { edge: 'kernel', nodes: ['runtime', 'kernel'], title: 'Apply isolation and resource settings', text: 'The runtime uses Linux kernel mechanisms, including namespaces and cgroups, to set up the container environment.' },
    start: { edge: 'start', nodes: ['runtime', 'container'], title: 'Nginx is running', text: 'The container process starts. With -d, the CLI returns a container ID. Open 127.0.0.1:8080 to reach Nginx on its published port.' },
    build: { edge: 'build', nodes: ['buildx', 'builder'], title: 'Send a build to BuildKit', text: 'docker build uses Buildx to submit the Dockerfile and build options to BuildKit, which requests the needed source files.' },
    output: { edge: 'output', nodes: ['builder', 'images'], title: 'Produce a local image', text: 'BuildKit executes the Dockerfile, reuses available cache, and exports class-site:1 to the local image store with the default Docker builder.' },
    push: { edge: 'push', nodes: ['images', 'registry'], title: 'Publish the tagged image', text: 'After tagging and authenticating, Docker uploads missing layers and the image manifest to a repository you can publish to. exampleteam is an example account name.' },
    pull: { edge: 'pull', nodes: ['registry', 'images'], title: 'Download the image', text: 'An explicit docker pull contacts the registry to resolve the tag and downloads any layers missing on this host. It makes the image available for later containers.' }
  };
  const workflows = {
    run: { phase: 'run', command: 'docker run -d --name class-web -p 127.0.0.1:8080:80 nginx:alpine', steps: ['request', 'api', 'lookup', 'fetch', 'network', 'runtime', 'shim', 'kernel', 'start'] },
    build: { phase: 'build', command: 'docker build -t class-site:1 .', steps: ['build', 'output'] },
    push: { phase: 'share', command: 'docker tag class-site:1 exampleteam/class-site:1\ndocker push exampleteam/class-site:1', steps: ['request', 'api', 'push'] },
    pull: { phase: 'run', command: 'docker pull nginx:alpine', steps: ['request', 'api', 'pull'] }
  };
  let workflow = 'run';
  let sequence = workflows.run.steps;
  let index = 0;
  let duration = Number(speed.value);
  let playing = false;
  let interacted = false;

  function render() {
    const step = steps[sequence[index]];
    const atEnd = index === sequence.length - 1;
    for (const wire of wires) flag(wire.element, 'data-on', wire.element.dataset.edge === step.edge);
    for (const node of nodes) flag(node, 'data-on', step.nodes.includes(node.dataset.component));
    for (const phase of phases) flag(phase, 'data-on', phase.dataset.phase === workflows[workflow].phase);
    flag(root, 'data-playing', playing);
    find('[data-progress]').textContent = 'Step ' + (index + 1) + ' of ' + sequence.length;
    find('[data-step-title]').textContent = step.title;
    find('[data-step-copy]').textContent = step.text;
    previous.disabled = index === 0;
    next.disabled = atEnd;
    play.textContent = playing ? 'Pause workflow' : atEnd ? 'Replay workflow' : 'Play workflow';
    play.setAttribute('aria-label', play.textContent);
  }

  /* Show the current step and send the marker back to the start of its wire. */
  function showStep() {
    render();
    const wire = wires.find(candidate => candidate.element.dataset.edge === steps[sequence[index]].edge) || wires[0];
    packet.style.offsetPath = wire.path;
    packet.style.animationDuration = duration + 'ms';
    packet.style.animationName = 'none';
    void packet.offsetWidth; // makes the browser forget the finished run, so the animation starts again
    packet.style.animationName = '';
  }

  function pause() {
    playing = false;
    render();
  }

  function start() {
    if (playing) return;
    playing = true;
    if (index === sequence.length - 1) {
      index = 0;
      showStep();
    } else {
      render();
    }
  }

  function reset() {
    playing = false;
    sequence = workflows[workflow].steps.filter(key => !(workflow === 'run' && cached.checked && key === 'fetch'));
    index = 0;
    find('[data-command]').textContent = workflows[workflow].command;
    find('[data-cache-option]').hidden = workflow !== 'run';
    for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.workflow === workflow));
    showStep();
  }

  function move(delta) {
    interacted = true;
    playing = false;
    index = Math.max(0, Math.min(sequence.length - 1, index + delta));
    showStep();
  }

  /* The marker reached the end of its wire: go on to the next step, or stop after the last one. */
  packet.addEventListener('animationend', () => {
    if (!playing) return;
    if (index === sequence.length - 1) {
      pause();
      return;
    }
    index += 1;
    showStep();
  });

  for (const button of buttons) button.addEventListener('click', () => {
    interacted = true;
    workflow = button.dataset.workflow;
    reset();
    if (!motion.matches) start();
  });
  cached.addEventListener('change', () => {
    interacted = true;
    const resume = playing;
    reset();
    if (resume) start();
  });
  speed.addEventListener('change', () => {
    duration = Number(speed.value); // used from the next step on
  });
  play.addEventListener('click', () => {
    interacted = true;
    if (playing) pause();
    else start();
  });
  previous.addEventListener('click', () => move(-1));
  next.addEventListener('click', () => move(1));
  find('[data-control="reset"]').addEventListener('click', () => {
    interacted = true;
    reset();
  });

  /* The map is designed at 1040 x 650 and scaled to the space it gets. Below 760 px it scrolls sideways. */
  let fittedWidth = 0;
  new ResizeObserver(() => requestAnimationFrame(() => {
    const width = Math.max(760, scroll.clientWidth);
    if (width === fittedWidth) return;
    fittedWidth = width;
    const scale = width / STAGE_WIDTH;
    stage.style.transform = 'scale(' + scale + ')';
    size.style.width = width + 'px';
    size.style.height = STAGE_HEIGHT * scale + 'px';
  })).observe(scroll);
  new IntersectionObserver(entries => {
    const visible = entries[0].isIntersecting;
    if (visible && !interacted && !motion.matches) {
      interacted = true;
      start();
    } else if (!visible && playing) {
      pause();
    }
  }, { threshold: 0.15 }).observe(root);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && playing) pause();
  });
  function updateMotion() {
    find('[data-motion-note]').hidden = !motion.matches;
    if (motion.matches && playing) pause();
  }
  motion.addEventListener('change', updateMotion);
  flag(root, 'data-ready', true);
  showStep();
  updateMotion();
})();
