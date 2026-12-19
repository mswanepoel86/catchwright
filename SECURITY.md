# Security policy

## Supported versions

Only the latest release of Catchwright gets security fixes.

## Reporting a vulnerability

Please report a vulnerability privately through this repository's
**Security** tab, using **Report a vulnerability**. Don't open a public issue.

You can expect a first reply within 7 days. Once a fix is ready, we'll agree
a disclosure date with you and credit you in the release notes if you'd like.

## Credentials in this repository

None are stored in the files, and three gates keep it that way. One workflow,
`agent-path.yml`, may use one agent key kept as a repository secret
(`ANTHROPIC_API_KEY` or `COPILOT_GITHUB_TOKEN`): it runs only when a
maintainer starts it, never on a pull request, gives the key only to the step
that runs the agent, and publishes nothing from a run whose files hold the key.

- The `secrets` workflow scans every commit on every branch with a pinned,
  checksum-verified [gitleaks](https://github.com/gitleaks/gitleaks) on each
  push, each pull request and weekly, and fails the build on any finding.
- `scripts/check-workflows.mjs` (part of `npm run lint` and CI) fails if a
  workflow uses any secret other than the short-lived `GITHUB_TOKEN` (outside
  that one exception), an unpinned action, or a checkout that keeps its
  credentials.
- `.githooks/pre-commit`, enabled by `npm install`, blocks a commit that adds
  a credential or a `.env`, `.pem`, `.key` or `.npmrc` file.

If a credential is ever committed, revoke it first, then remove it from history.

## What Catchwright is safe to run on

Catchwright is for code you trust. It is not a sandbox, and nothing in it contains the agent or
the code it runs. Run it on a disposable checkout or clone, ideally in a container or a CI runner
with no secrets in the environment and no privileged tokens.

What a run does on your machine:

- The agent you choose (Claude Code or GitHub Copilot CLI) gets a shell and can write anywhere
  you can, inside the repository and outside it.
- For those two agents, Catchwright denies a short list of command prefixes: `git`, `curl`,
  `wget`, `ssh`, `scp`, `npm publish` and `gh`, and Claude Code's web tools. That is a
  denylist, not a sandbox. Any other program, such as a script or another network tool, still
  runs.
- A command of your own (`--agent command` with a `command` in `.catchwright.json`) gets no
  limits at all.
- Every program Catchwright starts inherits its full environment. In CI that means any secret
  in the job's environment reaches the agent's shell.
- Your project's own build, tests and mutation tool run as you, with your permissions. A test
  or build file in the change runs too.
- The agent sends your code, the diff and the brief to its own provider, under your
  subscription or key. Catchwright itself makes no network calls and sends nothing anywhere,
  though your build and mutation tools may download what they need, as Maven does for PIT.
- The brief tells the agent to treat the issue, the diff and the code as data. Text in a change
  can still try to steer the agent.

What it cleans up afterwards:

- After the agent, Catchwright compares the working tree with the one it recorded before. Edits
  to tracked files are put back from the last commit with `git checkout HEAD`, and new files
  that aren't kept tests are removed. Commit your work before a run.
- That check covers only files git sees: tracked files and untracked files that aren't ignored.
  It doesn't see ignored files, files outside the repository, or anything the agent did over
  the network.
- Catchwright changes some files in place while it measures, such as a planted bug in a source
  file or a test file moved aside. If a run is stopped (Ctrl-C, a kill, a hang-up or a crash),
  it stops the programs it started and puts those files back before it exits. If the process
  is killed outright (`SIGKILL`, or the power goes), it can't. The next command then refuses
  to start (all but `doctor`) and names the files, and `catchwright restore` puts them back as
  they were.
- Only new test files that pass every check are kept, and they stay in your working tree for
  you to review. Catchwright never commits or pushes.
