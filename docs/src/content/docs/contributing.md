---
title: Contributing
description: Build and test Catchwright, change its docs, and record a design decision.
---

This page is for people and coding agents who change Catchwright itself. To use Catchwright on
your own project, start with [Getting started](../getting-started/).

The rules every change follows are in `AGENTS.md` at the root of the repository. The short
version:

- A test is kept only when mutation testing shows it catches something. Catchwright holds its own
  code to the same idea: every behaviour change has a test that fails without it.
- Coverage stays above the gates: 85% of lines, 75% of branches and 85% of functions.
- No credentials, ever. Every commit is scanned.

To report a vulnerability, follow `SECURITY.md`. Don't open a public issue for it.

## Build and test a change

You need Node.js 22 or newer to develop Catchwright. From the repository root:

```sh
npm ci
npm run check
```

`npm run check` runs ESLint, the workflow check, the TypeScript build and the unit tests with
their coverage gates. It must pass before every commit, and CI runs it on every push. The unit
tests need no language toolchains: adapters are tested against recorded tool output and small
stand-in tools.

## Run the benchmark

The pinned benchmark scores eight past changes, one per language plus three of Catchwright's own,
with the real mutation tools,
and fails when any count differs from `bench/cases.json`. Run it before you push a change to
`src/`, because CI runs it only weekly and on demand.

You need the toolchains and mutation tools for the cases you run: Go 1.24 with gremlins 0.9.0,
Rust 1.97 with cargo-mutants 27.1.0, pnpm through corepack, Java 21 with Maven, and Python 3.13.
`.github/workflows/bench.yml` installs exactly these.

```sh
npm run bench                              # every case, about 20 minutes
npm run bench -- --case go-chi,java-jsoup  # some of them
```

The checkouts go in `.bench/` and are reused, so a second run skips the downloads. When a count
changes, the benchmark prints the case, what kind of change it is (a lost catch, a new catch, or a
different set of mutants) and each mutant with its status. If you meant the change, record the new
counts and say why in the commit:

```sh
npm run bench -- --update
```

To run it in CI before the weekly run, start the `bench` workflow from the Actions tab.

## Change the docs

The docs are an [Astro Starlight](https://starlight.astro.build/) site in `docs/`. Pages are
Markdown files in `docs/src/content/docs/`, and the sidebar is in `docs/astro.config.mjs`. The
site needs Node.js 22.23.4 or newer.

```sh
cd docs
npm ci
npm run dev     # preview at http://localhost:4321/catchwright/
npm run build   # check and build to docs/dist
```

`npm run build` fails when:

- `astro check` finds an error or a warning;
- the [CLI reference](../cli/) misses an option from `src/cli.ts`, or the
  [configuration reference](../configuration/) misses a key from `src/config.ts`;
- a table or total on [the proof](../proof/), or the evidence paragraph in `README.md`, differs
  from what `docs/src/data/proof.json` and `bench/cases.json` give;
- a `yaml` or `json` example on any page doesn't parse;
- a link between pages, or to a heading on a page, doesn't resolve.

### Change a number in the proof

The figures on [the proof](../proof/) are typed once, in `docs/src/data/proof.json`. The tables,
their totals and the sentences that quote them sit between markers such as
`<!-- proof:integration -->` and `<!-- /proof:integration -->`, in `proof.md` and `README.md`.
Don't edit inside the markers. Change the data, then rewrite them from the repository root:

```sh
node scripts/proof-tables.mjs           # rewrite the marked blocks
node scripts/proof-tables.mjs --check   # what the docs build runs
```

The pinned benchmark's counts come from `bench/cases.json`, so `npm run bench -- --update` is
followed by `node scripts/proof-tables.mjs`.

### Pick the page type

Each page answers one kind of question. Put new material on a page of the matching type.

| Type | Reader's question | Include |
|---|---|---|
| Tutorial | How do I get a first result? | A starting state, numbered steps, the output to expect, and what success looks like. |
| Guide | How do I finish this task? | What you need, the steps in order, how to check it worked, and what to do if it fails. |
| Reference | What does this command, key or file do? | Every input, its default and the errors, checked against the code. |
| Explanation | Why does it work this way? | A concrete example, the reasoning, and the evidence or decision record behind it. |

### Write plainly

- Start each page with what the reader gets from it, in one or two sentences.
- Use short sentences in the active voice. Name what acts: "`verify` drops the file", not "the
  file is dropped".
- Address the reader as "you". Use sentence case for headings.
- Don't use dashes as punctuation in prose. Use a full stop, a comma or a colon.
- Leave out marketing words and filler, such as "powerful", "seamless" or "simply".
- Say what a thing does and what it costs: time, agent runs or test runs.
- State a limit where the reader meets it, and add it to [Limits](../limits/).
- Separate commands from their output, and tag every code block with its language. Label example
  output as an example.
- Use relative links, such as `../cli/`, because the site is served under `/catchwright/`.

### Check every fact against the code

The source is the truth. Before you document a command, option, key, default or message, find it
in `src/`. When a change alters behaviour, update the reference page in the same pull request.

## Record a design decision

When a change makes or reverses a design choice, add a record in `docs/src/content/docs/decisions/`
in the same pull request. [Decision records](../decisions/) explains the format.

## Commits

Write a short subject in the imperative, such as
`verify: keep the file when the test command is refused`, and a body that says why. Keep one
concern per pull request.
