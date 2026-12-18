---
title: Add your own standard
description: Give the agent your project's own rules for tests in .catchwright/standards.yaml.
---

The agent works to a written standard. Catchwright ships ten clauses, and a project can add its
own or replace the advisory ones. The [standard reference](../standard/) lists the built-in
clauses and the file format.

## Add a clause

Create `.catchwright/standards.yaml` in the project root:

```yaml
clauses:
  - id: ACME-FACTORIES
    level: advisory
    title: Build test data with our factories
    statement: Use the builders in test/factories instead of literal objects.
    why: Literal objects go stale when the schema changes.
    check: Reviewer looks for object literals of domain types.
    examples:
      - situation: "userFactory.build({ admin: true })"
        expect: pass
        reason: Uses the factory.
      - situation: "const user = { id: 1, admin: true }"
        expect: fail
        reason: A literal that skips the factory.
```

Put quotes around a value that contains `: ` or starts with `{`, as the two `situation` values
above do. Without them, YAML reads the value as a mapping and the file doesn't load.

The next `run` or `prepare` puts the clause into the brief with its reason and one good and one
bad example.

## Replace a built-in clause

Give your clause the id of a built-in advisory clause, such as `CW-HOUSE-STYLE`. Yours takes its
place in the brief. The four gates, `CW-ADD-ONLY`, `CW-STABLE`, `CW-SUITE` and `CW-EARNS`, can't
be replaced. A file that tries stops the run with an error.

## Keep your clauses advisory

Catchwright enforces only its own four gates, in code. A clause you mark `gate` is shown to the
agent as enforced, but nothing checks it. Use `advisory` for your own clauses and check them in
review.

## Check that it worked

Run `prepare` and open the brief:

```sh
catchwright prepare --base origin/main --out /tmp/cw
grep -A3 "ACME-FACTORIES" /tmp/cw/prompt.md
```

A malformed file stops the command and the message names the file and the clause, for example
`.catchwright/standards.yaml clause 1: level must be gate or advisory`.
