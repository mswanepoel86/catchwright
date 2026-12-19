---
title: Report and run files
description: The files a run writes, the sections of report.md, and the notes format the agent fills in.
---

Every run writes into a run directory: `.catchwright/runs/<time>/` under the project root, or the
directory given with `--out`. Catchwright treats everything under `.catchwright/` as its own, so
the checks after the agent never count these files as the agent's work.

## Files

| File or folder | Written by | Contents |
|---|---|---|
| `plan.json` | `prepare` | The changed lines, the baseline mutation results, the settings for `verify`, and a snapshot of the working tree. |
| `prompt.md` | `prepare` | The brief the agent reads. |
| `notes.json` | the agent | The agent's notes. See [notes.json](#notesjson). |
| `report.md` | `verify` | The report, as printed. |
| `report.json` | `verify` | The same report as data, with every mutant and its status. |
| `facts.json` | `verify` | Catchwright's results as [OpenClauseSpec facts](../evidence/mutation/v1/), with the evidence id and the commit. Not written when nothing was scored. |
| `kept/` | `verify` | Copies of the kept test files, at their paths in the project, each with `.txt` added to its name so no test runner finds the copy. |
| `dropped/` | `verify` | Copies of the dropped files, named the same way. |
| `suspected/` | `verify` | Suspected-bug tests that failed, didn't build or couldn't run. They are taken out of your working tree. |
| `plan-1.json`, `report-1.md` and so on | `challenge` | An earlier round's files, moved aside before the challenge brief. |

The kept files themselves stay in your working tree. Nothing in the run directory is needed after
you have reviewed the run.

## report.md

Sections appear only when they have something to show.

| Section | What it says |
|---|---|
| Headline | How many new files were kept and how many missed mutants they catch. Or why no agent was needed, or that the change can't be measured. |
| Score table | Per language: mutants caught before, caught after, and newly caught. Undone regions count as mutants. |
| How caught | Appears below the score table when any newly caught mutant was counted via a timeout or because the new tests stopped compiling with the change undone. |
| Undone regions | How many changed regions the tests noticed when each was put back to its old code, before and after. |
| Broken calls | Appears with `--calls`. How many broken calls into other code the tests noticed, before and after. |
| Kept | Each kept file and how many runs it passed. |
| Dropped | Each dropped file and why. A file that fails or breaks the suite comes with its output. |
| Reverted | Existing files the agent changed, which were put back. |
| Your standards | Each [seikika clause](../seikika/) on Catchwright's results, with pass, fail or unknown and the facts it read, and any clause file that breaks the format. |
| Suspected bugs | Where the agent thinks the code is wrong, and what its test showed. A failing test comes with its output. |
| Challenge | How many "can't be caught" claims a second agent proved wrong, and how many stand. |
| Mutants the agent judged equivalent | The claims that stand, with the agent's reasons. |
| Unsteady | How many mutants gave a different result when run again. They are left out of the score. |
| Lost | A warning when mutants the old tests caught are no longer caught. That points at a flaky existing test. |
| Still not caught | Up to 25 surviving mutants, with the replacement code where the tool reports it. |
| Not checked | Changed files in a supported language whose build files weren't found at the root. |
| Footer | The base, the head commit, the number of rounds, the agent's time and the checks' time. |

### Why a file is dropped

| Reason in the report | Meaning |
|---|---|
| not a test file, removed | The agent added a file that isn't a test in a supported language. |
| fails on the current code | It failed on its first run. |
| flaky | It passed at least once, then failed on a later run. |
| breaks the full suite | Each file passed alone, but the full suite failed with the new files present. All new files are dropped. |
| catches no mutant the existing tests missed | Together, the new files catch nothing new. All of them are dropped. |
| the other kept files already catch what it catches | With `--prune`, removing this file lost no newly caught mutant. |

### What a suspected-bug test showed

| Result | Meaning |
|---|---|
| fails on the current code | It failed every run by its own assertion. The code behaves as the agent says. |
| passes on the current code | The suspicion isn't backed. The file is judged like any other new test. |
| failed on some runs only | Flaky. It shows nothing. |
| doesn't build | It shows nothing. |
| couldn't be run | The build tool refused the command. The reason is shown. |
| isn't one of the new test files | The notes name a file the agent didn't add. |

## notes.json

The brief asks the agent to write this file in the run directory:

```json
{
  "criteria": ["Slugs keep digits", "Slugs never end with a dash"],
  "files": ["src/slug.test.ts"],
  "suspected_bugs": [
    { "file": "src/slug.ts", "line": 14, "why": "Trailing dashes are kept when the input ends in a space.", "test": "src/slug.trailing.test.ts" }
  ],
  "equivalent_mutants": [
    { "mutant": "src/slug.ts:9 ConditionalExpression", "why": "Both branches return the same string for every input." }
  ],
  "notes": "Free text for the reviewer."
}
```

Every field is optional. Catchwright reads `suspected_bugs` entries that have `file` and `why`,
and `equivalent_mutants` entries that have `mutant` and `why`. A `test` path must be relative to
the project and can't leave it. A file that is missing or isn't valid JSON counts as empty notes.
Everything in the notes is the agent's claim. Only the test runs are checked.

## report.json

`report.json` starts with `"version": 1`, the version of its format, and follows the JSON Schema at
[report.schema.json](/catchwright/report.schema.json). A change that breaks readers will raise the
version; new fields may appear without one, so ignore fields you don't know. It holds the base, the head commit, the number of runs per file, the verdict with every kept, dropped and
reverted file, each language's mutants before and after with their status, the agent's notes, the
agent's time and exit status, and the challenge result. A mutant's status is one of `killed`,
`timeout`, `survived`, `no_coverage`, `error` or `unsteady`. `killed` and `timeout` count as
caught, `survived` and `no_coverage` as missed, and the other two are left out of the score.
