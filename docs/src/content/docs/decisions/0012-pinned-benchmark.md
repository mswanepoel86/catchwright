---
title: "0012: A pinned benchmark checks Catchwright's own scores every week"
description: Why five past changes are scored again with the real mutation tools on a schedule, and why the benchmark doesn't run on every push.
sidebar:
  label: 0012 Pinned benchmark
---

**Status:** accepted, in force since version 0.1.

## Context

Catchwright's unit tests run every adapter against recorded tool output and small stand-in tools.
They are fast and need no toolchains, but they can't notice when a real mutation tool, a real build
or a real project behaves differently from the recording. The studies in [the proof](../../proof/)
used real projects, but each ran once. A later change to Catchwright could quietly lose a catch, or
credit the existing tests with one they don't make, and nothing would fail.

## Decision

Five past upstream changes, one per language, are scored again with the real mutation tools at
pinned versions: the project's tests as they stood before the authors added theirs, then with the
tests Catchwright kept for the change, which are stored in `bench/kept/`. Every count, and each
mutant's id and status, must match `bench/cases.json`, or the benchmark fails and prints what
changed. Comparing ids too catches a swap that leaves the counts the same. A switch between
killed and timeout isn't a change: both are catches, and which one a mutant gets can depend on
how busy the runner is (added 21 December 2026, after a weekly run failed on that alone). `npm run bench`
runs it locally. `.github/workflows/bench.yml` runs it weekly and on demand, one job per case.

## Reasons

1. It checks the part every result rests on: which mutants are planted, and which ones the tests
   catch. A drop, a rise and a different set of mutants each fail with their own message.
2. Exact counts, not a threshold. A rise in the existing tests' score can mean a false catch,
   which flatters every report, so it fails as loudly as a drop.
3. Weekly, not on every push. The five cases take about 20 minutes of runner time together, and
   the repository runs on GitHub's free plan. A weekly run costs about two hours a month of the 2,000 free minutes.
4. It found a real bug while it was built: a Java test class compiled from a deleted test file
   stayed in `target/test-classes`, and Maven ran it, so jsoup's existing tests scored 16 of 16
   instead of 6 of 16. Catchwright now removes such classes before the existing tests run.

## Options set aside

- Run it on every push. Too many minutes on the free plan for a check that rarely changes.
- Run the agent too. Agents aren't deterministic and cost a run each time, so the benchmark would
  fail for reasons that aren't Catchwright's. The stored kept tests stand in for the agent.
- A score threshold, such as "at least 80%". It would let a lost catch through as long as the
  total stayed above the line.

## Costs

- Five changes in five projects. A bug that shows only in another project or language passes.
- An upstream commit that disappears, or a pinned tool that can no longer be installed, fails the
  benchmark until the case is replaced.
- A change that is meant to move a count needs `npm run bench -- --update` and a reason in the
  commit.
