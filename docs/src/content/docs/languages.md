---
title: Languages
description: What each language adapter supports in version 0.1, and its limits.
---

Each adapter was checked against the proof run: on two real merged pull
requests per language, it found the same mutants with the same verdicts.

## TypeScript and JavaScript (StrykerJS)

- Files: `.js .jsx .mjs .cjs .ts .tsx .mts .cts`; runners vitest and jest.
- Package managers: npm, pnpm, Yarn 1, Yarn 2+ (Plug'n'Play and node-modules).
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
- Limits: Stryker must be a dev dependency of the project. Mocha, ava,
  node:test, karma, `.vue` and `.svelte` aren't supported yet. Only the root
  `package.json` is read.

## Python (cosmic-ray)

- pytest projects in `src/` or flat layouts (unittest-style tests work too).
- Uses the project's `.venv` or `venv/`, then an active virtualenv, then `python3`.
- Mutants on changed lines inside type annotations Python never evaluates are skipped.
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
- Limits: Gradle and TestNG aren't supported in 0.1. Builds whose full suite
  needs packaged jars need a `suite` override.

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
- Limits: default features only (override the commands for others). A
  workspace in a subdirectory isn't detected.

## What no language can measure

Mutation tools change operators, conditions, return values and calls. A fix that
only moves an assignment, renames a field or changes which value is passed along
a chain of calls may get no mutants at all. Catchwright then says the change
can't be measured this way, rather than calling it well tested, and the tests
for it need a review by hand.

## Coming next

C#, Kotlin, PHP, Ruby, C and C++, Swift, each with its usual mutation tool
(Stryker.NET, PIT, Infection, mutant, Mull, Muter).
