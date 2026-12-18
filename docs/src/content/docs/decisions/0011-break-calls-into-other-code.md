---
title: "0011: Calls into other code can be broken as more planted bugs, off by default"
description: Why Catchwright can leave out, reorder or stop awaiting calls on the changed lines, and why it doesn't by default.
sidebar:
  label: 0011 Break calls into other code
---

**Status:** accepted, in force since version 0.1.

## Context

Unit tests often stub the code a change calls, or check only that a call was made. Such tests pass
even when the call is left out, gets its arguments in the wrong order, or is no longer awaited.
Mutation tools mostly change values and conditions inside a function, so they rarely ask about the
call itself.

## Decision

With `--calls` (or `"calls": true`), each call on a changed line into code defined outside the
file is broken in up to three ways: left out when it is a statement of its own, its first two
arguments swapped when they are plain values of one kind, and its `await` dropped in TypeScript and
Python. At most 12 per language (`callLimit`). Each runs the suite like an undone change and is
shown to the agent with a request for a test that checks the call's effect on the other side. The
code is in `src/boundary.ts`. The check is off by default.

## Reasons

1. A bar was set before the check was built: at least 5 more catches from a new agent round, on
   the changes where Catchwright's earlier tests miss a broken call. On 11 changes, the existing
   tests missed 6 of 13 broken calls, but Catchwright's earlier tests caught 12, leaving one. See
   [the proof](../../proof/#calls-into-other-code).
2. On by default, every run would pay up to 12 more suite runs before the agent and 12 after, for
   almost no new catches.
3. Off by default, it still answers a useful question with `score`: do this project's own tests
   check the calls a change makes?

## Options set aside

- On by default. The measurement didn't earn it.
- Drop the check. It costs nothing when off, and it names real gaps in existing tests.
- Swap any two arguments in every language. In Java, Go and Rust a swap of two variables almost
  never builds, so only literals are swapped there.

## Costs

- Calls are found by reading the code, not with a compiler, so an unusual call can be missed and a
  local helper can be taken for a call into other code.
- A left-out call that makes the code fail to build counts as an error and says nothing.
