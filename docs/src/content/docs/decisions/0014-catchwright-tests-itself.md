---
title: "0014: Catchwright is benchmarked on its own code"
description: Why Catchwright now supports Node's own test runner, and why three of its own past changes are cases in the pinned benchmark.
sidebar:
  label: 0014 Tested on its own code
---

**Status:** accepted, in force since version 0.1.

## Context

Asked to run Catchwright on its own repository, it couldn't: Catchwright's tests are TypeScript
compiled with `tsc` and run with Node's own test runner (`node --test`), and the TypeScript adapter
knew only vitest and jest. Node's runner is common in libraries and command-line tools that keep
their dependencies small, so this was a gap for users too, not only for the self-test.

## Decision

1. The TypeScript adapter recognises Node's own runner from the `test` script (`node --test`,
   `tsx --test`) and runs StrykerJS with its command runner. A project's own `stryker.config.json`
   (for example a `buildCommand` and a `commandRunner`) wins over Catchwright's defaults.
2. Three of Catchwright's own past changes are cases in the pinned benchmark, with the tests a
   fresh agent wrote for them and Catchwright kept. They run with the other cases, in two more jobs.
3. When Catchwright takes a TypeScript test file out of the tree, it also deletes what `tsc`
   compiled from it into `outDir`.
4. The agent's brief gives the project's own `test` command when `.catchwright.json` sets one.

## Reasons

1. The command runner can't tell which test covers a mutant, so every mutant runs the whole
   command. That is slower, but correct, and a project can narrow the command in its own config.
2. A tool that judges tests should be judged the same way on its own code. Running it found two
   bugs (points 3 and 4) that no upstream case had shown, because no upstream case ran compiled
   tests or set its own test command.
3. Set-aside test files must not keep running from a build folder, or the old tests are credited
   with the new tests' catches. Java already had this rule for `target/test-classes`.

## Options set aside

- Teach the TypeScript adapter Node's per-test coverage. StrykerJS has no runner plugin for
  `node --test`, and writing one is a project of its own.
- Self-test on every push. The three cases take about 20 minutes on one machine, so they run with
  the weekly benchmark instead.

## Costs

- A Node-runner project runs its whole test command once per planted bug.
- The benchmark job for the self-test needs the repository's full history (`fetch-depth: 0`).
- The three cases were all written by the same author, and the agent comes from the same model
  family. [The proof](../../proof/#catchwright-on-its-own-code) says so.
