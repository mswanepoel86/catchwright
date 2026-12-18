// Stands in for `cargo mutants` in unit tests: records what it was given and
// writes a recorded outcomes.json (and mutants.json, the list it writes first) where
// cargo-mutants would. CW_FAKE_HANG=1 then never ends, to test the time limit.
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const args = process.argv.slice(2);
const at = (flag) => args[args.indexOf(flag) + 1];
const manifest = process.env.CW_FAKE_MANIFEST ? readFileSync(process.env.CW_FAKE_MANIFEST, 'utf8') : '';
writeFileSync(process.env.CW_FAKE_REPORT, JSON.stringify({ args, cwd: process.cwd(), tmp: process.env.TMPDIR, diff: readFileSync(at('--in-diff'), 'utf8'), manifest }));
writeFileSync('Cargo.lock', '# made by the fake\n');
if (process.env.CW_FAKE_OUTCOMES) {
  mkdirSync(join(at('--output'), 'mutants.out'), { recursive: true });
  copyFileSync(process.env.CW_FAKE_OUTCOMES, join(at('--output'), 'mutants.out', 'outcomes.json'));
}
if (process.env.CW_FAKE_LISTED) {
  mkdirSync(join(at('--output'), 'mutants.out'), { recursive: true });
  copyFileSync(process.env.CW_FAKE_LISTED, join(at('--output'), 'mutants.out', 'mutants.json'));
}
if (process.env.CW_FAKE_HANG === '1') setInterval(() => undefined, 1000);
process.exitCode = Number(process.env.CW_FAKE_EXIT ?? '0');
