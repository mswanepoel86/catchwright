# Catchwright

An AI agent writes unit or integration tests for your change, and mutation
testing decides which of them you keep.

Catchwright plants small bugs on the lines your branch changed, asks an agent
(Claude Code, GitHub Copilot CLI or your own command) to write tests that catch
them, then keeps only the new test files that:

1. only add files, never change your code or existing tests,
2. pass 10 runs out of 10,
3. leave your full suite green, and
4. together catch at least one bug your existing tests missed (with `--prune`,
   each file must catch one the others don't).

Everything else is reverted, with the reason in the report. When the agent says
a surviving bug can't be caught, a second agent tries to catch it anyway: on 7
real changes, 16 of 31 such claims were wrong. Each changed region is also
undone, back to its old code, as one more planted bug: if every test still
passes, the change itself is untested. On 16 changes where the mutation tool
found nothing left to do, that turned up 37 untested changes; the agent's tests
caught 27 of them, the authors' 22.

When the code looks wrong against the issue, the agent writes one small test
that states the right behaviour and fails. Catchwright runs it on its own, keeps
it out of your suite and shows it to you with its output. Going back to six
past changes that upstream later had to fix, the agent wrote such a test for
three of them, each failing before the real fix and passing after it.

When the existing tests already catch every planted bug, the agent hunts for
real bugs in the change instead. On five such past changes, it found the bug
upstream later fixed in four, again each with a test that fails before the fix
and passes after it.

The mutants the new tests are credited with are run once more, and any whose
result changes is left out of the score, so a flaky test is far less likely to
add or take away credit.

```sh
npx catchwright doctor            # which languages and tools are ready
npx catchwright run --base main   # write, check and keep tests for this branch
npx catchwright run --base main --kind integration   # tests across a real database, server or files
```

Supported in 0.1: TypeScript and JavaScript (StrykerJS), Python (cosmic-ray),
Java with Maven (PIT), Go (Gremlins) and Rust (cargo-mutants).

On 28 real merged pull requests, the agent's kept tests caught 398 of 440
planted bugs against 363 for the authors' own tests, and did at least as well
as the authors on every one. On 11 more changes with integration tests
(SQLite, HTTP servers, files), the agent's tests caught 286 of 353 against
217. See [the docs](https://mswanepoel86.github.io/catchwright/proof/) for the
method and limits.

The agent runs with your own subscription or key, in your own machine or CI.
Catchwright sends nothing anywhere.

MIT licence.
