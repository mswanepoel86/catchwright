---
title: "0005: Each changed region is undone as one more planted bug"
description: Why Catchwright also puts each changed region back to its old code and checks that a test fails.
sidebar:
  label: 0005 Undo each change
---

**Status:** accepted, in force since version 0.1.

## Context

A mutation tool plants small bugs on the changed lines. It doesn't ask the plainest question:
would any test fail if the change had never been made? A one-line fix may get no mutants, and the
old tests may catch every mutant on a change while the fix itself goes unchecked.

## Decision

Each changed region, with edits a few lines apart joined into one, is put back to its old code.
The suite runs and the file is restored. The result counts as one more mutant. The code is in
`src/undo.ts`.

- Regions that only touch comments and blank lines are skipped, and so is a TypeScript change to
  types only.
- When a region's old code doesn't build alone, the file's regions are undone together, then the
  whole change.
- At most `undoLimit` regions are undone per language, 20 by default. `--no-undo` or
  `"undo": false` turns the check off.

## Reasons

1. It needs nothing but the project's own test command, so it works the same in every language.
2. On 16 real changes where the mutation tool left nothing to do, it found 37 changed regions no
   old test noticed. The agent's tests caught 27 of them and the authors' tests 22. See
   [the proof](../../proof/#the-change-undone).

## Options set aside

- Rely on the mutation tool alone. Those 16 changes would have ended with "nothing to do".
- Require that every changed line is covered. A line can run in a test that checks nothing about
  it.

## Costs

- One suite run per undone region, up to 20 per language, before and after the agent.
- An undo that never builds is left out of the score.
- A test that only fails to compile without the change counts as catching its undo. That shows the
  test depends on the change, not that it checks every behaviour. In the evidence, 13 of the
  agent's 27 catches were of this kind.
