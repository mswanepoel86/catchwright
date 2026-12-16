---
title: Contributing
description: How to build, test and change Catchwright.
---

```sh
npm ci
npm run check   # lint, typecheck, unit tests, coverage gates
```

Every change follows the rules in `AGENTS.md` at the root of the repository. The short version:

- A test is kept only when mutation testing shows it catches something. Catchwright holds its own
  code to the same idea: every behaviour change has a test that fails without it.
- Coverage stays above the gates: 85% lines, 75% branches, 85% functions.
- No credentials, ever: the repository is checked on every push.

To report a vulnerability, see `SECURITY.md`.

## This site

The docs live in `docs/` and are built with [Astro Starlight](https://starlight.astro.build/):

```sh
cd docs
npm ci
npm run dev     # local preview
npm run build   # type check and build to docs/dist
```
