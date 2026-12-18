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
  network calls itself, and there is no account. The agent does send your code to its own
  provider.
- It doesn't keep changes to your code or your existing tests. The agent is told to only add
  test files, and edits it makes to files git tracks are put back. A stale test stays stale, and
  a bug stays in the code until you fix it.
- It isn't a sandbox. See [Trust and safety](#trust-and-safety) below.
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
- `--root` must be the repository's top level. A subdirectory is refused with the path to pass
  instead.
- In a TypeScript workspace, only the packages the change touches are tested. Packages that depend
  on them are not, so a break that only shows up downstream is left to your CI. Set
  `languages.typescript.suite` to widen the check.
- When the agent edits a tracked file, Catchwright restores it from the last commit. Commit your
  change before a run, or you can lose uncommitted edits in that file. An untracked file the agent
  changes can't be restored at all, and changes to ignored files or files outside the repository
  aren't seen.
- While it measures, Catchwright changes some files in place: a planted bug in a source file, or a
  test file moved aside. A run that is stopped (Ctrl-C, a kill, a hang-up or a crash) puts them back
  before it exits. A run killed outright (`SIGKILL`, or the power goes) can't, so every command but
  `doctor` refuses to start until you run `catchwright restore`.
- Without `--head`, the change is every difference between the base commit and your working tree.
  If the base branch has moved on since you branched, its new commits count as part of your
  change. Use the merge base as `--base` in that case.
- With `--head`, the tests still run in your working tree, so check out that commit first.

### Trust and safety

Catchwright is for code you trust. It is not a sandbox. Run it on a disposable checkout or clone,
ideally in a container or a CI runner with no secrets in the environment and no privileged tokens.

- The agent (Claude Code or GitHub Copilot CLI) runs with a shell and can write anywhere you can,
  because it has to run tests.
- For those two agents, Catchwright denies a short list of command prefixes: `git`, `curl`,
  `wget`, `ssh`, `scp`, `npm publish` and `gh`. That is a denylist, not a sandbox: any other
  program still runs. A command of your own gets no limits.
- Every program Catchwright starts inherits its full environment, so a secret in a CI job's
  environment reaches the agent's shell.
- Your project's own build, tests and mutation tool run as you. Code in the change runs too.
- The agent sends your code, the diff and the brief to its own provider.
- The check after the agent covers only files git sees: tracked files and untracked files that
  aren't ignored. It doesn't see ignored files, files outside the repository or network use.
- The brief tells the agent to treat the issue, the diff and the code as data. A change that
  contains instructions aimed at the agent can still influence it. Only new test files that pass
  every gate are kept, but anything the agent did outside the files git sees is not undone.
- A project's own `gate` clauses are shown to the agent as enforced, but only Catchwright's four
  gates are checked in code.
- On Windows a stop ends only the program Catchwright started, not the ones it started in turn,
  and `kill` sends no signal Catchwright can act on. Use Ctrl-C, or run it on Linux or macOS.
- A comment line starting with `* ` is skipped as comment, so a changed continuation line that
  starts with a multiplication (`    * height`) isn't undone on its own.
- Used as a library, Catchwright handles Ctrl-C and kill signals itself only while it has files
  changed in place; the rest of the time your program's own handling applies.

### Cost and speed

- Every run executes your suite, your mutation tool and at least one agent session. On a large
  suite, Python runs are slow, because cosmic-ray runs the suite for each mutant.
- A flaky test can still pass 10 runs in a row, and a rare flaky result can agree with itself on
  a recheck.
- `timeoutMinutes` limits each test or tool run, not the whole run. Extra rounds, rechecks, undone
  changes and `--prune` each add runs, so a slow suite can make one run take hours. There is no
  overall budget in 0.1.

## Planned

These are planned and not available in 0.1:

- More languages: C#, Kotlin, PHP, Ruby, C and C++, and Swift. See [Languages](../languages/#planned).
- Support for Gradle and TestNG in Java, and for Mocha, ava, node:test and karma in JavaScript.
- Running Catchwright on every pull request from a GitHub Action, as a paid feature. The command
  line tool will stay fully usable without it. See [Licensing](../licensing/). Until then,
  [Run in CI](../run-in-ci/) gives a workflow job you can copy.
- A package on npm. For now, install from a clone, as [Getting started](../getting-started/)
  shows.
- Failing a CI job on missed mutants. Every command exits 0 when it finishes, whatever it kept.
