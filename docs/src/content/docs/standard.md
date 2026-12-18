---
title: Test-writing standard
description: The clauses the agent is briefed with, which ones Catchwright enforces, and the file format for your own.
---

Catchwright briefs the agent with a written standard for tests. Each clause says what good looks
like, why, and how it is checked, with worked examples. The standard ships in
`standards/tests.yaml` in the Catchwright package. A project adds clauses in
`.catchwright/standards.yaml`; see [Add your own standard](../add-your-own-standard/).

## Built-in clauses

A clause at level `gate` is enforced in code: a test that breaks it is not kept, whatever the agent
says. A clause at level `advisory` goes into the brief and into your review. Catchwright can't
check it mechanically.

| Id | Level | Title | How it is checked |
|---|---|---|---|
| `CW-ADD-ONLY` | gate | The writer only adds test files | The working tree is compared before and after the agent. Edits to existing files are reverted, and new files that aren't tests are removed. |
| `CW-STABLE` | gate | Kept tests pass every time | Each new test file runs `runs` times (10 by default). One failure drops it. |
| `CW-SUITE` | gate | The whole suite still passes | The full suite runs once after the repeated runs. A failure drops the new files. |
| `CW-EARNS` | gate | Every kept test catches a bug the old tests missed | The mutation tool runs on the changed lines before and after, and the results are compared mutant by mutant. |
| `CW-BEHAVIOUR` | advisory | Test what the code promises, through its real interface | A reviewer asks whether a user of the code could write the same calls. |
| `CW-EXACT` | advisory | Assert exact values where behaviour is defined | The mutation score on the changed lines. |
| `CW-REQUIREMENTS` | advisory | Tie tests to what the change is for | A reviewer maps test names back to the acceptance criteria. |
| `CW-TRUTH` | advisory | Never assert a bug | A suspected bug gets its own failing test, which Catchwright runs alone and keeps out of the suite. |
| `CW-HERMETIC` | advisory | No clock, network, randomness or order dependence | The repeated runs of `CW-STABLE` catch most of what slips through. |
| `CW-HOUSE-STYLE` | advisory | Fit in with the project's own tests | A reviewer compares the test with the neighbouring test files. |

The full text, with reasons and examples, is in
[`standards/tests.yaml`](https://github.com/mswanepoel86/catchwright/blob/main/standards/tests.yaml).

## File format

The file is YAML with a top-level `clauses` list. Each clause has these fields:

| Field | Type | Required | Meaning |
|---|---|---|---|
| `id` | string | yes | A unique id. Reuse a built-in advisory id to replace that clause. |
| `level` | `gate` or `advisory` | yes | Use `advisory` for your own clauses. Only Catchwright's four gates are enforced. |
| `title` | string | yes | One line, shown as the clause's heading in the brief. |
| `statement` | string | yes | What a good test does. |
| `why` | string | yes | Why it matters. Shown in the brief. |
| `check` | string | yes | How it is checked: by a tool or by a reviewer. |
| `examples` | list | no | Worked examples. Each has `situation`, `expect` (`pass` or `fail`) and `reason`. |

The brief shows each clause's id, title, level, statement and reason, plus the first passing and
the first failing example.

## Rules

- The built-in clauses come first, then the project's, in file order.
- A project clause with the id of a built-in advisory clause replaces it.
- A project clause with the id of a built-in gate stops the run with an error.
- A missing or empty required field stops the run with an error that names the file and the
  clause number.
