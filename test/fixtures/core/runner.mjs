// Stand-in test runner for the core tests. A test file "fails" if it contains
// FAIL, fails from its second run on if it contains FLAKY, and the full suite
// fails if any test file contains BREAKSUITE. A line "expects <file> <text>"
// fails unless that source file contains the text; "BUILDFAIL" in a source
// file, or "NEEDS:x" without "DEF:x", makes the run print a build error and fail.
// A test file containing NOTESTS passes but prints "NO TESTS RAN".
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
  for (const [, file, want] of text.matchAll(/^expects (\S+) (.+)$/gm)) {
    const src = existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : '';
    const srcDir = join(root, 'src');
    const everything = existsSync(srcDir) ? readdirSync(srcDir).map((n) => readFileSync(join(srcDir, n), 'utf8')).join('\n') : src;
    const needs = [...src.matchAll(/NEEDS:(\w+)/g)].some(([, t]) => !everything.includes(`DEF:${t}`));
    if (src.includes('BUILDFAIL') || needs) {
      console.log('BUILD ERROR');
      process.exit(1);
    }
    if (!src.includes(want)) process.exit(1);
  }
  if (text.includes('FAIL')) process.exit(1);
  if (text.includes('NOTESTS')) console.log('NO TESTS RAN');
  if (all && text.includes('BREAKSUITE')) process.exit(1);
  if (text.includes('FLAKY')) {
    const counter = join(root, '.catchwright', 'flaky-count');
    const n = existsSync(counter) ? Number(readFileSync(counter, 'utf8')) : 0;
    writeFileSync(counter, String(n + 1));
    if (n >= 1) process.exit(1);
  }
}
