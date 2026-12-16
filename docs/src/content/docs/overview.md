---
title: Catchwright
description: An agent writes tests for your pull request; mutation testing decides which ones you keep.
---

Catchwright adds unit tests to a pull request, and keeps only the tests that
prove their worth. A coding agent you already have (Claude Code, GitHub Copilot
CLI or your own) writes the tests. A mutation-testing tool then plants small
bugs on the lines the pull request changed, and a test file is kept only if it
catches bugs the existing tests let through.

The agent never gets the last word. Catchwright reverts any edit it makes to an
existing file, deletes anything that isn't a test, runs each new test file ten
times, runs the whole suite, and measures the mutation score on the changed
lines before and after.

## Why this, and why now

Agents write more code than people can review, and more tests than anyone
reads. A green test says little: a test that asserts nothing passes too.
Mutation testing measures what a test is worth, by asking whether it notices
when the code is wrong. Catchwright points that measurement at exactly the
lines a pull request changed, gives the misses to an agent as its brief, and
throws away whatever doesn't help.

Lower-level tests are the cheap place to catch bugs. Catchwright strengthens
unit tests before anyone writes another end-to-end test. Integration tests
(across a database, HTTP or the file system) haven't been proven yet, so the
evidence on these pages is for unit tests only.

## What a run gives you

- New test files, already in your working tree, each passing ten runs in a row.
- A report: the mutation score on the changed lines before and after, the files
  kept and dropped (and why), the bugs that still get through, and anything the
  agent thinks may be a real bug in the change.

## Languages

TypeScript and JavaScript, Python, Java, Go and Rust, each with its standard
mutation tool. See [Languages](../languages/).

## Proof

On 28 merged pull requests across those five languages, an agent's tests caught
at least as many planted bugs as the original authors' tests in all 28, and
caught extra bugs in 10. See [The proof](../proof/).
