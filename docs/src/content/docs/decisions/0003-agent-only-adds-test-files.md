---
title: "0003: The agent may only add test files, and the working tree is checked afterwards"
description: Why every edit the agent makes to existing files is reverted and every new file that isn't a test is removed.
sidebar:
  label: 0003 Only new test files
---

**Status:** accepted, in force since version 0.1.

## Context

A test can pass because the code or an older test was changed to make it pass. Such a test proves
nothing about the change under review. An agent told not to edit files may still do it.

## Decision

Before the agent runs, Catchwright records the state of the working tree from `git status` with a
hash of each changed or untracked file. Afterwards it compares the tree with that record:

- a tracked file the agent changed or deleted is restored from the last commit;
- a new file that the language's adapter doesn't recognise as a test is removed;
- only new test files go on to the other checks.

This is the gate `CW-ADD-ONLY`, enforced in `src/verify.ts`. Files under `.catchwright/` belong to
Catchwright and are not counted.

## Reasons

1. Checking the result holds for every agent, including a command of your own, whatever its
   instructions or tools.
2. When the agent finds what looks like a bug, a fix would turn its tests into tests of its own
   fix. [Decision 0007](../0007-suspected-bugs-need-a-failing-test/) gives the bug a failing test
   instead.
3. Keeping the change to new files makes the review short: you read new tests, not edits spread
   across the project.

## Options set aside

- Rely on the brief's rules alone. The agent can ignore them.
- Let the agent edit tests that the change made stale. The new tests would then pass partly
  because older tests changed, which this gate exists to prevent.

## Costs

- The restore uses the last commit, so uncommitted edits in a file the agent changed are lost.
  Commit before a run.
- An untracked file that existed before and was changed can't be restored. Catchwright warns.
- A helper or fixture file that isn't named as a test is removed, so the agent has to keep helpers
  inside its test files.
