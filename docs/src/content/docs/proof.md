---
title: The proof
description: How Catchwright's approach was tested before it was built, and how version 0.1 did on fresh changes.
---

Before building anything, the approach was tested on real merged pull requests
from well-known open-source projects in five languages. The question was simple:
given only the change and its description, can an agent write tests that catch
at least as many planted bugs on the changed lines as the tests the authors
wrote themselves?

## Method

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

## Results

| | Mutants caught |
|---|---|
| Authors' tests | 363 of 440 (83%) |
| Catchwright-style tests | 398 of 440 (90%) |
| Caught only by the agent | 37 |
| Caught only by the authors | 3 |

- The agent's tests were as good as or better than the authors' on all 28 pull requests.
- They caught bugs the authors' tests missed on 10 of the 28.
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

## Limits of the evidence

- 28 pull requests is a strong signal, not a benchmark. The projects are popular
  and well tested, which may flatter or hurt the agent.
- Mutation testing measures whether tests notice changes to the code. It
  doesn't prove the tests describe the right behaviour; the review is still yours.
- Some surviving mutants are equivalent (they don't change behaviour). The agent
  lists the ones it believes are equivalent, with a reason, so you can check.
