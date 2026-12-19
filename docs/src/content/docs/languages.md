---
title: Languages
description: What each language adapter supports in version 0.1, and its limits.
---

Catchwright supports five languages in version 0.1. For each one, an adapter knows how the project
names and runs its tests, where new tests go, and how to run the language's usual mutation tool on
the changed lines only. Run `catchwright doctor` to see which adapters find a project in your
repository.

| Language | Build or package tool | Test runner | Mutation tool |
|---|---|---|---|
| [TypeScript and JavaScript](#typescript-and-javascript-strykerjs) | npm, pnpm, Yarn, Bun | vitest, jest, Node's own (`node --test`) | StrykerJS |
| [Python](#python-cosmic-ray) | a virtual environment or `python3` | pytest | cosmic-ray |
| [Java](#java-pit-maven) | Maven | JUnit 4 and 5 | PIT |
| [Go](#go-gremlins) | Go modules | go test | Gremlins |
| [Rust](#rust-cargo-mutants) | Cargo | cargo test, cargo nextest | cargo-mutants |

Each adapter was checked against the first study in [the proof](../proof/): on two real merged
pull requests per language, it found the same mutants with the same verdicts.

An adapter finds a project only from build files at the repository root. A changed file in a
supported language without them is listed in the report as not checked.

## TypeScript and JavaScript (StrykerJS)

- Files: `.js .jsx .mjs .cjs .ts .tsx .mts .cts`; runners vitest, jest and
  Node's own test runner (a `test` script that runs `node --test`, or `tsx --test`).
- With Node's runner, StrykerJS can't tell which test covers which mutant, so
  every mutant runs the whole test command; slower than vitest or jest. A project
  that compiles its tests first (say `tsc` to `dist/`) should tell StrykerJS so in
  its own `stryker.config.json`, which Catchwright keeps:
  `"buildCommand": "tsc -p ."` once, then
  `"commandRunner": { "command": "node --test 'dist/test/**/*.test.js'" }` per
  mutant. Without that, the per-mutant command is the `suite` setting, or
  `npm test`. Set `test` and `suite` in `.catchwright.json` the same way (see
  [Configuration](../configuration/)). Workspaces that use Node's runner run
  from the root.
- When Catchwright takes a test file out of the tree (to run the old tests
  alone, or to drop a file), it also deletes what `tsc` compiled from it into
  the `outDir` of `tsconfig.json`, so a command that runs compiled tests from
  that folder doesn't keep running it.
- Package managers: npm, pnpm, Yarn 1, Yarn 2 and later (Plug'n'Play and node-modules), and
  Bun. Catchwright reads the `packageManager` field first, then the lock file.
- Stryker runs on the changed line ranges plus five lines either side, and
  only mutants that touch a changed line count, so a property added inside a
  multi-line object is covered.
- Stryker runs in place, with a temporary config;
  the files it mutates are restored afterwards, even after a timeout.
- New test files go where the project keeps its tests: next to an existing
  test for the same file, in the nearest `__tests__` folder (tests there need
  no `.test.` in the name), in a top-level `test/` or `tests/` folder, or next
  to the source.
- A mutant that runs only while a module loads (StrykerJS calls it static) can
  be reported as not caught when a test does catch it, because a test file that
  fails to load isn't counted as failing. Catchwright marks these in the brief
  and the report so nobody chases them.
- Workspaces: in a pnpm, npm, Yarn or Bun workspace, Catchwright runs only the
  tests of the packages the change touches, each from its own folder with its
  own runner config, and runs StrykerJS once per package. Packages that need a
  service to test are left out unless the change touches them. Packages that
  depend on a touched package are not tested. New tests for a file go into that
  file's own package. See [Workspaces](../configuration/#workspaces-in-typescript-projects).
- Limits: there must be a `package.json` at the repository root, and StrykerJS
  must be a dev dependency of the project. Mocha, ava, node:test, karma, `.vue`
  and `.svelte` aren't supported yet.

## Python (cosmic-ray)

- pytest projects in `src/` or flat layouts (unittest-style tests work too).
- Uses the project's `.venv` or `venv/`, then an active virtualenv, then `python3`.
- With deferred annotations (`from __future__ import annotations`, or Python
  3.14 and later), mutants in two kinds of annotation are skipped, because
  they stay strings no test sees: the parameters and return of a function with
  no decorators, and annotated variables inside a function body. Annotations in
  a class body, at module level, or on a decorated function are mutated, since
  pydantic, dataclasses, FastAPI and the like read them at run time.
- A mutant that stops the tests from loading (an import that breaks, a file
  that no longer parses) isn't counted as caught; it is left out as an error.
- Limits: each mutant runs the suite (stopping at the first failure), which is
  slow on large suites. Poetry or conda environments must be activated.

## Java (PIT, Maven)

- Maven projects, single or multi-module, JUnit 4 and 5; uses `./mvnw` when present.
- A small PIT plugin restricts mutation to the changed lines. PIT runs its
  `STRONGER` mutator group, which also plants "this condition always passes":
  the default group misses a fix's guard being undone.
- PIT runs every test in the module, using its per-test coverage to pick the
  tests that reach each mutant, so integration tests in another package
  (`org.acme.integration`) count.
- Test classes whose names end in `IT` are skipped by PIT, as surefire skips
  them, so a new test must not be named that way: it could never catch a
  planted bug. A new test file that runs no test (no class matched, or every
  test skipped) counts as failing.
- Limits: Gradle and TestNG aren't supported in 0.1. A build whose full suite
  needs packaged jars needs a `suite` entry in `.catchwright.json`.

## Go (Gremlins)

- Modules at the root, nested modules and `go.work` workspaces.
- Coverage is collected with `go test -coverprofile`, then only mutants on
  changed lines run.
- Changes in subpackages (`middleware/compress.go`) are matched by their
  module path, which Gremlins only gives in each mutant's id.
- Limits: build tags go through `GOFLAGS`. A package whose only tests live in
  another package shows its mutants as not covered.

## Rust (cargo-mutants)

- Cargo packages and workspaces with `Cargo.toml` at the root; `cargo test`, or
  `cargo nextest` when configured.
- Crates with `autotests = false` (new files in `tests/` aren't discovered):
  Catchwright registers new test files in `Cargo.toml` for the run and removes
  the entry afterwards. To keep such tests in CI, add the `[[test]]` entries
  yourself; the report reminds you.
- Doctests count when measuring what the existing tests catch, so a change
  whose examples already guard it isn't sent to the agent. They are skipped in
  the suite check, which new test files can't affect, and under `cargo nextest`,
  which can't run them.
- Packages are selected as `name@version`, so a lock file that also holds a
  registry copy of the same crate doesn't make the command ambiguous.
- Limits: default features only. Set the commands in `.catchwright.json` to
  test other features. A workspace in a subdirectory isn't found.

## What no language can measure

Mutation tools change operators, conditions, return values and calls. A fix that
only moves an assignment, renames a field or changes which value is passed along
a chain of calls may get no mutants at all. Catchwright then says the change
can't be measured this way, rather than calling it well tested, and the tests
for it need a review by hand.

## Planned

These languages are planned, each with its usual mutation tool. None of them works in 0.1.

| Language | Mutation tool |
|---|---|
| C# | Stryker.NET |
| Kotlin | PIT |
| PHP | Infection |
| Ruby | mutant |
| C and C++ | Mull |
| Swift | Muter |
