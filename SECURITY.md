# Security policy

## Supported versions

Only the latest release of Catchwright gets security fixes.

## Reporting a vulnerability

Please report a vulnerability privately through this repository's
**Security** tab, using **Report a vulnerability**. Don't open a public issue.

You can expect a first reply within 7 days. Once a fix is ready, we'll agree
a disclosure date with you and credit you in the release notes if you'd like.

## Credentials in this repository

None are stored here, and three gates keep it that way:

- The `secrets` workflow scans every commit on every branch with a pinned,
  checksum-verified [gitleaks](https://github.com/gitleaks/gitleaks) on each
  push, each pull request and weekly, and fails the build on any finding.
- `scripts/check-workflows.mjs` (part of `npm run lint` and CI) fails if a
  workflow uses any secret other than the short-lived `GITHUB_TOKEN`, an
  unpinned action, or a checkout that keeps its credentials.
- `.githooks/pre-commit`, enabled by `npm install`, blocks a commit that adds
  a credential or a `.env`, `.pem`, `.key` or `.npmrc` file.

If a credential is ever committed, revoke it first, then remove it from history.

## What Catchwright touches

- It reads your repository's git history and the files a change touches, and
  runs your project's own test command and mutation tool on your machine.
- It writes test files only where the agent proposes them, removes any it
  doesn't keep, and keeps its records in `.catchwright/runs/`.
- The agent you choose (Claude Code, GitHub Copilot CLI or your own command)
  runs on your own subscription or key. Catchwright itself makes no network
  calls and sends no data anywhere, and it never gives the agent `git`,
  network or publish tools.
