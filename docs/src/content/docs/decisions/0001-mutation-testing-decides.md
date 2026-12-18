---
title: "0001: Mutation testing on the changed lines decides which tests stay"
description: Why a new test is kept only when it catches a planted bug the existing tests miss.
sidebar:
  label: 0001 Mutation testing decides
---

**Status:** accepted, in force since version 0.1.

## Context

An agent can write many tests quickly, and most of them pass. A passing test says little: a test
that asserts nothing passes too. Catchwright needs a judge that doesn't depend on the agent's own
account of its work.

## Decision

A new test file is kept only when the new files together catch at least one mutant on the changed
lines that the existing tests missed. This is the gate `CW-EARNS`, enforced in `src/verify.ts`.
Only the changed lines are mutated, with each language's usual mutation tool.

A mutant that makes a test time out counts as caught. A mutant that doesn't build, or whose result
changes when run again, is left out of the score.

## Reasons

1. A mutant is a concrete, small bug on a line the change touched. A test that fails when it is
   planted has shown that it guards that line.
2. Coverage shows that a line ran. It doesn't show that any test would notice if the line were
   wrong.
3. Mutating only the changed lines keeps a run to minutes on a project where a full mutation run
   takes hours.
4. Each language's own mutation tool is used, so you can reproduce a result without Catchwright.
5. In the first fresh runs, the agent wrote 16 passing tests for an es-toolkit change that caught
   nothing the old tests missed, and the file was dropped. Without this gate it would have been
   kept. See [the proof](../../proof/#version-01-on-fresh-changes).

## Options set aside

- Keep every new test that passes. A test with no assertions would pass this bar.
- Require a line or branch coverage level. Coverage can be reached by tests that check nothing.
- Let the agent, or a second agent, judge the tests. Its verdict is another claim, not a
  measurement.
- Mutate the whole project. The result would be the same for the change and take far longer.

## Costs

- At least two mutation runs per round, before and after the agent.
- A change that gives the mutation tool nothing to change can't be measured. Catchwright says so
  instead of calling it well tested.
- Equivalent mutants can't be caught by any test, so a perfect score is not always reachable.
- A kept test notices when the code changes. Whether it expects the right behaviour is still for a
  reviewer to judge.
