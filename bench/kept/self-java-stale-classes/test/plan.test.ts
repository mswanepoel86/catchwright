import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { prepare, tidy } from '../src/plan.js';
import { fakeAdapter, quiet, repo, write } from './helpers.js';

test('tidy logs each file the adapter removed, naming the language', () => {
  const lines: string[] = [];
  const seen: [string, string[]][] = [];
  const adapter = fakeAdapter({
    lang: 'java',
    tidy: (root, files) => {
      seen.push([root, files]);
      return ['/r/target/test-classes/A.class', '/r/target/test-classes/B$1.class'];
    },
  });
  tidy(adapter, '/r', ['src/main/java/X.java'], (m) => lines.push(m));
  assert.deepEqual(seen, [['/r', ['src/main/java/X.java']]]);
  assert.deepEqual(lines, [
    'java: removed /r/target/test-classes/A.class, built from a test file that is no longer there',
    'java: removed /r/target/test-classes/B$1.class, built from a test file that is no longer there',
  ]);
});

test('tidy logs nothing when the adapter has no tidy step or removed nothing', () => {
  const lines: string[] = [];
  tidy(fakeAdapter(), '/r', ['src/a.js'], (m) => lines.push(m));
  tidy(fakeAdapter({ tidy: () => [] }), '/r', ['src/a.js'], (m) => lines.push(m));
  assert.deepEqual(lines, []);
});

test('prepare runs the tidy step on the changed files before the existing tests, so leftovers of a deleted test are not run', async () => {
  const { root, base, cleanup } = repo();
  try {
    // An untracked leftover that fails if the suite runs it, as a stale compiled test would.
    write(root, 'test/leftover.test.js', 'FAIL\n');
    const lines: string[] = [];
    const calls: string[][] = [];
    const adapter = fakeAdapter({
      tidy: (r, files) => {
        calls.push(files);
        rmSync(join(r, 'test/leftover.test.js'));
        return [join(r, 'test/leftover.test.js')];
      },
    });
    const out = join(root, '.catchwright', 'runs', 't');
    const plan = await prepare({ root, base, runs: 3, timeoutMs: 60_000, overrides: {}, outDir: out, log: (m) => lines.push(m), adapters: [adapter], undo: false });
    assert.deepEqual(calls, [['src/a.js']]);
    assert.equal(existsSync(join(root, 'test/leftover.test.js')), false);
    const removed = lines.indexOf(`typescript: removed ${join(plan.root, 'test/leftover.test.js')}, built from a test file that is no longer there`);
    const suite = lines.indexOf('typescript: running the existing tests');
    assert.ok(removed >= 0, `the removal is logged: ${JSON.stringify(lines)}`);
    assert.ok(removed < suite, 'the removal comes before the existing tests run');
  } finally {
    cleanup();
  }
});

test('prepare without a tidy step still fails on a red leftover, which is why tidy runs first', async () => {
  const { root, base, cleanup } = repo();
  try {
    write(root, 'test/leftover.test.js', 'FAIL\n');
    const out = join(root, '.catchwright', 'runs', 'u');
    await assert.rejects(
      prepare({ root, base, runs: 3, timeoutMs: 60_000, overrides: {}, outDir: out, log: quiet, adapters: [fakeAdapter()], undo: false }),
      /suite fails before any change/,
    );
  } finally {
    cleanup();
  }
});
