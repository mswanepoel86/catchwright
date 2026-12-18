---
title: Integration tests
description: Ask the agent for tests that cross a real database, HTTP server, file system or child process.
---

By default the agent writes unit tests. With `--kind integration`, the brief asks for tests that go
through the real boundary the change crosses. Everything else stays the same: the same checks
decide what is kept, and the mutation tool still plants bugs on the changed lines.

## Run it

```sh
npx catchwright run --base origin/main --kind integration
```

To make it the default for a project, set `"kind": "integration"` in `.catchwright.json`.

## What the brief asks for

- Use the real thing on this machine: the database engine the project tests against, an HTTP
  server the test starts on a loopback address, real files in a temporary directory, or a real
  child process.
- Don't mock the boundary the change is about. Mocks of other parts are fine.
- Use the project's own harness when it has one, such as a test server or a database fixture.
- Reach nothing beyond this machine. The network is allowed on the loopback address only.
- Close servers and connections and remove temporary files, even when a test fails.

## Before you run it

- Make sure your full suite passes on this machine. Integration suites often have tests that need
  the internet, a container or a secret. Leave those out with a `suite` command in
  `.catchwright.json`:

  ```json
  {
    "kind": "integration",
    "languages": {
      "typescript": { "suite": ["npx", "vitest", "run", "--exclude", "test/remote/**"] }
    }
  }
  ```

- Expect slower runs. Each new test file runs 10 times, and the mutation tool runs tests for every mutant.
  Raise `timeoutMinutes` if one mutation run takes longer than 30 minutes.

## Check the result

Read each kept file and check that it really crosses the boundary. In the evidence so far, two
kept files were partly unit tests: one faked a database version, and one called a package-private
method directly. See [Integration tests in the proof](../proof/#integration-tests).
