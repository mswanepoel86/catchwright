---
title: Library API
description: The functions Catchwright exports for scripts that drive it from Node.js instead of the command line.
---

Catchwright's package also exports the functions the CLI is built from, for a script or CI
integration that wants to drive it directly. They are the same code the commands run. In 0.1 this
surface may still change between minor versions; the [CLI](../cli/) and
[`report.json`](../run-directory/#reportjson) are the stable ways in.

```js
import { loadConfig, prepare, verify, toMarkdown } from 'catchwright';
```

Until the package is on npm, import from the built clone instead, for example
`/path/to/catchwright/dist/src/index.js`.

| Export | What it does |
|---|---|
| `prepare(settings)` | Runs the existing tests and the mutation tools on the change, writes `plan.json` and the brief, and returns the plan. The same as `catchwright prepare`. |
| `readPlan(outDir)` | Reads `plan.json` from a run directory. |
| `verify(plan, { outDir, prune, log })` | Checks what an agent wrote after `prepare`, the same as `catchwright verify`, and returns the verdict. It changes your working tree as the command does. |
| `run(settings)` | The whole loop of `catchwright run`: prepare, the agent, verify, the challenge round and the report. Returns the report and its Markdown. |
| `toMarkdown(report)`, `headline(verdict)` | The report text `report.md` holds, and its first line. |
| `score(mutants)`, `newlyCaught(before, after)` | The counts the report uses (caught, missed, errors, unsteady), and the ids missed before and caught after. |
| `loadConfig(root)`, `parseConfig(text)` | `.catchwright.json` read and checked, with the defaults filled in. |
| `loadStandards(root)`, `renderStandards(clauses)` | The test-writing standard and any project additions, as the brief shows them. |
| `ADAPTERS`, `adapterByLang(lang)`, `route(root, changed)` | The five language adapters, and which one owns each changed file. |
| `agentCommand(spec, job)` | The command line Catchwright would run for an agent. |

Types for all of these, including `Plan`, `Settings`, `Verdict`, `Report`, `Mutant` and `Adapter`,
come with the package.

While Catchwright has a file changed in place (a planted bug, a test moved aside), it handles
SIGINT, SIGTERM and SIGHUP itself: it stops the programs it started, puts the files back and ends
the process. Outside those moments your program's own signal handling applies. The same safety notes apply as for the CLI: see [Limits](../limits/) and run it only on code you
trust, on a disposable checkout.
