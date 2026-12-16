---
title: How Catchwright works
description: The pipeline, and why the agent is checked rather than trusted.
---

## The pipeline

1. **Read the change.** `git diff -U0` between the base and the head gives the
   lines each source file gained or changed. Test files are left out: mutating
   a test says nothing about the code. Each file goes to the adapter for its
   language.
2. **Check the ground.** The project's full suite must pass before anything
   else means something. Then the mutation tool runs on the changed lines only,
   with the existing tests. The mutants they miss are the gaps.
3. **Brief the agent.** The brief holds the issue, the diff, the surviving
   mutants (where, and what the tool changed), the test-writing standard, and a
   guide from the adapter: where new tests go, what they're called, which
   framework and helpers the neighbouring tests use, and the exact command to
   run one file. The agent may only add test files.
4. **Check the agent.** Catchwright compares the working tree with a snapshot
   taken before the agent ran:
   - edits to existing files are reverted;
   - new files that aren't tests are removed;
   - each new test file runs ten times; one failure drops it;
   - the full suite runs once; a failure drops the new files;
   - the mutation tool runs again; if the new tests catch nothing the old ones
     missed, they are dropped. With `--prune`, each file must catch something
     the others don't.
5. **Report.** Before and after scores on the changed lines, the files kept and
   dropped with reasons, the mutants that still get through, and the agent's
   notes: suspected bugs in the change, and mutants it judged equivalent.

With `--rounds 2`, a second round briefs the agent on whatever still survives.

## Challenging "can't be caught"

When mutants survive, the agent often says some of them can't be caught by any
test. That is a claim, and it is often wrong. So after the rounds, Catchwright
hands the surviving mutants and the agent's claims to a fresh agent whose job is
to prove the claims wrong. Its tests go through the same checks. The report then
says how many claims were wrong (the mutant is now caught) and how many stand
(two agents now say it can't be caught, still to be read by you).

`catchwright run` does this by default when there are claims and survivors; turn
it off with `--no-challenge` or `"challenge": false`. With `prepare` and
`verify`, run `catchwright challenge --out DIR` after `verify` to write the
challenge brief, give it to your agent, and run `verify` again. The earlier
round's files are kept beside it as `plan-1.json`, `report-1.md` and so on.

## Why mutation testing decides

Coverage says a line ran; it doesn't say a test would notice if the line were
wrong. A mutant is a small, realistic bug: a flipped condition, an off-by-one,
a dropped call. If no test fails when it is planted, no test guards that line.
Measuring only the changed lines keeps a run to minutes instead of hours.

Some mutants are equivalent: they change the code but not what it does, so no
test can catch them. The agent is asked to name these and say why, rather than
write a test that can't help.

## The standard

The agent works to a written standard of clauses, each with a reason, a check
and worked examples, in the style of the seikika
standards project. Four clauses are gates the harness enforces in code (add
only, stable, suite stays green, catches something new); the rest are advisory
and go into the brief. A project adds its own clauses in
`.catchwright/standards.yaml`, and may replace advisory ones, but not the gates.

## What the agent is allowed to do

The agent runs with file edits and a shell, because it has to run tests. Git,
network tools and publishing commands are denied on the command line, but the
real protection is the check in step 4: nothing the agent does to existing
files survives, and nothing it adds is kept without passing the gates. Run it
on a machine or CI job where a shell is acceptable.
