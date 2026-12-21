---
title: CLI reference
description: Every catchwright command and option in version 0.1, with defaults, output and exit status.
---

This page describes `catchwright` 0.1. It follows `src/cli.ts`, and the docs build fails when an
option in the code is missing here. Run `catchwright --help` to see the usage text of the
version you have installed.

```text
catchwright <command> [options]
```

| Command | What it does |
|---|---|
| [`run`](#catchwright-run) | Prepares the brief, runs the agent, checks its tests and writes the report. |
| [`prepare`](#catchwright-prepare) | Writes the agent's brief and stops, so you can run any agent yourself. |
| [`verify`](#catchwright-verify) | Checks what an agent wrote after `prepare` and writes the report. |
| [`challenge`](#catchwright-challenge) | After `verify`, writes a brief for a fresh agent to catch what the last one said can't be caught. |
| [`score`](#catchwright-score) | Reports how many planted bugs the existing tests catch on the changed lines. |
| [`doctor`](#catchwright-doctor) | Reports which languages are found and which tools are missing. |
| [`restore`](#catchwright-restore) | Puts back files a run that was killed outright left changed. |

## Output and exit status

The report and each command's result go to standard output. Progress lines go to standard error,
each starting with `catchwright:`. An error prints one `catchwright:` line with the message.

| Exit status | Meaning |
|---|---|
| 0 | The command finished. For `run` and `verify` that holds whatever was kept, including nothing. |
| 1 | An error stopped the command, for example a failing suite or a missing tool. `doctor` also exits with 1 when a language it found is missing a tool. `run` exits with 1 after its report when the agent failed and wrote no test file, for example on a wrong or expired key. |
| 2 | The command line was wrong: an unknown command or option, an extra argument after the command, or a bad value. Running `catchwright` with no command prints the usage text and exits with 2. |
| 3 | `run`, `verify` or `score` finished, and a [seikika clause](../seikika/) on Catchwright's results, at trial `gate`, failed. The report is written first. |
| 128 + signal | The run was stopped (130 for Ctrl-C, 143 for a kill). Files it had changed in place are back as they were. |

`catchwright --help` and `catchwright -h` print the usage text and exit with 0. `catchwright
--version` prints the version and exits with 0.

## catchwright run

```sh
catchwright run --base origin/main --issue issue.md
```

Runs the whole loop: [`prepare`](#catchwright-prepare), the agent, [`verify`](#catchwright-verify),
more rounds if `--rounds` allows, then a [challenge round](../how-it-works/#challenging-cant-be-caught)
when the agent claimed some mutants can't be caught. Later rounds stop early when a round keeps no
file or nothing survives.

When the existing tests already catch every mutant, `run` briefs the agent to look for real bugs
instead, unless `--no-hunt` is set. When the mutation tool makes no mutants at all, no agent runs
and the report says the change can't be measured this way.

If the agent exits with an error or times out, Catchwright logs the end of its output and checks
whatever it wrote.

Options: `--base`, `--head`, `--issue`, `--agent`, `--model`, `--runs`, `--kind`, `--rounds`,
`--prune`, `--no-challenge`, `--no-undo`, `--calls`, `--no-hunt`, `--rechecks`, `--out`,
`--root`.

## catchwright prepare

```sh
catchwright prepare --base origin/main --out /tmp/cw
```

Checks the tools and the suite, runs the mutation tool on the changed lines, and writes
`prompt.md` and `plan.json` into the run directory. It prints where the brief is and the `verify`
command to run next. When there is nothing to catch, it says why instead. Give the brief to any
agent; see [Use any agent](../use-any-agent/).

`prepare` stores `--runs`, `--kind`, `--rechecks` and the timeout in `plan.json`, so `verify` uses
the values you gave here.

Options: `--base`, `--head`, `--issue`, `--runs`, `--kind`, `--no-undo`, `--calls`,
`--no-hunt`, `--rechecks`, `--out`, `--root`.

## catchwright verify

```sh
catchwright verify --out /tmp/cw
```

Reads `plan.json` from the run directory and checks the working tree against the snapshot taken
by `prepare`. It reverts edits to existing files, removes new files that aren't tests, runs each
suspected-bug test on its own, runs each new test file `runs` times, runs the full suite, and runs
the mutation tool again. It writes `report.md` and `report.json` and prints the report.

`--out` is required. `--prune` applies here. The other values come from `plan.json`.

## catchwright challenge

```sh
catchwright challenge --out /tmp/cw --issue issue.md
```

Use it after `verify`, when the report lists mutants the agent judged equivalent. It moves the
round's files aside as `plan-1.json`, `prompt-1.md`, `notes-1.json`, `report-1.md` and
`report-1.json`, and writes a new brief that hands the surviving mutants and the agent's claims to
a fresh agent. Run your agent on the new brief, then run `verify --out` again.

It prints `Nothing to challenge` when the agent made no claims or every mutant is already caught.
`--out` is required and must be a directory that `verify` has checked. Pass `--issue` again to put
the issue text in the new brief.

## catchwright score

```sh
catchwright score --base origin/main
```

Prints, per language, how many mutants on the changed lines the existing tests catch, with the
share as a percentage. Each changed region is also undone and counted, unless `--no-undo` is set,
and with `--calls`, calls into other code on the changed lines are broken and counted too.
No agent runs and no files are written. `score` doesn't check first that the suite passes or that
the tools are present; `run` and `prepare` do.

With `--json`, `score` prints one JSON object instead, for a script or a CI step to read. Each
language has its counts and every mutant with its status:

```json
{
  "langs": [
    {
      "lang": "go",
      "tool": "gremlins",
      "caught": 4,
      "missed": 0,
      "errors": 0,
      "unsteady": 0,
      "mutants": [
        { "id": "middleware/wrap_writer.go:223:7:CONDITIONALS_NEGATION", "status": "killed" },
        { "id": "undo:middleware/wrap_writer.go:222", "status": "killed" }
      ]
    }
  ]
}
```

The example is shortened to two mutants: one from the mutation tool and the changed region undone. A status is `killed`, `survived`,
`no_coverage`, `timeout`, `error` or `unsteady`. With no changed source file in a supported language,
`langs` is empty.

Options: `--base`, `--head`, `--no-undo`, `--calls`, `--json`, `--root`. `score` has no baseline to
recheck against, so `--rechecks` is a usage error here.

## catchwright doctor

```sh
catchwright doctor
```

For each of the five languages, prints `no project found`, `ready` with the mutation tool's name,
or `missing tools` followed by each missing tool and the command that installs it. It looks only
at the project root. A Java project built with Gradle is named as found but not supported, since
0.1 supports Maven only. The exit status is 1 when any language it found is missing a tool, so a
CI step can stop there.

Options: `--root`.

## catchwright restore

```sh
catchwright restore
```

Catchwright plants bugs by changing source files in place, and moves test files aside while it
checks them. When a run is stopped with Ctrl-C, a kill or a hang-up, or ends with an error, it
puts those files back before it exits. A process killed outright (`kill -9`, a lost machine) can't
do that, so each change is also recorded under `.git/catchwright-keep/`. While such a record is
there, every other command except `doctor` refuses to start and names the files. `restore` writes
them back as they were before that run and removes the record. If you have edited one of those
files since, check `git diff` first.

Options: `--root`.

## Options

Each option overrides the [`.catchwright.json`](../configuration/) key of the same name, and the
key overrides the default.

| Option | Value | Default | Config key | Meaning |
|---|---|---|---|---|
| `--base` | git ref | `origin/main` | `base` | The commit to compare against. |
| `--head` | git ref | the working tree | | The commit the change ends at. With it, the change is what `--head` added since it left `--base`. Without it, the change is every difference between `--base` and your working tree. Tests always run in the working tree, so check out `--head` first. |
| `--issue` | file path | none | | A file with the issue or pull request text. It goes into the brief, cut at 12,000 characters. |
| `--agent` | `claude`, `copilot` or `command` | `claude` | `agent` | Which agent `run` drives. `command` runs the `command` list from the config. |
| `--model` | name | the agent's own | `model` | Passed to the agent's command line tool. |
| `--runs` | whole number, 1 or more | 10 | `runs` | How many times in a row each new test file must pass. |
| `--kind` | `unit` or `integration` | `unit` | `kind` | The kind of test the brief asks for. See [Integration tests](../integration-tests/). |
| `--rounds` | whole number, 1 or more | 1 | `rounds` | Agent rounds in `run`, each aimed at what still survives. |
| `--prune` | | off | `prune` | Drops each kept file that catches nothing the other kept files don't. Costs one mutation run per kept file. |
| `--no-challenge` | | challenge on | `challenge` | Skips the challenge round in `run`. |
| `--no-undo` | | undo on | `undo` | Skips undoing each changed region as a planted bug. |
| `--calls` | | off | `calls` | Also breaks calls into other code on the changed lines (a call left out, two arguments swapped, an await dropped), each as one more planted bug. See [Calls into other code](../how-it-works/#calls-into-other-code). |
| `--no-hunt` | | hunt on | `hunt` | When the existing tests catch every mutant, stops there instead of briefing the agent to look for real bugs. |
| `--rechecks` | whole number, 0 or more | 1 | `rechecks` | Extra runs of the mutants the new tests are credited with, with the new tests and again with the old tests alone. A mutant whose result changes, that no rerun confirms, or that the old tests catch on their own is left out of the score. 0 turns this off. Not for `score`. |
| `--json` | | off | | `score` only: prints the result as JSON. See [catchwright score](#catchwright-score). |
| `--out` | directory | `.catchwright/runs/<time>` | | The run directory. Required for `verify` and `challenge`. |
| `--root` | directory | the current directory | | The project root, which must be the git repository's top level. `.catchwright.json` is read from here. |
| `-h`, `--help` | | | | Prints the usage text. |
| `--version` | | | | Prints the version. |

A value that is out of range, such as `--runs 0` or `--kind e2e`, is a usage error with exit
status 2.

Some settings exist only in the configuration file: `command`, `undoLimit`, `callLimit`, `timeoutMinutes`,
`agentTimeoutMinutes` and the per-language commands under `languages`.

## Environment

Catchwright reads no settings of its own from the environment. The tools it runs inherit your
environment, so `PATH`, `VIRTUAL_ENV` for Python and `GOFLAGS` for Go apply as usual.
