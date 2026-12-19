---
title: Use your seikika standards
description: Catchwright reads the testing standards a project keeps in seikika, briefs the agent with them, and fails a run that breaks a clause written on its own results.
---

[Seikika](https://github.com/seikika/seikika) keeps a project's standards as files: what applies,
why, how to check it and how to fix it. If your project keeps standards in seikika, Catchwright
uses them two ways, without the seikika binary installed:

- The ones about tests go into the agent's brief, beside [Catchwright's own standard](../standard/).
- A clause you write on Catchwright's own results is decided on every `run`, `verify` and `score`.
  When one at trial `gate` fails, the command exits with 3, so a CI job fails on it.

## What Catchwright reads

| What | Where Catchwright looks |
|---|---|
| Portable clauses ([OpenClauseSpec](https://github.com/seikika/seikika/tree/main/openclausespec), six fields, decided on facts) | YAML files in the portal folder, in `.seikika/`, in `standards/`, the files the portal's `include` lists, the clause each `.guide.yaml` names, and any globs in `seikika.clauses` in [`.catchwright.json`](../configuration/). |
| A guide's trial (`gate`, `report` or `review`) | The `.guide.yaml` that names the clause. A clause with no guide counts as `gate`. |
| Rubric questions (a reviewer's question, with guidance and pass and fail examples) | The portal manifest: `.seikika/seikika.yaml`, else `seikika.yaml` at the root, else `seikika.portal` in `.catchwright.json`. Also the files its `include` globs match and the packages it includes from a local folder. |

Clauses follow OpenClauseSpec 0.3.0-draft.1 to the letter. A file that has the clause fields but
breaks the format is named in the report and by `catchwright doctor`, and otherwise left out.

Catchwright doesn't read:

- Packages included from GitHub or a registry (`github:`, `oci://`). `doctor` names them. Vendor
  them into a folder (`seikika vendor`) and include that folder to have them read.
- Scorecard rules. Their checks run over the portal's catalog, which only seikika can build.

## In the brief

Catchwright picks the standards whose obligation, or question, is about tests. It ranks them by
how much they say about tests and gives the agent the top six clauses and the top four rubric
questions, then names the rest so the agent can read them if they bear on the change. Each
appears with its reason, and a rubric question with its guidance and one good and one bad example.

These are guidance for the agent. Catchwright can't check most of them, so it says which ones the
project measures itself.

## Fail a run on your own rule

Catchwright reports its results as facts under the evidence id
`https://mswanepoel86.github.io/catchwright/evidence/mutation/v1`. The
[contract](../evidence/mutation/v1/) says what each fact counts. A clause with that `evidence` is
decided on every run:

```yaml
# standards/changed-lines.yaml
id: https://example.org/standards/changed-lines-caught
must: The tests must catch at least 80 percent of the bugs planted in the changed lines.
why: A change whose new lines no test notices can break without anyone knowing.
fix: Add tests for the changed lines until they catch the planted bugs Catchwright reports as missed.
evidence: https://mswanepoel86.github.io/catchwright/evidence/mutation/v1
require: {caught_percent: {min: 80}}
```

The report then has a section like this:

```text
### Your standards

- **Fail**: The tests must catch at least 80 percent of the bugs planted in the changed lines. `standards/changed-lines.yaml`: caught_percent 0 (needs at least 80). Add tests for the changed lines until they catch the planted bugs Catchwright reports as missed.
```

- **Pass**: every requirement holds.
- **Fail**: one requirement doesn't. At trial `gate`, the command exits with 3 after it has
  written its report. At `report` or `review`, the report says so and the exit status is unchanged.
- **Unknown**: a fact the clause needs wasn't measured, or nothing was scored, for example a
  change with no source files in a supported language. Unknown never fails the command.

`score` gives only the counts of the existing tests, so a clause that needs `kept_files` or
`caught_before` is unknown there. Use `score` with a clause on `caught_percent` or `missed` for a
gate that needs no agent.

`run` and `verify` also write the facts to `facts.json` in the run directory, with the evidence id
and the commit they describe, for seikika or any other tool that reads OpenClauseSpec facts.

## Check what Catchwright found

```sh
catchwright doctor
```

```text
rust: ready (cargo-mutants)
seikika: 112 clause(s), 0 on Catchwright's results; 56 rubric question(s); testing ones go into the brief
```

## Limits

- Catchwright reads seikika's files. It doesn't run seikika, so it never resolves a package from
  GitHub or a registry and never evaluates a scorecard.
- A clause on another tool's evidence goes into the brief but is never decided, since Catchwright
  doesn't have that tool's facts.
- OpenClauseSpec is a draft. Catchwright implements 0.3.0-draft.1 and passes all 137 of its
  conformance cases.
