---
title: Getting started
description: Check your tools, score your existing tests, then run Catchwright on a branch and review what it kept.
---

This tutorial runs Catchwright once on a branch of your own project. At the end you have new test
files in your working tree, a report that says why each one was kept, and a run directory with
everything else.

The output on this page is an example from a small TypeScript change. Your file names and numbers
will differ.

## Before you start

You need:

- Node.js 22 or newer.
- A git checkout of your project, on the branch with the change. The project's own test suite must
  pass. Use a checkout you can throw away, as [Run it on code you trust](#run-it-on-code-you-trust)
  explains.
- Your project's test runner and its language's mutation tool:

| Language | Test runner | Mutation tool | Install |
|---|---|---|---|
| TypeScript, JavaScript | vitest, jest or `node --test` | StrykerJS | `npm i -D @stryker-mutator/core @stryker-mutator/vitest-runner` (or `jest-runner`; Node's own runner needs only the core) |
| Python | pytest | cosmic-ray | `pip install cosmic-ray` |
| Java (Maven) | JUnit 4 or 5 | PIT | Maven fetches it on the first run |
| Go | go test | Gremlins 0.9 or newer | `go install github.com/go-gremlins/gremlins/cmd/gremlins@latest` |
| Rust | cargo test | cargo-mutants | `cargo install --locked cargo-mutants` |

- An agent command line tool, signed in: `claude` (Claude Code) or `copilot` (GitHub Copilot
  CLI). Catchwright runs it with whatever subscription it is signed in with. It never asks for or
  stores a key. To use another agent, see [Use any agent](../use-any-agent/).

### Run it on code you trust

Catchwright is not a sandbox. The agent gets a shell and can write anywhere you can. Catchwright
denies Claude Code and Copilot CLI only a short list of commands (`git`, `curl`, `wget`, `ssh`,
`scp`, `npm publish`, `gh`), and a command of your own gets no limits. Every program it starts
inherits your environment, secrets included, and your project's own build and tests run as you.
Its clean-up after the agent covers only files git sees. Run it on code you trust, in a
disposable checkout or clone, ideally in a container or CI runner with no secrets in the
environment. [Limits](../limits/#trust-and-safety) gives the details.

## 1. Install Catchwright

Catchwright isn't on npm yet; the npm package comes later. Install it from a clone:

```sh
git clone https://github.com/mswanepoel86/catchwright
cd catchwright
npm ci
npm run build
npm link
```

`npm link` puts the `catchwright` command on your PATH. Check it with `catchwright --version`.

## 2. Check that the tools are ready

From the top level of your project's repository, run:

```sh
catchwright doctor
```

`doctor` prints one line per language. A language with a project at the root shows `ready` and its
mutation tool, or `missing tools` with the command that installs each one.

```text
typescript: missing tools
  - @stryker-mutator/core: npm install --save-dev @stryker-mutator/core @stryker-mutator/vitest-runner
  - @stryker-mutator/vitest-runner: npm install --save-dev @stryker-mutator/vitest-runner
python: no project found
java: no project found
go: no project found
rust: no project found
```

Run the install command it prints, then run `doctor` again until your language shows
`typescript: ready (StrykerJS)`. While a tool is missing, `doctor` exits with status 1.

## 3. Commit your change

Commit the change you want tests for. Catchwright compares your working tree with the base
commit, so uncommitted edits count as part of the change. When the agent edits a tracked file,
Catchwright restores that file from the last commit, which would also throw away your own
uncommitted edits to it.

If you stop a run with Ctrl-C, Catchwright puts back any file it had changed for the run, such as
a planted bug, before it exits. If the process is killed outright, the next command refuses to
start and names the files. Run `catchwright restore` to put them back.

## 4. Score the tests you have

```sh
catchwright score --base origin/main
```

`score` runs the mutation tool on the changed lines and undoes each changed region once. No agent
runs. The result is the share of planted bugs your existing tests catch:

```text
typescript: the existing tests catch 2 of 4 mutants on the changed lines (50%)
```

Two planted bugs got through. Those are what the agent will be asked to catch. If the existing
tests already catch everything, `run` still briefs the agent to look for real bugs. See
[A bug hunt when nothing survives](../how-it-works/#a-bug-hunt-when-nothing-survives).

## 5. Run the agent and the checks

```sh
catchwright run --base origin/main --issue issue.md
```

`--issue` is optional. It names a file with the text of the issue or pull request description.
Tests written from the requirement catch more than tests written from the code alone.

Progress goes to standard error, one line per step:

```text
catchwright: typescript: running the existing tests
catchwright: typescript: the existing tests pass (4210 ms)
catchwright: typescript: StrykerJS on 1 changed file(s)
catchwright: typescript: existing tests catch 2 of 4 mutants (38004 ms)
catchwright: brief written to /work/app/.catchwright/runs/2026-12-18T09-12-03-511Z/prompt.md
catchwright: round 1: claude is writing tests for 2 surviving mutant(s)
catchwright: 1 new test file(s) to check
catchwright: src/slug.test.ts: passed 10 of 10 runs
catchwright: typescript: the full suite passes with the new tests (4388 ms)
catchwright: [typescript] running 2 result(s) that decide the score again
catchwright: typescript: StrykerJS: the tests now catch 4 of 4 mutants (40112 ms)
```

When it finishes, the report goes to standard output:

```text
## Catchwright

1 new test file(s) catch 2 of the 2 mutant(s) the existing tests missed.

| Language | Caught before | Caught after | Newly caught |
|---|---|---|---|
| typescript | 2 of 4 (50%) | 4 of 4 (100%) | 2 |

Each changed region was also undone, back to its old code, as one more planted bug. The tests noticed 0 of 1 before and 1 of 1 after.

### Kept

- `src/slug.test.ts` (passed 10 of 10 runs)

<sub>Base origin/main, head 3f2a9c1d7e4b, 1 round(s), agent claude 94 s, checks 141 s.</sub>
```

The exit status is 0 whenever the run finished, whatever it kept. It is 1 on an error and 2 on a
mistake in the command line.

## 6. Review and commit

The kept file is now in your working tree, next to your code. Read it as you would read a
colleague's test, then commit it if you agree with it. [Review a run](../review-a-run/) lists what
to check, including suspected bugs and the mutants the agent says can't be caught.

Add the run directory to `.gitignore` once:

```text
.catchwright/runs/
```

## Next steps

- Change the defaults for your project in [`.catchwright.json`](../configuration/).
- Write tests across a real database or server: [Integration tests](../integration-tests/).
- Run it on every pull request: [Run in CI](../run-in-ci/).
- If a step failed, find the message in [Troubleshooting](../troubleshooting/).
