---
title: Configuration
description: Every key in .catchwright.json, its type, default and what an invalid value does.
---

Catchwright reads `.catchwright.json` from the project root, or from the directory given with
`--root`. The file is optional and every key has a default. A [command-line option](../cli/#options)
overrides the key of the same name for one run.

This page describes version 0.1 and follows `src/config.ts`. The docs build fails when a key in
the code is missing here.

## Example

```json
{
  "base": "origin/main",
  "agent": "copilot",
  "model": "gpt-5",
  "runs": 10,
  "kind": "unit",
  "rounds": 1,
  "prune": false,
  "challenge": true,
  "undo": true,
  "undoLimit": 20,
  "calls": false,
  "callLimit": 12,
  "hunt": true,
  "rechecks": 1,
  "timeoutMinutes": 30,
  "agentTimeoutMinutes": 30,
  "languages": {
    "typescript": { "suite": ["yarn", "vitest", "run", "src"] },
    "java": { "suite": ["mvn", "-B", "-pl", "core", "test"] }
  }
}
```

## Keys

| Key | Type | Default | Meaning |
|---|---|---|---|
| `base` | string | `"origin/main"` | The git ref to compare against. |
| `agent` | `"claude"`, `"copilot"` or `"command"` | `"claude"` | Which agent `run` drives. |
| `model` | string | the agent's own default | Passed to the agent's command line tool as its model. |
| `command` | list of strings | none | The agent's command when `agent` is `"command"`. See [Use any agent](../use-any-agent/#run-your-own-command). |
| `runs` | whole number, 1 or more | `10` | How many times in a row each new test file must pass. |
| `kind` | `"unit"` or `"integration"` | `"unit"` | The kind of test the brief asks for. |
| `rounds` | whole number, 1 or more | `1` | Agent rounds in `run`, each aimed at what still survives. |
| `prune` | boolean | `false` | Drops each kept file that catches nothing the others don't. |
| `challenge` | boolean | `true` | After the rounds, a fresh agent tries to catch what the last one said can't be caught. |
| `undo` | boolean | `true` | Undoes each changed region, back to its old code, as one more planted bug. |
| `undoLimit` | whole number, 1 or more | `20` | The most regions undone per language in one mutation run. |
| `calls` | boolean | `false` | Breaks each call into other code on the changed lines (left out, arguments swapped, await dropped) as one more planted bug. See [Calls into other code](../how-it-works/#calls-into-other-code). |
| `callLimit` | whole number, 1 or more | `12` | The most broken calls per language in one mutation run. |
| `hunt` | boolean | `true` | When the existing tests already catch every mutant, still briefs the agent to look for real bugs. |
| `rechecks` | whole number, 0 or more | `1` | Extra runs of the mutants the new tests are credited with. A mutant whose result changes is left out. `0` turns this off. |
| `timeoutMinutes` | whole number, 1 or more | `30` | The limit for one test run or one mutation tool run. |
| `agentTimeoutMinutes` | whole number, 1 or more | `30` | The limit for one agent run. |
| `languages` | object | `{}` | Commands that replace a language's own, by language. See below. |
| `seikika` | object | `{}` | Where the project's seikika standards are, when not in the usual places: `clauses`, a list of globs of more clause files, and `portal`, the portal folder or manifest. See [Use your seikika standards](../seikika/). |

## Language commands

`languages` takes one entry per language: `typescript`, `python`, `java`, `go` or `rust`. Each
entry has up to three commands. Every command is a list of arguments. Catchwright runs it
directly, never through a shell, so quotes, pipes and `&&` have no special meaning.

| Key | Replaces | Notes |
|---|---|---|
| `languages.<lang>.test` | The test command. | Catchwright appends the test files or packages it wants to run. Without a `suite` entry, the full suite runs this command with nothing appended. |
| `languages.<lang>.suite` | The full-suite run, and the runs that judge undone changes and calls. | Use it when part of the suite can't run on this machine, for example tests that need the internet. It must pass before any change. The mutation tool still runs the tests its own way: to narrow those too, set `test` (Python) or `mutate`. For a TypeScript project on Node's own runner, StrykerJS runs this command for every mutant, unless the project's `stryker.config.json` sets `commandRunner`. |
| `languages.<lang>.mutate` | The program that starts the mutation tool. | Catchwright still appends the arguments it needs, such as the changed lines and an output file. |

Each command runs in the project root.

### Workspaces in TypeScript projects

In a workspace (pnpm, npm, Yarn or Bun), Catchwright runs only the tests of the workspace packages
that the change touches. A package is the nearest folder above a changed file with its own
`package.json`. Each package's tests run from that package's folder, with its own vitest or jest
config, so a package that needs a service to test, such as an emulator or a database, is left
out unless the change touches it.

- The suite check runs every touched package. With pnpm this is
  `pnpm --filter ./<package> ... exec vitest run --passWithNoTests`, with npm
  `npm exec --workspace=<package> ... -- vitest run --passWithNoTests`. A touched package with no
  tests passes.
- StrykerJS runs once per touched package, from that package's folder.
- A new test file runs from its own package's folder.
- Catchwright runs everything from the root, as before, when a changed file sits outside every
  package, when touched packages use different runners, or when a Yarn or Bun change touches
  more than one package.
- Packages that depend on a touched package are not tested. Your CI still runs them. To widen the
  check, set `languages.typescript.suite`.

A `languages.typescript.suite`, `test` or `mutate` entry always wins over this.

## Your own standard

The agent works to a written standard. Add clauses or replace advisory ones in
`.catchwright/standards.yaml`. See [Add your own standard](../add-your-own-standard/) and the
[standard reference](../standard/).

## Your seikika standards

Catchwright finds seikika standards in `.seikika/`, `standards/` and a root `seikika.yaml` on its
own. Point it elsewhere with `seikika`:

```json
{
  "seikika": { "portal": "ops/portal", "clauses": ["policy/tests/*.yaml"] }
}
```

## Invalid values

Catchwright reads the file before it does anything else. These values stop the command with exit
status 1 and a message that names the key:

- `agent` or `kind` outside its allowed values.
- `runs`, `rounds`, `undoLimit`, `callLimit`, `timeoutMinutes` or `agentTimeoutMinutes` that isn't a whole
  number of at least 1, or `rechecks` that isn't a whole number of at least 0.
- `challenge`, `undo`, `calls` or `hunt` that isn't `true` or `false`.
- `command` or a language command that isn't a non-empty list of strings.
- A language under `languages` other than the five above.
- A file that isn't valid JSON.

Some values are ignored without a message, and the default applies:

- `base` or `model` that isn't a string.
- `prune` set to anything other than `true`.
- Keys Catchwright doesn't know.
