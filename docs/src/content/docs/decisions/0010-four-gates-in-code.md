---
title: "0010: Four rules are enforced in code; the rest of the standard is advice"
description: Why only four clauses of the test-writing standard are gates, and why projects can't replace them.
sidebar:
  label: 0010 Four gates in code
---

**Status:** accepted, in force since version 0.1.

## Context

The agent is briefed with a standard for tests. Some of its rules can be checked by running
programs. Others, such as testing through the real interface or fitting the project's style, need
judgment.

## Decision

Four clauses are gates, enforced in `src/verify.ts`: the agent only adds test files
(`CW-ADD-ONLY`), each kept file passes every repeated run (`CW-STABLE`), the full suite still
passes (`CW-SUITE`), and the kept files catch a mutant the old tests missed (`CW-EARNS`). The other
clauses are advisory. They go into the brief and into review. A project can add clauses and
replace advisory ones, but a project clause that reuses a gate's id stops the run.

## Reasons

1. A gate the agent could argue its way past would not be a gate. These four are measured by
   running programs, whatever the agent says.
2. The same four gates in every project mean a kept test has passed the same checks everywhere.
3. `AGENTS.md` asks contributors never to weaken a gate to keep more tests.

## Options set aside

- Have an agent judge the advisory clauses. Its verdict would be one more claim to check.
- Let projects replace gates. "Kept" would then mean different things in different projects.

## Costs

- The advisory clauses depend on your review.
- A clause a project marks `gate` is shown to the agent as enforced, but nothing checks it.
