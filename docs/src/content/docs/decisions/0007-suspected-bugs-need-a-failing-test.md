---
title: "0007: A suspected bug counts only with a test that fails, kept out of the suite"
description: Why the agent shows a suspected bug with its own failing test instead of a note or a fix.
sidebar:
  label: 0007 Bugs need a failing test
---

**Status:** accepted, in force since version 0.1.

## Context

While writing tests, the agent sometimes finds that the code doesn't do what the issue says. It
must not write a test that locks the wrong behaviour in, and it must not change the code
([decision 0003](../0003-agent-only-adds-test-files/)). A sentence in its notes is easy to write
and costs a reviewer time to check.

## Decision

The agent writes one small test in its own file that states what the code should do, and lists it
under `suspected_bugs` with its path. Catchwright runs that file alone, with the agent's other new
files set aside, up to `runs` times:

- It fails every run by its own assertion: the test is saved under `suspected/` in the run
  directory, taken out of the working tree, and shown in the report with its output.
- It passes: the suspicion isn't backed, and the file is judged like any other new test.
- It is flaky, doesn't build or can't run: the file is saved and shown, but not trusted.

The code is in `src/verify.ts`, and the rule is the clause `CW-TRUTH`.

## Reasons

1. A failing test can be checked in seconds. A note can't.
2. Keeping the test out of the suite keeps the suite green, so the other checks still mean
   something.
3. On 6 past changes that upstream later had to fix, the agent wrote such a test for 3, each
   failing before the real fix and passing after it. No suspected-bug test pointed at something
   that wasn't a bug. See [the proof](../../proof/#suspected-bugs-checked-against-later-fixes).

## Options set aside

- Let the agent fix the code. That breaks the add-only gate and mixes its fix into the change.
- Record suspicions as notes only. That was the first approach, and it left every check to the
  reviewer.

## Costs

- A failing test shows that the code and the agent disagree, not who is right. The reviewer
  decides.
- Up to `runs` extra test runs per suspected bug.
