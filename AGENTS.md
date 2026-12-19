# Working on Catchwright

Instructions for anyone changing this repository, people and coding agents
(GitHub Copilot, Claude) alike. This file is the one source; don't add a second.

## What it is

Catchwright has an agent write unit or integration tests for a change, and
mutation testing on the changed lines decides which tests are kept. The README
explains the commands; the docs site in `docs/` explains the rest.

## Commands

```sh
npm ci            # install from the lockfile
npm run check     # lint, workflow check, build, unit tests, coverage gates
npm run bench     # the pinned benchmark: real mutation tools on eight past changes
```

`npm run check` must pass before every commit, and CI runs it on every push. Run
`npm run bench` before pushing a change to `src/`: CI runs it only weekly and on
demand. A count that moves fails it; record a change you meant with
`npm run bench -- --update` and say why in the commit.

## Layout

- `src/` one module per concern: `git`, `plan` (prepare), `verify`, `run`,
  `agents`, `prompt`, `standards`, `score`, `report`, `config`, `cli`, and
  `adapters/` with one file per language.
- `standards/tests.yaml` the clauses the agent is briefed with. The four `gate`
  clauses are enforced in `verify.ts`; change both together.
- `test/` unit tests. They need no language toolchains: adapters are tested
  against recorded tool output and small stand-in tools.
- `docs/` the Astro Starlight site, published to GitHub Pages by
  `.github/workflows/docs.yml` once the repository is public. Design decisions
  are recorded in `docs/src/content/docs/decisions/`.

## Rules

1. **A test is kept only if it earns its place.** Never weaken a gate in
   `verify.ts` to keep more tests.
2. **Every behaviour change has a test** that fails without it.
3. **Coverage stays above the gates** in `package.json` (85% lines, 75%
   branches, 85% functions). Don't lower a gate to pass; add the test.
4. **Keep functions small.** ESLint fails a function above complexity 20 or
   nesting deeper than 4. Split it into named steps instead of raising the limit.
5. **No `any`.** Type data from JSON with an interface and a cast at the edge.
6. **Adapters stay safe.** They never edit a project's files except the ones
   they restore in a `finally` block, and they run every command as an
   argument list, never through a shell. The agent backends must never be
   given `git`, network or publish tools.
7. **Pin GitHub Actions to a full commit SHA** with the tag in a comment, and
   give each job a `timeout-minutes`.
8. **Clean-room only.** Don't copy code, specs, data or ideas from any
   employer's or client's private systems into this repository.
9. **No credentials, ever.** This repository is meant to go public. Never
   commit a token, key, password or `.env` file, not even in a test or a
   comment. Copilot and other AI tools sign in through GitHub, and workflows
   use only the short-lived `GITHUB_TOKEN`. The one exception is
   `agent-path.yml`, started by hand only, which gives one agent key
   (`ANTHROPIC_API_KEY` or `COPILOT_GITHUB_TOKEN`) to the one step that runs
   the agent. Three gates enforce it: the
   `secrets` workflow scans every commit with gitleaks, `npm run lint` runs
   `scripts/check-workflows.mjs`, and the `.githooks/pre-commit` hook (set up
   by `npm install`) blocks a commit that adds one.

## Docs

10. **The code is the truth.** Check every command, option, key, default and
    message you document against `src/`. A change that alters behaviour
    updates the docs in the same pull request.
11. **Keep the reference in step.** `cd docs && npm run build` fails when the
    CLI or configuration reference misses an option or key, shows a wrong
    default, or has a broken link. Fix the page; don't loosen the check.
12. **Record design choices.** A change that makes or reverses a design choice
    adds a record under `docs/src/content/docs/decisions/`.
13. **Write plainly.** Short sentences, active voice, no dashes as punctuation,
    no marketing words. Say what a thing does and what it costs. The
    contributing page in the docs has the full guide.

## Commits

Short imperative subject (`verify: keep the file when the test command is
refused`), a body that says why. One concern per pull request.
