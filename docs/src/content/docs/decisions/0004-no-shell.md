---
title: "0004: Every command runs as a list of arguments, never through a shell"
description: Why test, suite, mutation and agent commands are argument lists in code and in .catchwright.json.
sidebar:
  label: 0004 No shell
---

**Status:** accepted, in force since version 0.1.

## Context

Catchwright runs many programs: the test runner, the mutation tool, git and the agent. Their
arguments include file paths, branch names and text that comes from the change under review.

## Decision

Every command is a list of arguments that Catchwright starts directly, without a shell
(`src/exec.ts`). The commands in `.catchwright.json` are lists of strings too. When a command runs
past its time limit, Catchwright stops it, and on Linux and macOS every process it started too.

## Reasons

1. A file name with a space, a quote or a `;` in it is passed as one argument and can't run
   anything else.
2. A command behaves the same whatever shell the machine has.
3. The rule is simple to check in review: `AGENTS.md` asks adapters to run every command as an
   argument list.

## Options set aside

- Accept command strings in the configuration. Pipes and `&&` would work, but quoting would differ
  by shell and a crafted path could run another command.

## Costs

- Pipes, `&&`, globbing by the shell and `$VARIABLES` don't work in `.catchwright.json`. Put such
  steps in a script and give the script as the command.
