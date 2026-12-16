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
  "rounds": 1,
  "prune": false,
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
| `rounds` | agent rounds, each aimed at what still survives | 1 |
| `prune` | drop files that catch nothing the others don't | false |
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
catchwright score    mutation score of the existing tests on the changed lines
catchwright doctor   which languages and tools are ready
```

Options: `--base`, `--head`, `--issue FILE`, `--agent`, `--model`, `--runs`,
`--rounds`, `--prune`, `--out DIR`, `--root DIR`. Exit code 0 when the run
finished (whatever it kept), 1 on an error, 2 on bad usage.
