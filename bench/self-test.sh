#!/bin/bash
# The self-test's test command. Catchwright's tests are TypeScript compiled to dist/ and run
# with Node's own runner, so a test file is run by compiling first and running its dist/ copy:
#   self-test.sh test/report.test.ts   ->   tsc, then node --test dist/test/report.test.js
# With no files it runs every compiled test file.
set -euo pipefail
npx tsc -p .
if [ $# -eq 0 ]; then exec node --test 'dist/test/**/*.test.js'; fi
files=()
for f in "$@"; do files+=("dist/${f%.ts}.js"); done
exec node --test "${files[@]}"
