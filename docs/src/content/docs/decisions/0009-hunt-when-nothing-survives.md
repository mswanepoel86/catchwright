---
title: "0009: When the tests already catch everything, the agent hunts for real bugs"
description: Why a change with a perfect mutation score still gets one agent run, briefed to look for bugs.
sidebar:
  label: 0009 Hunt when nothing survives
---

**Status:** accepted, in force since version 0.1.

## Context

When the existing tests catch every mutant on the changed lines, and every undone region too,
mutation testing has nothing left to ask for. That shows the tests run every changed line. It
doesn't show the change is right.

## Decision

In that case `run` briefs the agent differently: read the change against the issue and its
callers, try doubtful cases by running them, and keep a failing test for each bug it can show
([decision 0007](../0007-suspected-bugs-need-a-failing-test/)). Finding nothing is a fine answer.
Other test files can't catch anything new, so they are dropped. Only the first round hunts. This
is on by default. `--no-hunt` or `"hunt": false` turns it off.

## Reasons

1. On five past changes whose tests already caught everything, the agent found the bug upstream
   later fixed in four, each with a test that fails before the fix and passes after it. See
   [the proof](../../proof/#a-bug-hunt-when-the-tests-already-catch-everything).
2. A suspicion reaches the report only with a failing test, which limits reports of taste as bugs.

## Options set aside

- Stop with "nothing to do". Four of those five bugs would have gone unnoticed.

## Costs

- One agent run on a change that would otherwise have cost none.
- On four clean changes, three came back with nothing and one with an open question. The rate of
  false alarms on clean code is not settled.
