// Stands in for Gremlins in unit tests: copies a recorded report to the -o path.
// CW_FAKE_LOG receives the arguments; CW_FAKE_MODE=fail exits without a report;
// CW_FAKE_MODE=hang-dry or hang-run never ends that run, to test the time limit.
import { appendFileSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const here = dirname(fileURLToPath(import.meta.url));
if (process.env.CW_FAKE_LOG) appendFileSync(process.env.CW_FAKE_LOG, JSON.stringify({ cwd: process.cwd(), args }) + '\n');
if (process.env.CW_FAKE_MODE === 'fail') {
  console.error('ERROR: failed to gather coverage');
  process.exit(1);
}
const dry = args.includes('--dry-run');
if (process.env.CW_FAKE_MODE === (dry ? 'hang-dry' : 'hang-run')) {
  setInterval(() => undefined, 1000);
} else {
  const out = args[args.indexOf('-o') + 1];
  copyFileSync(join(here, dry ? 'gremlins-dry.json' : 'gremlins-run.json'), out);
  process.exit(dry ? 0 : 13);
}
