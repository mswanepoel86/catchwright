// Stand-in test runner for the core tests. A test file "fails" if it contains
// FAIL, fails from its second run on if it contains FLAKY, and the full suite
// fails if any test file contains BREAKSUITE.
import { existsSync, readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === '.git' || name === '.catchwright') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (name.endsWith('.test.js')) out.push(p.slice(root.length + 1));
  }
  return out;
}
const files = process.argv.slice(2);
const all = files.length === 0;
const targets = all ? walk(root) : files;
for (const f of targets) {
  const text = readFileSync(join(root, f), 'utf8');
  if (text.includes('FAIL')) process.exit(1);
  if (all && text.includes('BREAKSUITE')) process.exit(1);
  if (text.includes('FLAKY')) {
    const counter = join(root, '.catchwright', 'flaky-count');
    const n = existsSync(counter) ? Number(readFileSync(counter, 'utf8')) : 0;
    writeFileSync(counter, String(n + 1));
    if (n >= 1) process.exit(1);
  }
}
