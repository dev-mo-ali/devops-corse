# Source of ../cka-ckad.html

The course page is generated. Edit the files here, then rebuild:

    python k8s/cka-ckad-src/build.py

- `shell.html`: page frame, shared styles (Tailwind v4 browser build), shared JavaScript, navigation, search, progress.
- `parts/chNN-*.part.html`: one file per chapter, with `<!--@CSS-->`, `<!--@HTML-->` and `<!--@JS-->` sections.
- `../../assets/k8s-sim-engine.js`: the kubectl cluster simulator used by the labs.
- `AUTHORING.md`: how a chapter is written (components, diagrams, simulators, curriculum refs). `EXAMPLE.part.html` shows every building block.
- `FACTS.md`: version and status facts checked against the official documentation (December 2026).

The build reads the curriculum index `../CKA + CKAD — Combined curriculum.md` and reports any entry that no `data-refs` attribute covers.

Tests (Node 24 and Chrome): `node tests/test-engine.js` (simulator), `node tests/t-full.js` (every chapter at 1366 and 390 px), `node tests/t-additions.js` (lessons added after the first build).
