#!/bin/bash
# The self-test's suite and per-mutant command: the named existing test files, plus every test
# file not yet committed (the kept tests, or an agent's new ones), each run from its compiled
# dist/ copy. Listing new files from git, not a glob over dist/, means a test file that was
# taken out of the tree never runs from a stale compiled copy.
#   self-stryker.sh [--build] <name>...   names under test/ without .test.ts; --build runs tsc first
set -euo pipefail
if [ "${1:-}" = --build ]; then shift; npx tsc -p .; fi
files=()
for t in "$@"; do files+=("dist/test/$t.test.js"); done
while IFS= read -r f; do files+=("dist/${f%.ts}.js"); done < <(git ls-files --others --exclude-standard -- 'test/*.test.ts')
exec node --test "${files[@]}"
