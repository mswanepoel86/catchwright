---
title: "0002: Catchwright drives a coding agent you already have and calls no model itself"
description: Why Catchwright runs Claude Code, Copilot CLI or your own command instead of calling a model API.
sidebar:
  label: 0002 Drive an agent you have
---

**Status:** accepted, in force since version 0.1.

## Context

Writing good tests needs an agent that can read a project, edit files and run commands. Many teams
already pay for such an agent and have signed in to it. Catchwright's job is to brief that agent
and check its work.

## Decision

Catchwright calls no model and makes no network calls. `run` starts an agent's own command line
tool, Claude Code or GitHub Copilot CLI, or a command you configure, with the path of the brief on
its command line. `prepare` and `verify` let any other agent work in between. The code is in
`src/agents.ts`.

## Reasons

1. Catchwright holds no key and has no account. The agent runs on the subscription or key you
   already have, under the terms you already accepted.
2. Nothing leaves your machine because of Catchwright. Your agent talks to its own service as it
   always does.
3. The checks don't depend on which agent wrote the tests, so a new or better agent works without a
   change to Catchwright.
4. The brief is a file, so you can read exactly what the agent was told.

## Options set aside

- Call a model's API directly. Catchwright would need to store a key, run its own tool loop and
  make network calls.
- Run as a hosted service. Your code would have to be uploaded.

## Costs

- The agent's command line tool must be installed and signed in before a run.
- Results vary with the agent and the model you choose.
- For a command of your own, Catchwright can't deny any tools. The checks afterwards still apply.
