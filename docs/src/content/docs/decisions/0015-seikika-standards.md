---
title: "0015: Catchwright reads seikika standards and decides clauses on its own results"
description: Why Catchwright reads a project's seikika files directly, which standards reach the brief, and why a clause on Catchwright's results can fail the command.
sidebar:
  label: 0015 seikika standards
---

**Status:** accepted, in force since version 0.1.

## Context

Catchwright's standard borrowed seikika's clause style, but it never read a project's own seikika
standards. A team that keeps its rules for tests in seikika had to copy them into
`.catchwright/standards.yaml` to brief the agent. A CI job couldn't fail on a score either: every
command exited 0 when it finished, whatever the tests caught.

Seikika keeps standards two ways. Portable clauses follow OpenClauseSpec: six fields, decided on a
JSON object of facts under a named evidence contract. The portal manifest holds scorecards, whose
checks run over the portal's catalog, and rubrics, questions a reviewer answers with examples.

## Decision

1. Catchwright reads seikika's files itself: clauses, guides, and the manifest with its local
   includes. It doesn't run the seikika binary.
2. The clauses and rubric questions about tests go into the brief: the top six clauses and four
   questions, ranked by how much they say about tests, and the rest named.
3. Catchwright reports its results as facts under its own evidence contract,
   `https://mswanepoel86.github.io/catchwright/evidence/mutation/v1`, and writes them to
   `facts.json`. A clause on that contract is decided on every `run`, `verify` and `score`.
4. A failing clause at trial `gate` makes the command exit with 3, after the report is written.
   Unknown never fails it.
5. The clause reader follows OpenClauseSpec 0.3.0-draft.1 exactly and passes all of its
   conformance cases.

## Reasons

1. Not needing the binary keeps Catchwright's install a Node.js clone. The files are the
   standard; the binary is one way to check them.
2. Six clauses and four questions keep the brief about the change. Seikika's own repository has
   112 clauses and 56 rubric questions, and a brief with all of them would bury the task.
3. A clause on Catchwright's facts is the fail-on-score gate users asked for, written in a format
   the team already reviews, rather than a new option with its own syntax.
4. Exit 3 is new, so a job that relied on 0 still passes unless the project adds such a clause.

## Consequences

- Scorecards and packages from GitHub or a registry aren't read. `doctor` names the packages.
- A clause on another tool's evidence reaches the brief but is never decided.
- If OpenClauseSpec changes in a later draft, Catchwright stays on 0.3.0-draft.1 until it is
  checked against the new conformance cases.
