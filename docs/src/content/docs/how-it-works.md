---
title: How Catchwright works
description: The steps of a run, and why each check is there.
---

This page explains what happens during `catchwright run` and why. For the commands, see the
[CLI reference](../cli/). For the reasoning behind each design choice and the options that were
set aside, see the [decision records](../decisions/).

## The pipeline

1. **Read the change.** `git diff -U0` between the base and the head gives the
   lines each source file gained or changed. Test files are left out: mutating
   a test says nothing about the code. Each file goes to the adapter for its
   language.
2. **Check the ground.** The project's full suite must pass before anything
   else means something. Then the mutation tool runs on the changed lines only,
   with the existing tests. Each changed region is also undone, back to its old
   code, and the suite run once more; with `--calls`, each call into other code
   on the changed lines is broken in the same way (see below). The mutants the
   tests miss, and the undone changes and broken calls they don't notice, are
   the gaps.
3. **Brief the agent.** The brief holds the issue, the diff, the surviving
   mutants (where, and what the tool changed), the test-writing standard, and a
   guide from the adapter: where new tests go, what they're called, which
   framework and helpers the neighbouring tests use, and the exact command to
   run one file. The agent may only add test files.
4. **Check the agent.** Catchwright compares the working tree with a snapshot
   taken before the agent ran:
   - edits to existing files are reverted;
   - new files that aren't tests are removed;
   - a test the agent wrote for a suspected bug runs on its own and is set
     aside (see below);
   - each new test file runs ten times; one failure drops it;
   - the full suite runs once; a failure drops the new files;
   - the mutation tool runs again; if the new tests catch nothing the old ones
     missed, they are dropped. With `--prune`, each file must catch something
     the others don't.
5. **Report.** Before and after scores on the changed lines, the files kept and
   dropped with reasons, the mutants that still get through, and the agent's
   notes: suspected bugs in the change, and mutants it judged equivalent.

With `--rounds 2`, a second round briefs the agent on whatever still survives.

When the existing tests already catch everything on the changed lines, the
agent is still briefed, to hunt for real bugs (see below).

## The change undone

A mutation tool plants small bugs: a flipped condition, a changed number. It
doesn't ask the plainest question of all: would any test fail if the change
itself had never been made? So Catchwright asks it, in every language, with
nothing but the project's own test command. Each changed region (edits a few
lines apart count as one) is put back to its old code, the suite runs, and the
file is restored. If every test still passes, the change is untested, and the
agent is briefed to write a test that passes with the change and fails without
it.

This matters most where the mutation tool has nothing to say: a one-line fix the
tool makes no mutants for, or a change whose mutants the old tests happen to
catch while the fix itself goes unchecked. Without this check, such a change
would end with "nothing to do". [Decision 0005](../decisions/0005-undo-each-changed-region/)
gives the reasons.

Regions that only touch comments and blank lines are skipped, and so is a
change to types or layout only: a TypeScript change whose two versions compile
to the same JavaScript tokens, or a Python change whose two versions parse to
the same syntax tree.
When one region's old code doesn't build on its own, because it leans on
another changed region, Catchwright undoes every change in that file together,
and if that still doesn't build, the whole change at once. A file the change
added is removed for the run, not emptied. An undo that never builds, or that
stops the tests from loading (in Python and TypeScript, a test file that no
longer imports), counts as an error and is left out of the score, as mutation
tools do with mutants that don't compile. One exception: an undo that built and
survived before the new tests, and no longer builds with them, counts as caught,
because the new tests can't even compile without the change.

Rust runs its doctests for this check, as cargo-mutants does. At most 20 undo
runs per language are made (`undoLimit`); turn the check off with `--no-undo`
or `"undo": false`. Code that this machine never compiles (a Windows-only
file on Linux, say) survives its undo; the agent says so in its notes, and the
challenge round can check the claim.

## Calls into other code

This check is off by default. Turn it on with `--calls` or `"calls": true`.

Unit tests often stub the code a change calls, or check only that a call was
made. A test like that passes even if the change calls the wrong thing, in the
wrong order, or not at all. Mutation tools mostly change values and conditions
inside a function, so they rarely ask about the call itself. Catchwright does,
for each call on a changed line into code defined outside the file:

- **Left out.** A call that is a statement of its own is removed (in Python it
  becomes `pass`). If every test still passes, nothing checks its effect.
- **Arguments swapped.** The first two arguments trade places, when they are
  plain values of the same kind. Calls where order doesn't matter, such as
  `min` and `max`, are skipped. In Java, Go and Rust only two literals are
  swapped, because a swap of two variables almost never compiles there.
- **Not awaited.** In TypeScript and Python, the `await` before the call goes.
  A TypeScript `return await` is skipped, because dropping it changes nothing.

Logging calls, constructors, language builtins and functions defined in the
same file are skipped. Left-out calls and dropped awaits are planted first and
swaps last, at most 12 per language (`callLimit`). Where the mutation tool
already removes a call on that line (PIT's void method calls), Catchwright
doesn't remove it twice. Each broken call runs the suite like an undone change,
is shown to the agent with what was broken, and asks for a test that checks what
the call does on the other side: the value, state or effect it produces, not
only that it happened. A swap that doesn't build counts as an error and is left
out of the score.

On 11 past changes in four open-source projects, the existing tests missed 6 of
13 broken calls, but the tests Catchwright's agent had written without this
check already caught 12 of them, so it is off by default: on, it adds suite runs
and found almost nothing new.
Turn it on with `score` to see whether a project's own tests check its calls,
or for code that is mostly calls into other services.
[Decision 0011](../decisions/0011-break-calls-into-other-code/) gives the
reasons, and [the proof](../proof/#calls-into-other-code) the numbers.

## Suspected bugs come with a failing test

While writing tests, the agent sometimes finds that the code doesn't do what the
issue says. It must never weaken a test to pass on wrong behaviour. Instead it
writes one small test in a file of its own that states what the code should do,
lists it under `suspected_bugs` with the path as `"test"`, and leaves it failing.
A sentence in the notes alone would be easy to write and hard to check.

Catchwright runs that file alone, with the agent's other new files set aside,
and sorts the result:

- **fails** every run, by its own assertion: the code really does behave as the
  agent says. The test is saved under `suspected/` in the run directory and
  taken out of the tree, so the suite stays green. The report shows the
  suspicion, the test's path and its failure output.
- **passes**: the code already does what the test expects, so the suspicion
  isn't backed. The file goes back among the agent's tests and is judged like
  the rest.
- **flaky**, **doesn't build**, or **couldn't be run**: it shows nothing; the
  file is saved but not trusted.

A failing test shows that the code and the agent disagree, not who is right.
You decide whether the test's expectation or the code is wrong. Catchwright
never reports anything upstream for you. See
[decision 0007](../decisions/0007-suspected-bugs-need-a-failing-test/).

## A bug hunt when nothing survives

Sometimes the existing tests already catch every mutant on the changed lines,
and every undone change too. Mutation testing has nothing left to ask for, but
that only shows the tests run every changed line, not that the change is
right. So Catchwright briefs the agent differently: read the change against
the issue and its callers, try the doubtful cases by running them, and keep a
failing test for each bug it can show, as above. Finding nothing is a fine
answer. Other test files it writes can't catch anything new, so they are
dropped.

It costs one agent run on a change that would otherwise have needed none. Turn
it off with `--no-hunt` or `"hunt": false`. See
[decision 0009](../decisions/0009-hunt-when-nothing-survives/).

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
See [decision 0006](../decisions/0006-challenge-cant-be-caught-claims/).

## Why mutation testing decides

Coverage says a line ran; it doesn't say a test would notice if the line were
wrong. A mutant is a small, realistic bug: a flipped condition, an off-by-one,
a dropped call. If no test fails when it is planted, no test guards that line.
Measuring only the changed lines keeps a run to minutes instead of hours.

Some mutants are equivalent: they change the code but not what it does, so no
test can catch them. The agent is asked to name these and say why, rather than
write a test that can't help.

A mutant that makes a test time out counts as caught, as it does in the
mutation tools themselves: the planted bug made the code hang, and a test
noticed. See [decision 0001](../decisions/0001-mutation-testing-decides/).

## Steadier scores

A flaky test, or a machine that is slow for a moment, can make the same mutant
caught on one run and missed on the next. When that mutant is one the new tests
are credited with, or one they seem to have lost, the outcome rests on luck.

So when it checks the new tests, Catchwright runs again just the mutants they
are credited with catching: the ones the baseline missed and the new run caught.
It runs them twice over: once more with the new tests, and once with the new test
files moved out of the tree, so only the old tests run. The reruns cover only
their lines, so they cost a fraction of the first run. A mutant is marked
unsteady, left out of the score and counted in the report when its result
changes, when no rerun could judge it (it errored or wasn't made), or when the
old tests catch it on their own. That last case means the baseline missed it by
chance, so the catch isn't the new tests'.

A mutant the existing tests caught on the baseline and miss once the new tests
are added needs no rerun. The same existing tests ran both times, so they already
disagree with themselves, and it is left out the same way.

A timeout counts as caught, as it does in StrykerJS and PIT: the planted bug made
the tests hang. Timeouts that aren't credited to the new tests are not rerun,
since most are real hangs and a rerun would wait out the whole limit again. The
report says how many of the new catches were timeouts, and how many came from
the new tests needing the change just to build. The time limit for undone
changes and calls follows the slower of the two suites, old and new, so a slow
new test doesn't turn every undo into a timeout: five times the suite, at least a minute.
`catchwright score` doesn't time the suite, so it takes the first undone change the tests don't
notice, which ran the whole suite, as the measure.

The baseline is not rerun on its own, so a mutant the existing tests caught there
by chance is never shown to the agent. `score` has no baseline at all, so it
takes no `--rechecks`.

One recheck is the default. `--rechecks 2` makes a flaky mutant more likely to
show itself, at the cost of another short run; `--rechecks 0` turns it off. A
recheck can only show that a result moves. A test that fails one time in ten
can still agree with itself twice. See
[decision 0008](../decisions/0008-recheck-the-deciding-mutants/).

## The standard

The agent works to a written standard of clauses, each with a reason, a check
and worked examples, in the style of the seikika standards project. Four
clauses are gates that Catchwright enforces in code: add only, stable, suite
stays green, catches something new. The rest are advisory and go into the
brief. A project adds its own clauses in `.catchwright/standards.yaml`, and may
replace advisory ones, but not the gates. See the
[standard reference](../standard/) and
[decision 0010](../decisions/0010-four-gates-in-code/).

## What the agent is allowed to do

The agent runs with file edits and a shell, because it has to run tests. For
Claude Code and Copilot CLI, Catchwright denies a short list of command
prefixes (`git`, `curl`, `wget`, `ssh`, `scp`, `npm publish`, `gh`). That is a
denylist, not a sandbox: the agent can still run any other program and write
anywhere you can, and a command of your own gets no limits. Every program
Catchwright starts inherits its full environment, secrets included.

The check in step 4 decides what is kept, not what the agent could do: edits to
tracked files are put back, new files that aren't passing tests are removed,
and nothing is kept without passing the gates. It covers only files git sees,
so ignored files, files outside the repository and network use are not
checked. Run Catchwright on code you trust, on a disposable checkout, ideally
in a container or CI runner with no secrets in the environment. See
[Limits](../limits/#trust-and-safety),
[decision 0003](../decisions/0003-agent-only-adds-test-files/) and
[decision 0004](../decisions/0004-no-shell/).
