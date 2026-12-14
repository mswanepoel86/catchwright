import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { changedLines, compare, diffText, headSha, isTracked, parsePorcelain, removeFiles, restoreTracked, snapshot } from '../src/git.js';
import { git, repo, write } from './helpers.js';

test('changedLines reads the change between base and head, or base and the working tree', async () => {
  const { root, base, cleanup } = repo();
  try {
    assert.deepEqual([...(await changedLines(root, base, 'HEAD'))], [['README.md', [1]], ['src/a.js', [1, 2, 3]]]);
    write(root, 'src/a.js', 'ONE\nTWO\nTHREE\nfour\n');
    assert.deepEqual((await changedLines(root, base)).get('src/a.js'), [1, 2, 3, 4]);
    assert.match(await diffText(root, base, 'HEAD', ['src/a.js']), /\+TWO/);
    assert.equal(await headSha(root), git(root, 'rev-parse', 'HEAD').trim());
    await assert.rejects(changedLines(root, 'no-such-ref'), /git diff .* failed/);
  } finally {
    cleanup();
  }
});

test('snapshots see new files, edits to clean files and further edits to dirty ones', async () => {
  const { root, cleanup } = repo();
  try {
    write(root, 'README.md', 'dirty before\n');
    write(root, 'scratch.txt', 'mine\n');
    const before = await snapshot(root);
    write(root, 'README.md', 'dirty, then edited again\n');
    write(root, 'src/a.js', 'changed\n');
    write(root, 'test/new.test.js', 'x\n');
    removeFiles(root, ['scratch.txt']);
    const diff = compare(before, await snapshot(root));
    assert.deepEqual(diff.added, ['test/new.test.js']);
    assert.deepEqual(diff.touched, ['README.md', 'scratch.txt', 'src/a.js']);
    assert.equal(await isTracked(root, 'src/a.js'), true);
    assert.equal(await isTracked(root, 'test/new.test.js'), false);
    await restoreTracked(root, ['src/a.js', 'README.md']);
    await restoreTracked(root, []);
    assert.equal(readFileSync(join(root, 'src/a.js'), 'utf8'), 'ONE\nTWO\nTHREE\n');
    assert.ok(!existsSync(join(root, 'scratch.txt')));
  } finally {
    cleanup();
  }
});

test('parsePorcelain skips the source path of a rename', () => {
  const snap = parsePorcelain('R  new.js\0old.js\0?? x.txt\0 M y.js\0');
  assert.deepEqual([...snap.keys()], ['new.js', 'x.txt', 'y.js']);
  assert.deepEqual(compare(new Map(), new Map([['a', ' M:1'], ['b', 'A :2']])), { added: ['b'], touched: ['a'] });
});
