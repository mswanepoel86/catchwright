---
title: Overview
description: What Catchwright does, who it is for, what a run costs, and when to use something else.
---

Catchwright adds tests to a code change and keeps only the tests that catch bugs. A coding agent
you already have writes the tests: Claude Code, GitHub Copilot CLI or a command of your own. A
mutation-testing tool then plants small bugs on the lines the change touched. A new test file is
kept only if it catches bugs that the existing tests let through.

## Who it is for

Catchwright suits a team that:

- reviews changes in a git repository written in TypeScript or JavaScript, Python, Java with
  Maven, Go or Rust;
- already has a passing test suite and a test runner Catchwright supports (see
  [Languages](../languages/));
- uses a coding agent and wants its tests checked by something other than the agent.

It writes unit tests by default, and integration tests through a real database, HTTP server, file
system or child process with `--kind integration`. It doesn't write end-to-end or browser tests.

## What a run does

1. It reads the lines your branch changed and checks that your full suite passes.
2. It runs the mutation tool on those lines and undoes each changed region once, to find the
   planted bugs your tests miss.
3. It writes a brief for the agent and runs the agent.
4. It checks every file the agent touched. Edits to existing files are put back and new files
   that aren't tests are removed. Each new test file must pass 10 runs in a row, the whole suite
   must still pass, and the new tests together must catch at least one planted bug the old ones
   missed.
5. It writes a report: the score on the changed lines before and after, the files kept and
   dropped with reasons, the bugs that still get through, and any real bug the agent suspects,
   each with a test that fails.

[How it works](../how-it-works/) explains each step.

## What a run costs

| Cost | What drives it |
|---|---|
| Agent usage | One agent run per round (one round by default), one more for the challenge round when the agent claims a mutant can't be caught, and one for a bug hunt when nothing survives. In the first study each pull request took 150k to 230k tokens. |
| Machine time | Your full suite runs at the start, and once more when the agent added tests. The mutation tool runs on the changed lines before and after. Each new test file runs 10 times. Each changed region is undone and the suite run again, up to 20 regions per language. |
| Wall time | In the first study, 3 to 10 minutes per pull request. A slow suite or a large change takes longer. |
| Your time | You read the kept tests, any suspected bugs, and the mutants the agent called equivalent, then commit what you want. |

The [configuration](../configuration/) page shows which settings lower each cost.

## What you get back

- New test files in your working tree, each of which passed 10 runs in a row. Catchwright never
  commits them.
- `report.md` and `report.json` in `.catchwright/runs/<time>/`, with copies of every kept,
  dropped and suspected-bug test. See [Report and run files](../run-directory/).

## When to use something else

- Your change has no passing test suite yet. Catchwright stops when the suite fails before any
  change.
- Your language, build tool or test runner isn't supported in 0.1, for example Gradle, Mocha or
  C#.
- You need end-to-end or UI tests.
- The change only moves values around (a rename, a reordered call) and the mutation tool makes no
  mutants for it. Catchwright then says it can't measure the change.

[Limits](../limits/) lists every known limit.

## Evidence

On 28 merged pull requests across five languages, the agent's kept tests caught 398 of 440
planted bugs. The authors' own tests caught 363. The agent did at least as well as the authors on
every one. [The proof](../proof/) gives the method, all later studies and their limits.
