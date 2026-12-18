#!/usr/bin/env node
import { main, UsageError } from './cli.js';
import { installStopHandlers } from './guard.js';

// The CLI owns the process: a stop always ends the programs it started and puts files back.
installStopHandlers(true);

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    process.stderr.write(`catchwright: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = e instanceof UsageError ? 2 : 1;
  },
);
