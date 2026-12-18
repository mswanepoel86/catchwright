---
title: Review a run
description: What to read in a Catchwright report before you commit the kept tests.
---

A kept test has passed every check Catchwright can make. It still needs your review, because
mutation testing shows that a test notices when the code changes, not that it expects the right
behaviour. This guide goes through the report in the order it is printed. The
[report reference](../run-directory/#reportmd) describes every section.

## 1. Read the headline and the table

The first line says how many new files were kept and how many of the missed mutants they catch.
The table gives the score on the changed lines before and after, per language.

If the headline says the change can't be measured, the mutation tool made no mutants there. Review
the tests for that change by hand.

## 2. Read each kept file

Each file in `Kept` is already in your working tree. For each one, check that:

- the test names and assertions describe behaviour the change is meant to have;
- it reaches the code through the interface callers use, not through private details;
- it fits the project's own tests, such as helpers, fixtures and naming.

Edit or delete a kept file as you see fit. Catchwright never commits anything.

## 3. Look at what was dropped and reverted

`Dropped` lists each file the agent wrote that didn't earn its place, with the reason. A file that
fails or breaks the suite comes with its output. A copy of every dropped file is in the run
directory under `dropped/`.

A line saying the agent changed existing files means those edits were put back. Nothing to do,
but a pattern here can show that the brief or your standard needs a clause.

## 4. Decide on suspected bugs

`Suspected bugs` lists places where the agent thinks the code is wrong. When the agent backed a
suspicion with a test that fails on the current code, the report shows the test's output and the
run directory keeps the test under `suspected/`. It is not in your working tree.

A failing test shows that the code and the agent disagree. It doesn't show who is right. Read the
test, decide whether its expectation or the code is wrong, and then fix the code, keep the test
for later, or discard it. Catchwright reports nothing upstream.

A suspicion without a test, or whose test passes, is unconfirmed. Treat it as a note.

## 5. Read the equivalent claims

`Mutants the agent judged equivalent` lists the mutants the agent says no test can catch, with its
reasons. When the challenge round ran, the `Challenge` section says how many claims a second agent
proved wrong. The claims that remain have been made by two agents. They are still claims: read the
reasons and decide.

## 6. Note what still gets through

`Still not caught` lists up to 25 surviving mutants. Some are equivalent. The rest are gaps that
no kept test covers. Write a test yourself, or run again with `--rounds 2`.

A line saying some mutants gave a different result when run again points at a flaky test or a
slow machine. Those mutants are left out of the score.

## 7. Commit

Commit the kept files you agree with, in the same pull request as the change. Keep
`.catchwright/runs/` out of git.
