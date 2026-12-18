---
title: "0013: Only a test that ran and failed is a catch"
description: What changed after an independent review of version 0.1, and which of its suggestions were taken, changed or set aside.
sidebar:
  label: 0013 What counts as a catch
---

**Status:** accepted, in force since version 0.1.

## Context

An independent review of Catchwright 0.1 found ways a kept test could be credited with a catch it
didn't make, ways a run could leave a planted bug in the user's code, and docs that promised more
safety than the code gives. Each finding was checked against the code before anything changed.
Most held. A few were partly right, and one (missing glossary terms) was wrong: the terms it named
aren't used anywhere.

## Decision

1. A catch needs evidence that a test ran and failed. A mutant that stops the tests from loading or
   compiling, a run in which no test ran, and a tool run cut short are errors, left out of the
   score, in every language.
2. The mutants the new tests are credited with run again both ways: once more with the new tests,
   and once with the new test files moved out of the tree. A credit that changes, that no rerun can
   judge, or that the old tests make on their own is unsteady and left out.
3. A timeout still counts as caught, as in StrykerJS and PIT: the tests hung on the planted bug.
   The report says how many new catches were timeouts, and the time limit for undone changes
   follows the slower of the old and new suites, so a slow new test can't turn every undo into a
   timeout.
4. Files changed in place are put back however a run ends. After a hard kill, every command but
   `doctor` refuses to start until `catchwright restore` has put them back.
5. Catchwright is for trusted code on a disposable checkout, and the docs say so plainly. The agent
   gets a shell; the short denylist is not a sandbox.

## Reasons

1. A score that counts load failures and cut-short runs as catches flatters the new tests, and the
   whole product rests on that score being honest.
2. Rerunning only the new side could confirm a catch the old tests make when they run again. The
   extra run covers only the credited mutants' lines, so it costs little.
3. Counting timeouts as caught matches the tools people compare Catchwright with. Showing the count
   keeps it visible.
4. A tool that changes source files must never leave them changed, even when it is stopped.
5. Containing an agent with a shell takes a container or a separate machine. Saying so is more
   useful than a denylist that looks like protection.

## Options set aside

- Rerun every survivor in the baseline. It would catch a mutant the old tests miss by chance, but
  on a slow suite it doubles the first run. The two-way recheck covers the case that matters: a
  catch credited to the new tests.
- Leave timeouts out of the score, as Gremlins does. It would hide real hangs the new tests find.
- Copy the project to a scratch folder for every mutant instead of changing files in place. Safer,
  but slow on large projects, and the mutation tools that change files in place do so themselves.

## Costs

- Verify takes one more short run per language when the new tests are credited with anything.
- A run killed outright blocks the next command until `restore` runs. That is on purpose.
- Some catches that used to count, such as a test that only imports a module whose import a
  mutant breaks, now count as errors. Past results in [the proof](../../proof/) that rested on
  them would move; the pinned benchmark shows which.
