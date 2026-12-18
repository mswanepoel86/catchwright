---
title: Limits and non-goals
description: What Catchwright doesn't try to do, what version 0.1 can't do yet, and what is planned.
---

This page collects every known limit in one place, so you can decide before a run whether
Catchwright fits your change. Language limits are listed in more detail on
[Languages](../languages/).

## What Catchwright doesn't try to do

- It doesn't write end-to-end or browser tests. It writes unit tests, or integration tests
  across a real boundary on the same machine. Lower-level tests are the cheaper place to catch a
  bug.
- It doesn't call a model or run a service. It drives an agent you already have and makes no
  network calls itself. There is no account and nothing is uploaded.
- It doesn't change your code or your existing tests. The agent may only add test files. A
  stale test stays stale, and a bug stays in the code until you fix it.
- It doesn't commit, push or open pull requests. Kept tests are left in your working tree for
  you to review.
- It doesn't report bugs anywhere. A suspected bug goes into your report with its failing test.
  What happens next is your decision.
- It doesn't prove a test is right. Mutation testing shows that a test notices when the code
  changes. Whether the test expects the right behaviour is for you to judge.

## Limits in version 0.1

### What it can measure

- A change that only moves a value, renames a field or reorders calls may give the mutation tool
  nothing to change. Catchwright then says it can't measure the change, and the tests for it need a
  review by hand.
- An equivalent mutant can't be caught by any test. The agent says which mutants it thinks are
  equivalent, a second agent tries to catch them, and you read the rest. The claims are never
  proved.
- Code this machine never compiles, such as a Windows-only file on Linux, survives every check.
- At most 20 changed regions per language are undone (`undoLimit`).
- With `--calls`, at most 12 calls per language are broken (`callLimit`). Calls are found by reading the code, not
  by a compiler, so a call written in an unusual way can be missed, and a swap that the compiler
  rejects is left out of the score.
- The brief lists at most 60 surviving mutants and cuts the diff at 60,000 characters and the
  issue at 12,000.

### How it uses your repository

- The project's full suite must pass before the change is measured.
- Catchwright needs the language's build files at the repository root. A Rust workspace or a
  TypeScript project in a subdirectory isn't found.
- In a TypeScript workspace, only the packages the change touches are tested. Packages that depend
  on them are not, so a break that only shows up downstream is left to your CI. Set
  `languages.typescript.suite` to widen the check.
- When the agent edits a tracked file, Catchwright restores it from the last commit. Commit your
  change before a run, or you can lose uncommitted edits in that file. An untracked file the agent
  changes can't be restored at all.
- Without `--head`, the change is every difference between the base commit and your working tree.
  If the base branch has moved on since you branched, its new commits count as part of your
  change. Use the merge base as `--base` in that case.
- With `--head`, the tests still run in your working tree, so check out that commit first.

### Trust and safety

- The agent runs with file edits and a shell, because it has to run tests. `git`, network tools
  and publishing commands are denied for Claude Code and GitHub Copilot CLI. A command of your own
  gets no such limits. Run Catchwright where a shell for the agent is acceptable, such as a
  container or a CI job.
- The brief tells the agent to treat the issue, the diff and the code as data. A change that
  contains instructions aimed at the agent can still influence it. The checks afterwards limit
  what survives: only new test files that pass every gate are kept.
- A project's own `gate` clauses are shown to the agent as enforced, but only Catchwright's four
  gates are checked in code.

### Cost and speed

- Every run executes your suite, your mutation tool and at least one agent session. On a large
  suite, Python runs are slow, because cosmic-ray runs the suite for each mutant.
- A flaky test can still pass 10 runs in a row, and a rare flaky result can agree with itself on
  a recheck.

## Planned

These are planned and not available in 0.1:

- More languages: C#, Kotlin, PHP, Ruby, C and C++, and Swift. See [Languages](../languages/#planned).
- Support for Gradle and TestNG in Java, and for Mocha, ava, node:test and karma in JavaScript.
- Running Catchwright on every pull request from a GitHub Action, as a paid feature. The command
  line tool will stay fully usable without it. See [Licensing](../licensing/).
