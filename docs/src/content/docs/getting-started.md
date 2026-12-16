---
title: Getting started
description: Run Catchwright on a branch with the agent you already use.
---

## What you need

- Node.js 20 or newer (22 to develop Catchwright itself).
- A git checkout of your project, on the branch with the change.
- Your project's own test runner, and its language's mutation tool:

| Language | Test runner | Mutation tool | Install |
|---|---|---|---|
| TypeScript, JavaScript | vitest or jest | StrykerJS | `npm i -D @stryker-mutator/core @stryker-mutator/vitest-runner` (or `jest-runner`) |
| Python | pytest | cosmic-ray | `pip install cosmic-ray` |
| Java (Maven) | JUnit 4 or 5 | PIT | fetched through Maven on first run |
| Go | go test | Gremlins 0.9+ | `go install github.com/go-gremlins/gremlins/cmd/gremlins@latest` |
| Rust | cargo test | cargo-mutants | `cargo install cargo-mutants` |

- An agent CLI, signed in: `claude` (Claude Code) or `copilot` (GitHub Copilot
  CLI). Catchwright uses whatever subscription that CLI is signed in with; it
  never asks for or stores a key.

Check what's ready:

```sh
npx catchwright doctor
```

## First run

From the project root, on your branch:

```sh
npx catchwright run --base origin/main --issue issue.md
```

`--issue` is optional: the text of the issue or pull request the change is
for. Tests written from the requirement catch more than tests written from
the code alone.

Catchwright prints the report and leaves the kept test files in your working
tree, ready to review and commit. Everything else is in
`.catchwright/runs/<time>/`: the brief the agent got, its notes, copies of
kept and dropped files, and `report.md` and `report.json`. Add `.catchwright/runs/`
to `.gitignore`.

## Use any agent

`prepare` and `verify` split the run in two, so any agent can work in between,
including one in your editor:

```sh
npx catchwright prepare --base origin/main --out /tmp/cw
# give /tmp/cw/prompt.md to your agent, let it add test files
npx catchwright verify --out /tmp/cw
```

## How good are my tests already?

```sh
npx catchwright score --base origin/main
```

prints the mutation score of your existing tests on the changed lines, with no
agent involved.
