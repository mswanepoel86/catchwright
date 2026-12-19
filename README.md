# Catchwright

An AI agent writes unit or integration tests for your change, and mutation testing decides which
of them you keep.

Catchwright plants small bugs on the lines your branch changed, asks a coding agent you already
use (Claude Code, GitHub Copilot CLI or your own command) to write tests that catch them, then
keeps only the new test files that:

1. only add files, never change your code or existing tests,
2. pass 10 runs out of 10,
3. leave your full suite green, and
4. together catch at least one bug your existing tests missed (with `--prune`, each file must
   catch one the others don't).

Everything else is removed, with the reason in the report. Catchwright never commits anything.

## Who it is for

Teams that review changes in TypeScript or JavaScript (StrykerJS), Python (cosmic-ray), Java with
Maven (PIT), Go (Gremlins) or Rust (cargo-mutants), already have a passing test suite, and want an
agent's tests checked by something other than the agent.

## Install

Catchwright isn't on npm yet; the npm package comes later. Install it from a clone. You need
Node.js 22 or newer.

```sh
git clone https://github.com/mswanepoel86/catchwright
cd catchwright
npm ci
npm run build
npm link            # puts the catchwright command on your PATH
catchwright --version
```

## First run

You also need your language's mutation tool and `claude` or `copilot` signed in. Commit your
change first, then from the root of your project's repository:

```sh
catchwright doctor                         # which languages and tools are ready
catchwright score --base origin/main       # how many planted bugs your tests catch now
catchwright run --base origin/main         # write, check and keep tests for this branch
```

The kept test files are left in your working tree for you to review. The report and everything
else go to `.catchwright/runs/<time>/`. The
[getting started tutorial](https://mswanepoel86.github.io/catchwright/getting-started/) shows each
step with its output, and [Run in CI](https://mswanepoel86.github.io/catchwright/run-in-ci/) gives
a GitHub Actions job for pull requests.

## Run it on code you trust

Catchwright is not a sandbox. The agent gets a shell and can write anywhere you can; Catchwright
only denies Claude Code and Copilot CLI a short list of commands (`git`, `curl`, `wget`, `ssh`,
`scp`, `npm publish`, `gh`), and a command of your own gets no limits. Every program it starts
inherits your environment, including any secrets in it, and your project's own build and tests
run as you. Its clean-up after the agent covers only files git sees. So run it on a disposable
checkout or clone, ideally in a container or CI runner with no secrets in the environment.
[SECURITY.md](SECURITY.md) gives the details.

## What else it checks

- Each changed region is undone, back to its old code, as one more planted bug. If every test
  still passes, the change itself is untested.
- When the agent says a surviving bug can't be caught, a second agent tries to catch it anyway.
- When the agent thinks the code is wrong, it writes one small test that fails. Catchwright runs
  it alone, keeps it out of your suite and shows it to you with its output.
- When the existing tests already catch every planted bug, the agent hunts for real bugs instead.
- The planted bugs the new tests are credited with are run once more. Any whose result changes is
  left out of the score.
- If your project keeps standards in [seikika](https://github.com/seikika/seikika), the ones about
  tests go into the agent's brief, and a clause on Catchwright's results, such as "catch 80
  percent of the planted bugs", fails the run when it fails.

## Evidence

<!-- proof:readme -->

On 28 real merged pull requests, the agent's kept tests caught 398 of 440 planted bugs against 363
for the authors' own tests, and did at least as well as the authors on every one. On 11 more
changes with integration tests (SQLite, HTTP servers, files), they caught 324 of 382 against 251.
On 5 changes to seikika's Rust CLI and connector, they caught 56 of 57 against 53.
[The proof](https://mswanepoel86.github.io/catchwright/proof/) gives the method, every later
study and the limits of the evidence.

<!-- /proof:readme -->

## Cost and privacy

A run executes your suite, your mutation tool and at least one agent session. In the first study a
pull request took 3 to 10 minutes and 150k to 230k agent tokens. The agent runs on your own
subscription or key, on your machine or CI runner, and sends your code to its own provider.
Catchwright itself makes no network calls.

## Documentation

- [Getting started](https://mswanepoel86.github.io/catchwright/getting-started/)
- [Run in CI](https://mswanepoel86.github.io/catchwright/run-in-ci/)
- [Use your seikika standards](https://mswanepoel86.github.io/catchwright/seikika/)
- [CLI reference](https://mswanepoel86.github.io/catchwright/cli/) and
  [configuration](https://mswanepoel86.github.io/catchwright/configuration/)
- [Languages](https://mswanepoel86.github.io/catchwright/languages/) and
  [limits](https://mswanepoel86.github.io/catchwright/limits/)
- [Troubleshooting](https://mswanepoel86.github.io/catchwright/troubleshooting/)
- [Contributing](https://mswanepoel86.github.io/catchwright/contributing/), with the rules in
  [AGENTS.md](AGENTS.md) and the security policy in [SECURITY.md](SECURITY.md)

MIT licence.
