---
title: The proof
description: How Catchwright's approach was tested on real merged changes, what each study found, and the limits of that evidence.
---

Before Catchwright was built, its approach was tested on real merged pull requests from
well-known open-source projects in five languages. The question was this: given only the change
and its description, can an agent write tests that catch at least as many planted bugs on the
changed lines as the tests the authors wrote themselves? Each later feature was tested the same
way before it became a default.

Every study on this page states its bar before the run where one was set, uses real merged
changes, and lists what to keep in mind. Each study ran once. Five of their changes now run again
every week as [the pinned benchmark](#the-pinned-benchmark), which fails when any count moves. The
[limits of the evidence](#limits-of-the-evidence) apply to all of them.

## At a glance

<!-- proof:glance -->

| Study | Changes | Result |
|---|---|---|
| [First study](#first-study-28-merged-pull-requests) | 28 pull requests, 5 languages | Agent's tests caught 398 of 440 planted bugs, authors' 363. At least as good as the authors on all 28. |
| [Version 0.1 on fresh changes](#version-01-on-fresh-changes) | 8 changes, 5 languages | The agent's kept tests closed the gap on 7. On the 8th it kept nothing, as intended. |
| [TypeScript on immer](#typescript-on-a-second-project) | 5 changes with something to catch | 49 of 54 against 47 for the authors. |
| [Integration tests](#integration-tests) | 11 changes, 5 projects | 324 of 382 against 251 for the authors. |
| [Integration tests on seikika](#integration-tests-on-seikika) | 5 changes to a Rust CLI and connector | 56 of 57 against 53 for the authors. |
| [Challenging "can't be caught"](#challenging-cant-be-caught) | 7 changes | 16 of 31 claims were wrong. |
| [The change undone](#the-change-undone) | 16 changes that had "nothing to do" | 37 untested changes found. Agent's tests caught 27, authors' 22. |
| [Suspected bugs](#suspected-bugs-checked-against-later-fixes) | 6 changes upstream later fixed | A failing test for the real bug on 3. No false alarms. |
| [Bug hunt](#a-bug-hunt-when-the-tests-already-catch-everything) | 5 changes upstream later fixed | A failing test for the real bug on 4. |
| [Steadier scores](#steadier-scores) | 5 changes scored 3 times | One showed noise. Rechecks removed its false result in 4 of 4 runs. |
| [Calls into other code](#calls-into-other-code) | 11 changes, 5 projects | Existing tests missed 6 of 13 broken calls. Tests the agent had already written caught 12, authors' 11. Off by default. |
| [Fresh agent rounds](#fresh-agent-rounds-19-december-2026) | 6 of the changes above, rerun from the start | 170 of 183 against 148 for the authors; the earlier agent's tests 168. |
| [Catchwright on its own code](#catchwright-on-its-own-code) | 3 of Catchwright's own past changes | With the agent's kept tests 24 of 24, 25 of 25, 66 of 75 planted bugs caught. It found 2 bugs in Catchwright, both fixed. |
| [The pinned benchmark](#the-pinned-benchmark) | 5 changes, 5 languages, every week | Existing tests catch 46 of 107 planted bugs, with Catchwright's kept tests 101 of 107. Every count must match. |

<!-- /proof:glance -->

## First study: 28 merged pull requests

### Method

- 29 merged pull requests that fixed or added behaviour and shipped with tests,
  across TypeScript, Python, Java, Go and Rust (projects such as es-toolkit,
  click, urfave/cli and jiff). One was left out because the mutation tool
  couldn't run on it, leaving 28.
- For each, the authors' own tests were removed, and the mutation tool for the
  language planted bugs on the lines the change touched.
- The authors' tests were scored against those mutants. Separately, an agent saw
  the change and its description, but not the authors' tests, and wrote its own.
  Only tests that passed reliably and caught at least one mutant were kept.
- The bar was agreed before the run: at least as good as the authors on most
  pull requests, and extra bugs caught on a meaningful share of them.

### Results

<!-- proof:first -->

| | Mutants caught |
|---|---|
| Authors' tests | 363 of 440 (83%) |
| Catchwright-style tests | 398 of 440 (90%) |
| Caught only by the agent | 38 |
| Caught only by the authors | 3 |

The agent's 398 is the authors' 363, plus the 38 only the agent caught, less the 3 only the
authors caught. One of the 38 was also caught by the tests that existed before the change,
in their own run, but missed when the authors' tests ran with them, so it is a flaky result.
The other 37 were caught by no other run.

- The agent's tests were as good as or better than the authors' on all 28 pull requests.
- They caught bugs the authors' tests missed on 10 of the 28.

<!-- /proof:first -->

- Each pull request took about 3 to 10 minutes and 150k to 230k tokens.
- In three projects the agent also wrote down behaviour that looked wrong in the
  merged code. Those are unconfirmed and haven't been reported upstream.

## Version 0.1 on fresh changes

Version 0.1 was then run end to end on recent changes outside the proof set,
with the agent working only from the brief Catchwright wrote:

| Change | Language | Caught before | Caught after |
|---|---|---|---|
| urfave/cli: timestamps without a year | Go | 2 of 3 | 3 of 3 |
| click: strip colour codes from prompts | Python | 1 of 2 | 2 of 2 |
| es-toolkit: deep property keys | TypeScript | 2 of 4 | 2 of 4 |
| urfave/cli: zone abbreviations on the right date | Go | 3 of 4 | 4 of 4 |
| es-toolkit: cloneDeep keeps a File's lastModified | TypeScript | 0 of 1 | 1 of 1 |
| gson: strict tree writer accepts huge BigDecimal | Java | 3 of 6 | 6 of 6 |
| itertools: exact length for array windows | Rust | 0 of 9 | 9 of 9 |
| itertools: zip_eq can run backwards | Rust | 0 of 1 | 1 of 1 |

On Go and Python each kept file passed all 10 stability runs and the full suite,
and checking took under a minute. On TypeScript the agent wrote 16 passing tests,
judged both surviving mutants to be equivalent (they change nothing a caller can
observe), and Catchwright dropped the file because it caught nothing new. That is
the intended outcome: no test is kept just because it passes.

The Go, TypeScript and Java rows after the first three were run with the change's
own tests taken out first, so the agent started from the tests the project had before. Eight more changes in Java,
Rust, TypeScript and Go were tried as merged: in each, the change's own tests
already caught every mutant, or the mutation tool had nothing it could change,
so Catchwright correctly stopped before the agent step.

That round of testing found and fixed several problems in version 0.1:

- A change with no mutants at all was described as "already well tested". It now
  says the change can't be measured this way, and `prepare` says when there's
  nothing for an agent to do.
- Java used PIT's default mutators, which never plant "the fix's guard always
  passes". A reverted guard is the bug coming back, so Catchwright now uses
  PIT's `STRONGER` group. On the gson change this turned "3 of 3, nothing to do"
  into 3 real gaps, which a new test file closed.
- TypeScript ignored mutants that span a changed line, such as an object literal
  that gained a property. They now count.
- A slow tool on a busy machine was reported as not installed, unbuildable Rust
  mutants were reported as no mutants, and a failing test file's compile error
  was cut from the report. All fixed.

### TypeScript on a second project

TypeScript's evidence came from one project, es-toolkit. In the proof its 6 pull
requests went 207 of 242 for the authors against 222 for the agent, with extra
bugs caught on 3 of them, and the fresh es-toolkit changes above only matched
the authors. So TypeScript was run again on [immer](https://github.com/immerjs/immer),
on 7 fixes merged between October and November 2026, each with the authors'
tests taken out first and then scored again with them put back. The numbers were rescored on
19 December 2026 with Catchwright as it then stood, as described under
[Integration tests](#integration-tests):

<!-- proof:immer -->

| Change | Before | Authors' tests | Catchwright |
|---|---|---|---|
| Symbol keys in patch paths | 11 of 16 | 14 of 16 | 14 of 16 |
| Drafts inside a replacement Set | 14 of 21 | 18 of 21 | 20 of 21 |
| Class-only shallow copy in `new Immer()` | 3 of 9 | 7 of 9 | 7 of 9 |
| Set snapshots in `current()` | 2 of 4 | 4 of 4 | 4 of 4 |
| Splice start index | 2 of 4 | 4 of 4 | 4 of 4 |
| Patches of a draft written back | 8 of 8 | 8 of 8 | nothing to do |
| Reads of a revoked Map or Set draft | 5 of 5 | 5 of 5 | nothing to do |

On the five changes with something to catch, the agent's kept tests caught 49
of 54 mutants against 47 for the authors: at least as many on all five, and 2 more
on one. Each kept file passed 10 of 10 runs and the full suite. Of the 5 left, the
agent judged all but one to change nothing a caller can observe, and the last is a
StrykerJS false survivor (below). On the two changes the old tests already
covered fully, Catchwright stopped before the agent, as it should.

<!-- /proof:immer -->

What this shows plainly: on TypeScript, Catchwright's tests match the authors'
tests across two projects when written without seeing them, and on immer they
did better once in five. It hasn't shown large gains over careful authors on
TypeScript; most of its value there is reaching the authors' level on changes
that ship without tests.

The immer run found two problems, both fixed:

- immer keeps all its tests in one root `__tests__` folder, with names such as
  `base.js`. Catchwright only counted files with `.test.` or `.spec.` in the
  name, so it saw no tests and told the agent to put new ones next to the
  source, where immer's test runner never looks. It now counts tests in
  `__tests__` folders and uses the nearest one.
- A mutant on code that runs while immer loads broke every test file's import.
  StrykerJS counted that as "survived", because a file that fails to load isn't
  a failing test. Such mutants are now marked in the brief and the report.

### Rust, end to end

The two itertools rows are Rust's full flow: the brief, the agent's tests, then
the checks. The array-windows change was run with its authors' tests taken out;
the zip_eq change shipped with no tests at all. Each kept file passed 10 of 10
runs and the full suite, and the checks took under two minutes.

Getting there took four more fixes:

- Rust doctests (the examples in the docs) weren't counted. On tokio's `bytes`
  crate that made the existing tests look as if they caught 0 of 6 mutants when
  the crate's own examples caught all 6. Doctests now count. Six recent `bytes`
  changes are all fully caught this way, so Catchwright correctly stops before
  the agent on each.
- In a repository whose lock file also holds an older copy of the same crate,
  `cargo test -p itertools` is refused as ambiguous, and good test files were
  dropped as "fails on the current code" without running. Catchwright now names
  the version (`-p itertools@0.15.0`), and when a build tool refuses the command
  itself, `verify` stops, keeps the file and says what was refused.
- Mutants that don't compile are now named in the log and the brief, so a run
  never reads "0 of 0" when 51 mutants were made.
- The brief now says what each Rust mutant changes and in which function, and
  doesn't offer dev-dependencies that only exist on one target.

On the zip_eq change the agent also flagged a possible bug: running
`zip_eq` backwards on inputs of unequal length returns mismatched pairs before
it panics. It's unconfirmed, it hasn't been reported to the project, and the
agent left it out of the tests rather than lock either behaviour in.

## Integration tests

The same test, with tests that cross a real boundary: a SQLite database, an
HTTP server on the loopback address, or files on disk. Each change below was
merged with integration tests, which were taken out. Catchwright ran with
`--kind integration`, and mutants on the changed lines were the judge, as above.

The bar, agreed before the run: on 10 changes, the agent's tests catch at least
as many mutants as the authors' on 8 or more, catch more in total, and catch
extra on at least 2. Every kept file must pass 10 of 10 runs and the suite, and
must be an integration test.

The numbers below were rescored on 19 December 2026 with Catchwright as it then stood: the same
stored tests, scored again, no agent. Each changed region undone now counts as one more planted
bug, and a mutant that stops the tests from loading counts as an error, so most changes have a few
more mutants than in the first scoring. The first scoring passed the bar too.

<!-- proof:integration -->

| Language | Change | Boundary | Before | Authors | Agent |
|---|---|---|---|---|---|
| Python | sqlite-utils `553b23a`, FTS5 rank | SQLite | 2/19 | 3/19 | **18/19** |
| Python | sqlite-utils `cfcf5d7`, null counts | SQLite | 30/62 | 46/62 | **57/62** |
| Go | chi `9f8adb1`, ReadFrom status | HTTP server | 0/4 | 4/4 | 4/4 |
| TypeScript | unstorage `5ab2f71`, server base keys | HTTP server | 8/18 | 17/18 | **18/18** |
| TypeScript | unstorage `d72c1e5`, atomic writes | files | 24/61 | 53/61 | **54/61** |
| TypeScript | unstorage `b530a65`, ignore patterns | files | 5/9 | 8/9 | **9/9** |
| Java | jsoup `3c8350e2`, credentials on redirect | HTTP server | 6/16 | 14/16 | **16/16** |
| Java | jsoup `4e381147`, redirect method | HTTP server | 12/29 | 24/29 | **28/29** |
| Rust | tempfile `2632fb9`, relative paths | files | 0/7 | 6/7 | 6/7 |
| Rust | tempfile `56c5934`, spooled rollover | files | 2/7 | 3/7 | **5/7** |
| **Total** | | | **89/232** | **178/232** | **215/232** |

"Before" is what the project's other tests already caught. The bar was met: the
agent matched or beat the authors on 10 of 10, beat them on 8, and caught 215 of
232 mutants to the authors' 178. Every kept file passed 10 of 10 runs and the
suite.

<!-- /proof:integration -->

<!-- proof:integration-large -->

One more, larger change was scored before the round and run after it: jsoup
`8ca4902f`, size limits on a streamed response body, across 5 files and 150
mutants. The existing tests caught 40 and the authors' 73; the agent's caught
109. Its HTTP test file reaches the test server by adding a route to it at
run time, which a reviewer may prefer done another way. Counting it, the agent
matched or beat the authors on 11 of 11 and caught 324 of 382 mutants to their
251.

<!-- /proof:integration-large -->

What it found in Catchwright, all fixed:

- Go: on a change inside a subpackage, Gremlins names files relative to the
  package, so no mutant matched a changed line and the run reported nothing to
  do. Paths now come from the mutant's id.
- Java: PIT only ran tests in the changed class's package, so the authors'
  integration tests, which live elsewhere, scored 0. Every test in the module
  now counts.
- Java: the brief still told the agent to put tests in the changed class's
  package. It now says integration tests go where the project keeps its own.

What to keep in mind:

- Two kept files are partly unit tests. On the first sqlite-utils change the
  agent faked SQLite's version to reach an old-version branch and checked the
  generated SQL text. On the first jsoup change, written under the old brief,
  some mutants were caught by calling a package-private method directly.
- On `d72c1e5` the agent was one behind in the first scoring, on code that
  runs when the module loads. Rescored, with such load failures counted as
  errors rather than survivors, it is one ahead.
- Eight more changes were looked at and left out. On six, the existing tests
  already caught every mutant, so there was nothing to write. On two (chi
  `26b9ddf`, jsoup `9d2241ff`) the authors had edited existing tests, so the
  suite failed before the change was complete, and one tempfile change failed
  its own suite.
- Integration tests are slower and need more set-up: the TypeScript project
  needed a `suite` override in `.catchwright.json` to skip tests that call the
  internet.

## Integration tests on seikika

The same comparison ran later on 5 real changes to
[seikika](https://github.com/seikika/seikika)'s Rust CLI and connector, with integration tests.
Rescored on 19 December 2026, every number came out the same.

<!-- proof:seikika -->

| Change | Tests that existed before | The authors' tests | Catchwright's kept tests |
|---|---|---|---|
| seikika `294ac16f` | 1/11 | 10/11 | **11/11** |
| seikika `81c84c26` | 0/8 | 8/8 | 8/8 |
| seikika `9c75d755` | 19/23 | 22/23 | 22/23 |
| seikika `b085a918` | 1/7 | 6/7 | **7/7** |
| seikika `e7bf3f4d` | 3/8 | 7/8 | **8/8** |
| **Total** | **24/57** | **53/57** | **56/57** |

Catchwright's tests were ahead of the authors' on 3 changes and level on 2. Its one miss was on a
change that only removed a unit test.

<!-- /proof:seikika -->

## Challenging "can't be caught"

After the integration round and the immer round, 52 mutants were still alive
across 7 changes, and the agent had claimed most of them can't be caught by any
test. Its claims named 31 of the 52. A fresh agent was given the survivors and
the claims, told the claims may be wrong, and asked to catch what it could. Its
tests went through the same checks.

<!-- proof:challenge -->

| Change | Alive | Claimed | Claims wrong | Caught in all |
|---|---|---|---|---|
| jsoup `8ca4902f` | 36 | 18 | 10 | 28 |
| unstorage `d72c1e5` | 5 | 3 | 3 | 5 |
| sqlite-utils `cfcf5d7` | 5 | 5 | 1 | 1 |
| sqlite-utils `553b23a` | 1 | 1 | 0 | 0 |
| immer `182009b` | 2 | 1 | 1 | 1 |
| immer `45a52a7` | 1 | 1 | 1 | 1 |
| immer `b4a70d1` | 2 | 2 | 0 | 0 |
| **Total** | **52** | **31** | **16** | **36** |

16 of the 31 claims were wrong: the mutant was caught after all. Every kept file
passed 10 of 10 runs and the suite, and no mutant caught before was lost.
On jsoup, in that first scoring, the new tests caught 126 of 134 mutants, against 62 for the authors'.
The sqlite-utils claim it disproved was a real one: if an application registers
its own `count()` in SQLite, a null count comes back as `None`, and the mutant
then raises an error.

<!-- /proof:challenge -->

<!-- proof:challenge-plain -->

Is that only a second try? On four of the changes, a separate copy got a plain
extra round instead: the same survivors, without the claims and without being
told to doubt them. It caught 24 of the 44 that the challenge round's 35
came from: 18 against 28 on jsoup `8ca4902f`, 0 against 1 on immer `45a52a7` (where the plain round made the same claim as the first agent), and the same on the other two.

<!-- /proof:challenge-plain -->

What to keep in mind:

- Two of the unstorage catches rest on a test that checks the encoding argument
  passed to `writeFile`, because the bytes on disk are the same either way. In
  the plain round the same two mutants also read as caught with no such test,
  so the mutation tool may be noisy there; without them, <!-- proof:challenge-firm -->14<!-- /proof:challenge-firm --> claims were wrong.
- Some jsoup catches read package-private state (the buffer pool, the cap), as
  in the first jsoup round.
- Of the claims, <!-- proof:challenge-stand -->15<!-- /proof:challenge-stand --> stand, now made by two agents. Most look right on reading (an
  `|=` that always sees equal flags, a sort key that never reaches the value),
  but they are still claims for you to check.
- 7 changes is a small sample, and most of the gain is on one large change.

## The change undone

16 changes in the rounds above ended with "nothing to do": the existing tests
already caught every bug the mutation tool planted on the changed lines. So
each changed region was undone instead, back to its old code (see
[How it works](../how-it-works/#the-change-undone)), first with the existing
tests, then with the authors' tests from the real pull request. Then the agent
was briefed on the undos the existing tests missed, and its tests went through
the usual checks.

<!-- proof:undone -->

| Change | Undos no old test noticed | Agent's tests catch | Authors' tests catch |
|---|---|---|---|
| chi `3a33ba5` | 1 | 1 | 1 |
| chi `843cbef` | 2 | 2 | 2 |
| chi `878fe71` | 2 | **2** | 0 |
| chi `caf87e6` | 4 | **4** | 3 |
| chi `d12cc49` | 3 | **3** | 2 |
| unstorage `419921c` | 1 | 1 | 1 |
| tempfile `6e99572` | 4 | 1 | 1 |
| tempfile `8afa07a` | 2 | 0 | 0 |
| tempfile `bd2b267` | 6 | 2 | 2 |
| tempfile `e284782` | 1 | 1 | 1 |
| itertools `340c8e9` | 3 | 3 | 3 |
| bytes `60cbb77` | 1 | 1 | 1 |
| bytes `00cc5ff` | 3 | 2 | 2 |
| bytes `acd1e0f` | 1 | 1 | 1 |
| bytes `d9d5c59` | 1 | 1 | 1 |
| indexmap `9397ef4` | 2 | **2** | 1 |
| **Total** | **37** | **27** | **22** |

Every one of the 16 had at least one change no old test noticed, so none of
them ends at "nothing to do" any more. The agent's tests matched or beat the
authors' on all 16, and beat them on 4. Every kept file passed 10 of 10 runs
and the suite.

<!-- /proof:undone -->

What to keep in mind:

- Some catches are tests that don't compile without the change, because they call a function or
  type it added: <!-- proof:undone-compile -->13 of the agent's 27 catches, and 15 of the authors' 22<!-- /proof:undone-compile -->. That shows a test depends on the change, not that it checks every
  behaviour; the mutation tool's own bugs inside the new code still test that.
- The <!-- proof:undone-neither -->10<!-- /proof:undone-neither --> caught by neither look uncatchable on reading, and the authors miss
  them too: code this machine never compiles (Windows-only and non-Unix
  files), refactors that behave the same, and a check that another part of the
  same change made redundant. The agents say why in their notes.
- Two mutation-tool bugs read as "lost" on tempfile. Both are the same bug in a
  non-Unix file that Linux never compiles, so its "caught" at the start was a
  flaky run, not a real catch.
- On chi `d12cc49` the agent flagged a suspected bug: a route mounted under a
  prefix reports only its own part of the pattern. Upstream fixed exactly that
  later (see below); it was not reported from here.

## Suspected bugs, checked against later fixes

A suspected bug is only worth your time if it is real. To test that without
choosing the bugs by hand, the method works backwards from history: find a fix
commit whose removed lines all come from one small, recent earlier commit, go
back to that earlier commit, and run Catchwright on it as if it were a new pull
request, with the commit's own message as the issue. The agent is not told
there is a bug. Then the saved suspected-bug test is run before and after the
real fix: a real catch fails before it and passes after it.

| Change | Fixed later by | Agent's suspected-bug test | Against the real fix |
|---|---|---|---|
| chi `3e5747d` | `f4ab9b1` (#846: the root route reports an empty pattern) | fails, root `/` gives `""` | **fails before, passes after** |
| jsoup `4b733b1` | `6bef938` (#2452: `foreignObject` compared in the wrong case) | fails, scope check misses `foreignObject` | **fails before, passes with the fix** |
| chi `d12cc49` | `818fdcf` (#1089: a mounted route reports only its own part of the pattern) | fails, mounted pattern is cut short | **fails before, passes after** |
| bytes `7553a67` | `d6e1999` (reserve asks for too much memory) | none | missed |
| bytes `068ed41` | `10d1f6e` (aliasing that only Miri reports) | none | missed |
| sqlite-utils `87cf1c5` | `adc10df` (a leading `;` slips a `COMMIT` past the new scanner) | none | missed |

Three of the six changes that reached the agent came back with a failing test
for the bug upstream later fixed, and the agent's test stated the same expected
behaviour as the fix. No suspected-bug test pointed at something that was not a
bug. In every case the tests Catchwright kept still pass once the fix is in, so
they don't lock the bug in. (On chi `d12cc49` the kept test checks the two
build-tag files that a later, separate change deleted, so it can't run on the
fixed code; it does not touch the bug.)

What to keep in mind:
- chi `d12cc49` was picked because an earlier run had already flagged it, so it
  is not a blind pick. The other five were found by the history search.
- Five more changes found by the search never reached the agent: the existing
  tests already caught every planted bug, so there was nothing to write. Five
  could not run here: old suites that fail on current Python or Rust,
  unbuildable mutants, no source file in a supported language, or a package
  this machine doesn't have.
- Two misses are hard to see from a test: one needs a memory-allocation
  measurement, the other needs Miri. The third, on sqlite-utils, is the kind
  the agent should find: its 45 new tests covered comments before a statement
  but never a leading `;`. On all three, the agent's kept tests still pass once
  the fix is in.
- Running this found a Catchwright bug in Java: a test file removed from the
  tree still ran from its compiled class, so a removed suspected-bug test broke
  the suite. Catchwright now deletes the compiled classes of any test it removes.
- None of these were reported upstream; all three were already fixed there.

## A bug hunt when the tests already catch everything

The history search above found five more changes where the existing tests
already caught every planted bug, including the change undone, so before the
bug hunt the agent never saw them. With the bug hunt on (the default), the
agent gets a different brief for such a change: check it against the issue,
look for real bugs, and show each one with a failing test; finding nothing is a
fine answer. Same method as above: the commit's own message is the issue, the
agent is not told there is a bug, and each saved test is run before and after
the real fix.

| Change | Fixed later by | Agent's suspected-bug test | Against the real fix |
|---|---|---|---|
| bytes `0864aea` | `6b4b0ed` (`is_unique` wrong for a frozen `BytesMut`) | fails, reads the count from the wrong struct | **fails before, passes after** |
| bytes `d4f5023` | `0a2c43a` (`reserve` breaks the front half of a split) | fails, wrong bytes after `reserve` | **fails before, passes after** |
| bytes `ef7f257` | `60cbb77` (putting an empty buffer into an empty `BytesMut`) | fails, endless recursion aborts the process | **fails before, passes after** |
| bytes `79fb853` | `acd1e0f` (`get_int` with zero bytes) | fails, panics on a shift overflow | **fails before, passes after** |
| chi `3893906` | `843cbef` (`Content-Type` compared without folding case) | none | missed |

Four of the five came back with a failing test for the bug upstream later
fixed. In each, the agent's explanation names the same cause as the real fix.
The miss was close: the agent noticed that matching is case-sensitive but put
it down to older code and did not flag it. No test files were kept on these
changes; there was nothing new to catch.

To see whether the hunt invents bugs, it also ran on four clean changes that
the existing tests fully cover: the upstream fixes `6b4b0ed` and `0a2c43a` in
bytes and `f4ab9b1` and `818fdcf` in chi. Three came back with nothing. On chi
`818fdcf` the agent flagged that `Request.Pattern` now drops a trailing slash,
so the routes `/users` and `/users/` report the same pattern, where the code
before that change kept it. Its test still fails on chi today, so this is open:
it may be a real regression or an intended choice. It was not reported
upstream.

What to keep in mind:
- The five changes were found by the history search, not picked by hand, but
  four are from one Rust crate. Five changes and four controls are a small
  sample; the false-alarm rate on clean code is not settled.
- The brief asks the agent to look for bugs, which could push it to report
  taste as a bug. It is told not to, and a suspicion only reaches the report
  with a test that fails on the current code.
- The hunt costs one agent run on a change that would otherwise cost nothing.
  Turn it off with `--no-hunt` or `"hunt": false`.
- None of these were reported upstream.

## Steadier scores

Earlier rounds showed scores moving between runs of the same change, so the
same five changes were scored three times each with nothing changed, using the
mutation tools alone (no agent):

| Change | Language | Mutants | Same result every run? |
|---|---|---|---|
| chi `9f8adb1` | Go | 4 | yes |
| sqlite-utils `cfcf5d7` | Python | 62 | yes |
| unstorage `d72c1e5` | TypeScript | 61 | no: one undone region caught on run 1, missed on runs 2 and 3 |
| tempfile `2632fb9` | Rust | 10 | yes |
| jsoup `8ca4902f` | Java | 154 | yes, including 4 that time out every run |

Noise is rare, then, but when it happens it lands on exactly the results that
decide the outcome. The unstorage change was run eight more times against a
fixed baseline, with no new tests, as `verify` would see it:

| Baseline | Runs that showed a change that isn't there, before | With steadier scores |
|---|---|---|
| the run that caught the undone region | 4 of 4 (it looks "lost") | 0 of 4 |
| a run that missed it | 0 of 4 | 0 of 4 |

Across 11 full runs, that undone region was caught once. Before this version, a
baseline taken on that run warned that the new tests had lost a mutant and
scored them one lower. Now the mutant is left out and counted in the report as
one that gave a different result. A rerun of that one region took about 9
seconds, against three minutes for a full run, because it redoes only the lines
involved; that is the price of rechecking a mutant the new tests are credited
with.

What to keep in mind:
- Only one change in five showed noise, so this guards against a rare failure.
  It does not make a flaky suite steady.
- No real run produced a false "newly caught" result, so that path is tested
  only with a planted flaky result in the unit tests.
- One recheck catches a result that flips often. A result that flips rarely,
  like the unstorage one, can agree with itself on a rerun; above, all 8 reruns
  of it agreed. That is why a mutant the old tests caught and then missed is
  left out without a rerun.
- The baseline is not rechecked, so a mutant caught by chance there is never
  shown to the agent. Nor are timeouts on their own: on jsoup, the same four
  timed out on every run, and one of them, an undone region that loops forever,
  would cost its whole limit again on each rerun.

## Calls into other code

The question was whether tests check the calls a change makes into other code:
if a call were left out, its first two arguments swapped, or its `await`
dropped, would any test fail? Before building the check into Catchwright, a
bar was set: on the changes where the tests Catchwright had already kept miss a
broken call, a new agent round would have to be level with or ahead of the
authors on at least 80% of them, and catch at least 5 more broken calls in all.
If it didn't, the check would ship off by default or not at all.

The broken calls were measured with no agent, three ways: with the tests the
project had before the change, with those plus the tests Catchwright kept in
earlier rounds (written before this check existed), and with those plus the
authors' own tests from the fix.

<!-- proof:calls -->

| Change | Language | Broken calls | Existing tests | + Catchwright's earlier tests | + authors' tests |
|---|---|---|---|---|---|
| seikika `81c84c26` | Rust | 1 | 0 | 1 | 1 |
| seikika `9c75d755` | Rust | 2 | 2 | 2 | 2 |
| seikika `e7bf3f4d` | Rust | 3 | 2 | 3 | 3 |
| jsoup `3c8350e2` | Java | 1 | 1 | 1 | 1 |
| jsoup `8ca4902f` | Java | 2 | 1 | 1 | 1 |
| sqlite-utils `cfcf5d7` | Python | 2 | 1 | 2 | 2 |
| chi `878fe71` | Go | 1 | 0 | 1 | 0 |
| chi `d12cc49` | Go | 1 | 0 | 1 | 1 |
| **Total** | | **13** | **7** | **12** | **11** |

Three more changes gave nothing to measure: on seikika `294ac16f` no call on the
changed lines qualified, and on seikika `b085a918` and tempfile `2632fb9` the
one call left out made the Rust code fail to build, so it counts as an error.

The check finds real gaps: the existing tests missed 6 of 13 broken calls. But
the tests Catchwright already writes close them: only one broken call was left
uncaught, on one change, and the authors' tests miss it too. A new agent round
could add at most one catch, so the bar of 5 could not be met, and the check
ships off by default, behind `--calls`. Turned on, each broken call costs one
run of the suite before the agent and one after.

<!-- /proof:calls -->

What to keep in mind:
- The one call nobody catches, `buff.uncap()` in jsoup, looks as if it can't be
  caught: the cap it clears seems never to be set on that path. That is a
  reading of the code, not a test.
- Swaps rarely qualify. In Java, Go and Rust only literals are swapped, and none
  of these changes had two literal arguments in a row to swap.

## The pinned benchmark

The studies above ran once. The pinned benchmark scores five of their changes again, one per
language, with the real mutation tools at pinned versions, and fails when any count differs from
the one recorded. It is there to catch a change to Catchwright that loses a catch, credits the
existing tests with one they don't make, or plants a different set of mutants.

For each change, the benchmark checks out the upstream commit, puts back the test files the
authors changed in it as they were before, and runs `catchwright score` twice: with the project's
tests as they then stood, and with the tests Catchwright kept for the change in the studies above.
No agent runs. The kept tests are stored in the repository, so the benchmark checks the measuring,
not the writing.

<!-- proof:bench -->

| Case | Change | Existing tests | With Catchwright's kept tests | Time |
|---|---|---|---|---|
| Go | chi `9f8adb1`: keep the status after an empty `ReadFrom` | 0 of 4 | 4 of 4 | 2.5 min |
| Rust | tempfile `56c5934`: integer overflows and truncation | 2 of 7 | 5 of 7 | 1 min |
| TypeScript | unstorage `5ab2f71`: base keys in the server | 8 of 18 | 18 of 18 | 1 min |
| Java | jsoup `3c8350e2`: credentials across redirect origins | 6 of 16 | 16 of 16 | 2 min |
| Python | sqlite-utils `cfcf5d7`: `analyze_column()` with nulls | 30 of 62 | 58 of 62 | 13 min |
| **Total** | | **46 of 107** | **101 of 107** | |

The counts include each changed region undone as one more planted bug, which the studies above
didn't plant yet, so they differ a little from the tables above. Mutants that can't be built
or run are counted too, and must match: 6 in tempfile and 1 in jsoup. Times are for one machine
with the projects' dependencies already downloaded. The counts come from `bench/cases.json`.

<!-- /proof:bench -->

It runs every Monday and on demand in GitHub Actions, one job per language, and locally with
`npm run bench`. It doesn't run on every push: the five jobs take about 20 minutes of runner time together,
most of it sqlite-utils, whose whole suite runs once per planted bug, and the repository is on GitHub's free plan. [Decision 0012](../decisions/0012-pinned-benchmark/)
gives the reasons. Two more jobs run the three cases from [Catchwright on its own code](#catchwright-on-its-own-code), about 35 minutes of runner time together.

The benchmark found a bug while it was being built. A test class compiled from a test file that
had since been deleted stayed in jsoup's `target/test-classes`, and Maven ran it, so the existing
tests scored 16 of 16 instead of 6 of 16. Catchwright now removes such classes before the existing
tests run.

What to keep in mind:
- Five changes in five projects. A problem that shows only in another project passes.
- It needs GitHub and each project's package registry to be reachable, and each pinned tool to
  still install.

## Fresh agent rounds, 19 December 2026

The rescored tables above reuse tests written weeks earlier. To check that the agent still writes
as well with Catchwright as it now stands, six of those changes, one per language and a second
TypeScript project, were run again from the start: a fresh brief, a fresh agent that couldn't see
the earlier tests or the authors', and `catchwright verify`. All counts use the current scoring.

| Change | Existing tests | Authors' tests | Earlier agent | Fresh agent |
|---|---|---|---|---|
| chi `9f8adb1` (Go) | 0 of 4 | 4 of 4 | 4 of 4 | 4 of 4 |
| tempfile `56c5934` (Rust) | 2 of 7 | 3 of 7 | 5 of 7 | **6 of 7** |
| immer `45a52a7` (TypeScript) | 14 of 21 | 18 of 21 | 20 of 21 | 20 of 21 |
| unstorage `d72c1e5` (TypeScript) | 20 of 61 | 53 of 61 | 54 of 61 | **56 of 60** |
| jsoup `4e381147` (Java) | 12 of 29 | 24 of 29 | **28 of 29** | 27 of 29 |
| sqlite-utils `cfcf5d7` (Python) | 30 of 62 | 46 of 62 | 57 of 62 | 57 of 62 |

The fresh agent caught at least as many as the authors on all six, and against the earlier agent
it was ahead on two, level on three and one behind on one. Every kept file passed 10 of 10 runs
and the suite. On unstorage one credited catch flipped on its recheck and is left out, and the
existing tests scored 20 here against 24 when rescored: its suite is sensitive to a busy machine.

A challenge round then ran on the two changes where the agent said a mutant couldn't be caught.
On tempfile the claim held: the undone change differs only where `usize` is 32 bits. On immer it
was wrong, and the challenger caught it (21 of 21), but only by counting how often immer reads a
value through a proxy, a test a reviewer might well not keep.

The six fresh rounds and two challenges used about 1.2 million tokens.

## Catchwright on its own code

A testing tool should hold up on its own code. The self-test runs Catchwright on three of its own
past changes, in TypeScript: the wording of a report line, where a new TypeScript test file goes in
a workspace, and removing Java test classes left by deleted test files. For each, the test files
written with the change were taken out (except on the first, see below), Catchwright scored the
tests that existed before, a fresh agent wrote tests from its brief, and `catchwright verify`
decided what to keep. The kept tests are stored, and the three changes are now cases in the pinned
benchmark, so every run checks them again.

<!-- proof:self -->

| Change | Tests before it | With the author's tests | With the agent's kept tests | Time |
|---|---|---|---|---|
| `3ca3e9d`: word a single suspected-bug test correctly | 14 of 24 | in the tests before it | 24 of 24 | 4 min |
| `e5e8d75`: keep suggested test paths inside the source's workspace package | 6 of 26 | 22 of 25 | 25 of 25 | 1.5 min |
| `7f065f5`: remove Java test classes left by deleted test files | 2 of 77 | 72 of 76 | 66 of 75 | 17 min |

The author's tests are the ones written with the change; on the first change they are already in
"tests before it", because their old version asserts the old wording and fails on the new code.
A different total after means mutants left out as unsteady or unbuildable. The counts come from
`bench/cases.json`; times are for one machine.

<!-- /proof:self -->

It couldn't run at all at first. Catchwright's tests use Node's own test runner on code compiled
to `dist/`, and only vitest and jest were supported, so Catchwright now supports `node --test`
through StrykerJS's command runner. Running it then found two bugs in Catchwright:

- The agent's brief gave the adapter's run line and ignored the project's own `test` command
  from `.catchwright.json`. The brief now gives the project's command.
- When the new tests' catches were checked against the old tests alone, the new test files were
  moved out of the tree but their compiled copies in `dist/` still ran, so the old tests were
  credited with every catch and all the agent's tests were dropped. Catchwright now deletes what
  `tsc` compiled from a test file it takes out of the tree, as it already did for Java classes.

The benchmark also caught a recording slip. The Java case was first recorded on a busy machine,
where four planted bugs made the tests time out instead of fail, and one counted as caught only
because of that. The first run in GitHub Actions differed on exactly those five, and the counts
are now the ones from that quieter run.

What to keep in mind: three changes, one author, and the agent and Catchwright come from the same
model family as that author. The agent couldn't see the author's tests, but it knows the style.

## Limits of the evidence

- 28 pull requests is a strong signal, not a benchmark. The projects are popular and well tested,
  which may flatter or hurt the agent.
- The integration rounds cover <!-- proof:scope -->16 changes in 6 projects<!-- /proof:scope -->. They show the method holds across a real
  boundary. They don't show how it does on a large service with containers and a slow start.
- Mutation testing measures whether tests notice changes to the code. It doesn't prove the tests
  describe the right behaviour. The review is still yours.
- Some surviving mutants are equivalent: they don't change behaviour. The agent lists the ones it
  believes are equivalent, with a reason, and a second agent tries to catch them before the
  report. The ones left have been tried twice. Read them anyway.
