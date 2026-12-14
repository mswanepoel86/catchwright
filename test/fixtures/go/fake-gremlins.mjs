// Stands in for Gremlins in unit tests: copies a recorded report to the -o path.
// CW_FAKE_LOG receives the arguments; CW_FAKE_MODE=fail exits without a report.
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
const out = args[args.indexOf('-o') + 1];
copyFileSync(join(here, args.includes('--dry-run') ? 'gremlins-dry.json' : 'gremlins-run.json'), out);
process.exit(args.includes('--dry-run') ? 0 : 13);
