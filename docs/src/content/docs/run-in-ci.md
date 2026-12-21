---
title: Run in CI
description: A GitHub Actions job that runs Catchwright on each pull request and attaches the report and the kept tests.
---

This guide gives you one GitHub Actions job to copy. On each pull request it runs Catchwright on
the change, puts the report in the job summary, and uploads the run directory, with the kept test
files, as an artifact. It doesn't commit anything or comment on the pull request.

## Before you start

You need:

- A repository whose suite passes in CI, in a [supported language](../languages/).
- An API key for the agent, stored as a repository secret. The example uses Claude Code with a
  secret named `ANTHROPIC_API_KEY`.
- To accept what the job does. Catchwright is not a sandbox: the agent gets a shell, the code in
  the pull request runs, and the agent's key is in that step's environment. Run it only on pull
  requests from people you trust. [Limits](../limits/#trust-and-safety) gives the details.

## The workflow

Save this as `.github/workflows/catchwright.yml`. It is set up for a TypeScript project with
StrykerJS in its dev dependencies; [Other languages](#other-languages) says what to change.

```yaml
name: catchwright

on:
  pull_request:

permissions:
  contents: read

concurrency:
  group: catchwright-${{ github.event.pull_request.number }}
  cancel-in-progress: true

jobs:
  tests:
    # Pull requests from forks get no secrets, so the agent couldn't run.
    if: github.event.pull_request.head.repo.full_name == github.repository
    runs-on: ubuntu-latest
    timeout-minutes: 60
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          fetch-depth: 0 # Catchwright needs the base branch to diff against
          persist-credentials: false

      - uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: 22

      # Your project, its test runner and its mutation tool.
      - run: npm ci

      # Catchwright isn't on npm yet, so install it from a pinned commit.
      - name: Install Catchwright
        env:
          # Update this commit SHA when you upgrade Catchwright.
          CATCHWRIGHT_REF: daec92fc90f9631f39f82c50cc79677402e6a5b5
        run: |
          git init "$RUNNER_TEMP/catchwright"
          cd "$RUNNER_TEMP/catchwright"
          git remote add origin https://github.com/mswanepoel86/catchwright
          git fetch --depth 1 origin "$CATCHWRIGHT_REF"
          git checkout --detach FETCH_HEAD
          npm ci
          npm run build
          npm link

      - name: Install the agent
        # Pin the version and update it when you upgrade the agent.
        run: npm install -g @anthropic-ai/claude-code@2.1.353

      - name: Check the tools
        run: catchwright doctor

      - name: Run Catchwright
        env:
          # The only secret in the job, and only in this step.
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
          BASE_REF: ${{ github.base_ref }}
        run: catchwright run --base "origin/$BASE_REF" --out .catchwright/run

      - name: Add the report to the job summary
        if: always()
        run: |
          if [ -f .catchwright/run/report.md ]; then
            cat .catchwright/run/report.md >> "$GITHUB_STEP_SUMMARY"
          fi

      - name: Upload the run directory
        if: always()
        uses: actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9 # v7.0.2
        with:
          name: catchwright-run
          path: .catchwright/run
          include-hidden-files: true
```

What each choice is for:

- `pull_request`, not `pull_request_target`. With `pull_request_target` the job runs with the
  base repository's secrets and a write token. Checking out the pull request's head there gives
  code from anyone who opens a pull request a shell with those secrets. Don't combine the two.
- `permissions: contents: read` and `persist-credentials: false` keep a usable GitHub token out of
  the agent's reach. The agent's shell inherits every environment variable of its step, so the
  agent key is the only secret there.
- `fetch-depth: 0` fetches the base branch, so `origin/<base>` exists. The checkout is GitHub's
  merge of the pull request into its base, so the diff against `origin/<base>` is the pull
  request's change.
- The base branch name goes through `BASE_REF` rather than straight into the command, the usual
  way to keep a value from GitHub out of a shell script.
- `.catchwright/run` is inside the repository but under `.catchwright/`, which Catchwright never
  counts as the agent's work.

## Tested on five languages

The [user-path workflow](https://github.com/mswanepoel86/catchwright/blob/main/.github/workflows/user-path.yml)
runs these steps as written on GitHub Actions, on five past upstream changes, one per language,
each set up as a pull request without its authors' tests. On 19 December 2026 all five kept the
expected tests, with the same counts as the [pinned benchmark](../proof/#the-pinned-benchmark). The Catchwright
steps took about 1 minute for Rust (tempfile), 2 for TypeScript (unstorage), 6 for Go (chi) and
Java (jsoup), and 28 for Python (sqlite-utils, 62 planted bugs through cosmic-ray), before any
agent time. Its agent is a command that copies in tests kept earlier, so it doesn't measure a
model's time or cost. The [agent-path workflow](https://github.com/mswanepoel86/catchwright/blob/main/.github/workflows/agent-path.yml)
runs the same steps with Claude Code or Copilot CLI, to measure that.

## What you get

- The job summary shows the report: how many planted bugs the existing tests caught, how many the
  kept tests add, what was dropped and why, and any suspected bug with its failing test.
- The `catchwright-run` artifact holds the run directory. The kept test files are in its `kept/`
  folder. Download them, review them and commit the ones you agree with. See
  [Review a run](../review-a-run/) and [Report and run files](../run-directory/).

## Fail the job on your own rule

By default every command exits 0 when it finishes, whatever it kept, so the job passes even when
the change leaves planted bugs uncaught. It fails on an error (exit 1, which for `doctor` includes
a missing tool) or a mistake in the command line (exit 2).

To fail the job on a score, write the rule as a seikika clause on Catchwright's results, for
example "the tests catch at least 80 percent of the planted bugs". The command then exits with 3
when the clause fails, after the report is written, so the summary and artifact steps still run.
See [Use your seikika standards](../seikika/#fail-a-run-on-your-own-rule).

## Other languages

Replace `npm ci` with the steps that set up your toolchain and mutation tool, and pin any setup
action you add to a commit SHA.

| Language | Toolchain | Mutation tool |
|---|---|---|
| TypeScript, JavaScript | Node.js 22 and `npm ci` | StrykerJS in your dev dependencies |
| Python | `actions/setup-python`, then your dependencies | `pip install cosmic-ray` |
| Java (Maven) | `actions/setup-java` with Maven | none: Maven fetches PIT |
| Go | `actions/setup-go` | `go install github.com/go-gremlins/gremlins/cmd/gremlins@latest` |
| Rust | the runner's `rustup` | `cargo install --locked cargo-mutants` |

Keep the Node.js 22 step in every case: Catchwright itself runs on Node.js.

To use GitHub Copilot CLI instead, install it in place of Claude Code, give it its token from a
secret in the same way, and add `--agent copilot` to the run command. See
[Use any agent](../use-any-agent/).

## If it fails

- `catchwright doctor` fails: a tool for a language in your repository is missing. Add its install
  step.
- The run says the agent exited with an error: check that the secret is set, and that the pull
  request isn't from a fork.
- Anything else: find the message in [Troubleshooting](../troubleshooting/).
