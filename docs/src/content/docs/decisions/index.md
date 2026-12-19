---
title: Decision records
description: The main design choices in Catchwright, why they were made, and what they cost.
sidebar:
  label: About the records
  order: 0
---

Each record explains one design choice: the problem, the decision, the reasons, the options that
were set aside, and what the choice costs. Read them when you want to know why Catchwright works
the way it does, or before you propose a change to it.

| Record | Decision |
|---|---|
| [0001](0001-mutation-testing-decides/) | Mutation testing on the changed lines decides which tests stay. |
| [0002](0002-drive-an-agent-you-have/) | Catchwright drives a coding agent you already have and calls no model itself. |
| [0003](0003-agent-only-adds-test-files/) | The agent may only add test files, and the working tree is checked afterwards. |
| [0004](0004-no-shell/) | Every command runs as a list of arguments, never through a shell. |
| [0005](0005-undo-each-changed-region/) | Each changed region is undone as one more planted bug. |
| [0006](0006-challenge-cant-be-caught-claims/) | A fresh agent challenges every "can't be caught" claim. |
| [0007](0007-suspected-bugs-need-a-failing-test/) | A suspected bug counts only with a test that fails, kept out of the suite. |
| [0008](0008-recheck-the-deciding-mutants/) | The mutants that decide the score run again, and any that flip are left out. |
| [0009](0009-hunt-when-nothing-survives/) | When the tests already catch everything, the agent hunts for real bugs. |
| [0010](0010-four-gates-in-code/) | Four rules are enforced in code; the rest of the standard is advice. |
| [0011](0011-break-calls-into-other-code/) | Calls into other code on the changed lines are broken as more planted bugs. |
| [0012](0012-pinned-benchmark/) | Five past changes are scored again every week, and every count and mutant must match. |
| [0013](0013-what-counts-as-a-catch/) | Only a test that ran and failed is a catch; credits are rechecked both ways; files are always put back. |
| [0014](0014-catchwright-tests-itself/) | Catchwright supports Node's own test runner and is benchmarked on three of its own past changes. |

## Write a new record

Add a record in the same pull request as the change it explains.

1. Copy the newest record and give it the next number and a short file name.
2. Write the title as the decision itself, in one sentence.
3. Fill in each section. Name the evidence: a page in [the proof](../proof/), a test, or the code
   that enforces the choice.
4. Add a row to the table above.

A record is not edited to say something new. When a later choice replaces it, write a new record
and change the old one's status to name the record that replaced it.
