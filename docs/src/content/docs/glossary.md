---
title: Glossary
description: The terms used across the Catchwright docs, each in a sentence or two.
---

| Term | Meaning |
|---|---|
| Agent | The coding tool that writes the tests: Claude Code, GitHub Copilot CLI or a command you configure. Catchwright runs it and checks its work. See [Use any agent](../use-any-agent/). |
| Adapter | The part of Catchwright that handles one language: how tests are named and run, where new ones go, and how its mutation tool is called. See [Languages](../languages/). |
| Base | The commit a change is compared against, `origin/main` by default. |
| Baseline | The mutation results with the existing tests, before the agent writes anything. |
| Brief | The file `prompt.md` that tells the agent what to do: the rules, the standard, where tests go, the surviving mutants, the issue and the diff. |
| Broken call | A call into code outside the changed file, on a changed line, broken on purpose: left out, its first two arguments swapped, or no longer awaited. If every test still passes, nothing checks what crosses that boundary. Each counts as one more mutant. |
| Bug hunt | A brief used when the existing tests already catch every mutant. It asks the agent to look for real bugs and show each with a failing test. |
| Caught | A mutant that made at least one test fail or time out. Also called killed. |
| Challenge round | A second agent run that tries to catch the mutants the first agent called equivalent. |
| Changed lines | The lines a change added or modified in source files. Test files are left out. |
| Changed region | A block of changed lines. Edits a few lines apart count as one region. |
| Equivalent mutant | A mutant that changes the code but not what it does, so no test can catch it. The agent's claim that a mutant is equivalent is not checked. |
| Gate | A clause of the standard that Catchwright enforces in code. There are four. See [Test-writing standard](../standard/). |
| Kept file | A new test file that passed every gate. It stays in your working tree. |
| Missed | A mutant that no test noticed: it survived, or no test ran its line. |
| Mutant | A copy of the code with one small, planted bug, such as a flipped condition or a changed number. |
| Mutation score | Caught mutants divided by caught plus missed mutants. Mutants that couldn't be built or gave different results are left out. |
| Mutation tool | The program that makes mutants and runs the tests against each one: StrykerJS, cosmic-ray, PIT, Gremlins or cargo-mutants. |
| No coverage | A mutant on a line no test runs. It counts as missed. |
| Prune | An option that drops each kept file that catches nothing the other kept files don't. |
| Round | One agent run and the checks after it. Later rounds aim at what still survives. |
| Run directory | The folder where a run keeps its brief, plan, notes, report and copies of files. See [Report and run files](../run-directory/). |
| Static mutant | In StrykerJS, a mutant on code that runs only while a module loads. It may read as missed when a test does catch it. |
| Suspected bug | A place where the agent thinks the code is wrong. A suspicion is backed when the agent's test for it fails on the current code. |
| Survivor | A mutant the tests miss. |
| Undo | Putting one changed region back to its old code and running the suite. If every test still passes, the change is untested. Each undo counts as one more mutant. |
| Unsteady | A mutant whose result changed when it was run again, that no rerun could judge, or that the old tests caught on their own on a rerun. It is left out of the score. |
