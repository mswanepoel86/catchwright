---
title: Troubleshooting
description: Find the message or symptom you see, check the cause, and recover.
---

Find the message you see, run the check, then run the original command again. Messages are shown
as Catchwright prints them after `catchwright:`. Parts in angle brackets vary.

## Before the agent runs

| Message or symptom | Check | Recover |
|---|---|---|
| `<lang>: missing tools` with a list | Run `npx catchwright doctor`. | Run the install command printed under each missing tool, then run `doctor` again. |
| `no changed source files in a supported language (test files are not mutated)` | Run `git diff --stat <base>` and check that the change touches source files, not only tests, docs or config. | Pass the right `--base`. A change that only touches tests has nothing for Catchwright to mutate. |
| `skipped <file>: its language's build files weren't found at the repo root` | Look for the build file at the root: `package.json` with vitest or jest, a Python marker such as `pyproject.toml`, `pom.xml`, `go.mod` or `go.work`, or `Cargo.toml`. | Run from the project root, or pass `--root`. See [Languages](../languages/). |
| `<lang>: the test suite fails before any change` | Run your own test command and read the failure in the message. | Fix the suite, or set `languages.<lang>.suite` in `.catchwright.json` to a narrower command that passes here. |
| `git diff ... failed: ... unknown revision` | Run `git rev-parse <base>`. | Fetch the base with `git fetch origin`, or pass a `--base` that exists locally. |
| The change includes files you didn't touch | Check whether the base branch moved on after you branched. Without `--head`, Catchwright compares the base commit with your working tree. | Rebase onto the base, or pass `--base $(git merge-base origin/main HEAD)`. |
| `doctor` prints `typescript: no project found` in a JavaScript project | Check the `test` script, dev dependencies and config files of the root `package.json` for vitest or jest. | Set up vitest or jest. Catchwright finds a TypeScript project only through one of them. Other runners aren't supported in 0.1. |
| `.catchwright.json: <key> must be ...` | Open `.catchwright.json` and find the key. | Fix the value. [Configuration](../configuration/#invalid-values) lists each rule. |
| `.catchwright/standards.yaml clause <n>: ...` | Open the clause the message names. | Fix the field, or rename a clause that reuses a built-in gate's id. See [Test-writing standard](../standard/#rules). |

## While the agent runs

| Message or symptom | Check | Recover |
|---|---|---|
| `spawn claude ENOENT` or `spawn copilot ENOENT` | Run `claude --version` or `copilot --version`. | Install the agent's command line tool and sign in, or choose another with `--agent`. |
| `agent "command" needs a command` | Check `command` in `.catchwright.json`. | Add the command as a list of arguments. See [Use any agent](../use-any-agent/#run-your-own-command). |
| `the agent exited with <code>; checking whatever it wrote` | Read the agent output in the log. A signed-out agent or a used-up quota often shows here. | Sign in again, or wait for the quota. Catchwright still checks the files the agent wrote. |
| `the agent timed out; checking whatever it wrote` | Look at how long your suite takes. The agent runs tests too. | Raise `agentTimeoutMinutes`. |

## While checking the tests

| Message or symptom | Check | Recover |
|---|---|---|
| `the test command for <file> was refused before any test ran` | Read the command and the error in the message. The build tool refused it, so no test ran. | Set `languages.<lang>.test` in `.catchwright.json`, then run `catchwright verify --out <dir>` again. The file is left in place. |
| `<file> was there before and changed; it's untracked, so it can't be restored` | Run `git status`. | Restore the file yourself. Commit or stash untracked work before a run. |
| You lost an uncommitted edit | Catchwright restores a tracked file the agent edited from the last commit. | Commit your change before each run. Recover the edit from your editor's history if you can. |
| `Warning: <n> mutant(s) caught before are no longer caught` | Run the existing tests a few times. | One of the existing tests is flaky. Fix it before you trust the score. |
| A mutation run stops at the time limit | Check `timeoutMinutes`, 30 by default. | Raise it, or narrow the suite with a `suite` entry. |

## After the run

| Message or symptom | Check | Recover |
|---|---|---|
| `The mutation tool made no mutants on the changed lines, so Catchwright can't measure this change` | Look at the diff. A rename or a moved value often gives the tool nothing to change. | Review the tests for this change by hand. |
| `no new test earned its place` | Read `Dropped` in the report for each file's reason. | See [Review a run](../review-a-run/#3-look-at-what-was-dropped-and-reverted). Try `--rounds 2` or an `--issue` file. |
| `verify needs --out` or `challenge needs --out` | Find the directory `prepare` printed. | Pass it with `--out`. |
| `challenge needs a run directory that verify has checked (no report.json)` | Look for `report.json` in the directory. | Run `verify --out <dir>` first. |
| `unsupported plan version` | The plan came from another version of Catchwright. | Run `prepare` again with the version you have. |

## Get help

Open an issue on GitHub with the Catchwright version, your language and its tools' versions, the
exact command, and the end of the output. Leave out code and data you can't share. Report a
security problem privately, as `SECURITY.md` in the repository says.
