---
title: "0008: The mutants that decide the score run again, and any that flip are left out"
description: Why Catchwright reruns the mutants new tests are credited with, and drops those whose result changes.
sidebar:
  label: 0008 Recheck deciding mutants
---

**Status:** accepted, in force since version 0.1.

## Context

A flaky test or a machine that is slow for a moment can make the same mutant caught on one run and
missed on the next. Noise is rare, but when it happens it lands on the results that decide what
the new tests are credited with.

## Decision

After the new tests are added, Catchwright runs again only the mutants they are credited with: the
ones the existing tests missed and the new run caught. It reruns just their lines, `rechecks`
times (1 by default). A mutant whose result changes is marked unsteady and left out of the score.
A mutant the existing tests caught before and miss afterwards is marked unsteady without a rerun,
because the same old tests already disagree with themselves. The code is in `src/steady.ts`.

## Reasons

1. Five changes scored three times each with nothing changed: one showed a result that moved. On
   that change, a baseline taken on the odd run made the new tests look as if they lost a mutant in
   4 of 4 runs. With rechecks, 0 of 4. See [the proof](../../proof/#steadier-scores).
2. Rerunning only the lines involved is cheap: about 9 seconds against three minutes for a full
   run on that change.

## Options set aside

- Rerun every mutant. The cost would be a full mutation run each time.
- Rerun timeouts. Most timeouts are real hangs, and each rerun would wait out the whole limit
  again.

## Costs

- One more short mutation run when the new tests catch something.
- The baseline is not rerun, so a mutant the existing tests caught there by chance is never shown
  to the agent.
- A result that flips rarely can agree with itself on a recheck. Rechecks guard against a rare
  failure. They don't make a flaky suite steady.
