---
title: Configuration
description: The optional .catchwright.json file and command-line options.
---

Everything has a default; `.catchwright.json` at the project root is optional.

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

| Key | Meaning | Default |
|---|---|---|
| `base` | the commit to compare against | `origin/main` |
| `agent` | `claude`, `copilot` or `command` | `claude` |
| `model` | passed to the agent CLI | the CLI's own |
| `command` | for `command`: argv with `{prompt}`, `{root}`, `{dir}` | |
| `runs` | runs per new test file | 10 |
| `kind` | `unit`, or `integration` for tests through a real database, HTTP server, files or process | `unit` |
| `rounds` | agent rounds, each aimed at what still survives | 1 |
| `prune` | drop files that catch nothing the others don't | false |
| `challenge` | after the rounds, a fresh agent tries to catch what the last one said can't be caught | true |
| `undo` | also undo each changed region, back to its old code, and check a test notices | true |
| `undoLimit` | the most regions undone per language | 20 |
| `hunt` | when the existing tests already catch every mutant, still brief the agent to look for real bugs | true |
| `rechecks` | extra runs for the mutants the new tests are credited with; any whose result changes is left out (0 turns it off) | 1 |
| `timeoutMinutes` | limit for one test or mutation run | 30 |
| `agentTimeoutMinutes` | limit for the agent | 30 |
| `languages.<lang>.test` | replaces the test runner; file paths are appended | |
| `languages.<lang>.suite` | replaces only the full-suite run | |
| `languages.<lang>.mutate` | replaces the mutation tool's launcher | |

Commands are lists of arguments and never go through a shell.

## Your own standard

Add clauses to `.catchwright/standards.yaml`:

```yaml
clauses:
  - id: ACME-FACTORIES
    level: advisory
    title: Build test data with our factories
    statement: Use the builders in test/factories instead of literal objects.
    why: Literal objects go stale when the schema changes.
    check: Reviewer looks for object literals of domain types.
    examples:
      - situation: userFactory.build({ admin: true })
        expect: pass
        reason: Uses the factory.
```

A clause with the id of a built-in advisory clause replaces it. The four gates
can't be replaced.

## Command line

```text
catchwright run      prepare, run the agent, verify, report
catchwright prepare  write the agent's brief and stop
catchwright verify   check what an agent wrote after prepare (--out DIR)
catchwright challenge  after verify: brief a fresh agent on the "can't be caught" claims (--out DIR)
catchwright score    mutation score of the existing tests on the changed lines
catchwright doctor   which languages and tools are ready
```

Options: `--base`, `--head`, `--issue FILE`, `--agent`, `--model`, `--runs`,
`--kind unit|integration`, `--rounds`, `--prune`, `--no-challenge`, `--no-undo`, `--no-hunt`, `--rechecks N`, `--out DIR`, `--root DIR`. Exit code 0 when the run
finished (whatever it kept), 1 on an error, 2 on bad usage.

## Integration tests

With `--kind integration` (or `"kind": "integration"`), the brief asks for tests
that go through the real boundary the change crosses: the database engine the
project tests against, an HTTP server the test starts on the loopback address,
real files in a temporary directory, or a real child process. It asks the agent
to use the project's own harness when there is one (a test server, a database
fixture), to reach nothing beyond the machine, and to clean up. Everything else
works the same way: the same gates, and the same mutation check on the changed
lines decides what is kept.
