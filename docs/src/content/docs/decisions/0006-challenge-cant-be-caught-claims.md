---
title: "0006: A fresh agent challenges every \"can't be caught\" claim"
description: Why surviving mutants the agent calls equivalent go to a second agent before the report.
sidebar:
  label: 0006 Challenge the claims
---

**Status:** accepted, in force since version 0.1.

## Context

When mutants survive, the agent often says that no test can catch them because they don't change
behaviour. Deciding whether two programs behave the same is impossible in general, so these claims
can't be checked by a tool. Left alone, they end up in the report for a reviewer to read.

## Decision

After the agent's rounds, when it claimed that some surviving mutants can't be caught, `run`
briefs a fresh agent with the survivors and the claims and asks it to prove the claims wrong. Its
tests go through the same checks. The report says how many claims were wrong and how many stand.
This is on by default. `--no-challenge` or `"challenge": false` turns it off, and
`catchwright challenge` does the same step for `prepare` and `verify`.

## Reasons

1. On 7 real changes, 16 of 31 claims were wrong: a second agent caught the mutant. See
   [the proof](../../proof/#challenging-cant-be-caught).
2. Framing matters more than a second try. On 4 of those changes, a plain extra round without the
   claims caught 24 mutants where the challenge round caught 35.

## Options set aside

- Accept the agent's claims. About half were wrong.
- Run a plain extra round. It caught fewer.

## Costs

- One more agent run on a change with claims.
- The claims that stand have been made by two agents. They are still claims.
- Seven changes is a small sample, and most of the gain came from one large change.
