import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { keep, refuseIfStranded, restoreStranded, stranded } from '../src/guard.js';
import { repo } from './helpers.js';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');

/** A Catchwright-like process: keeps src/a.js, plants a bug, starts a long child program, and waits. */
function plantAndWait(root: string): ReturnType<typeof spawn> {
  const code = `
    const { keep } = await import(${JSON.stringify(join(SRC, 'guard.js'))});
    const { exec } = await import(${JSON.stringify(join(SRC, 'exec.js'))});
    const { writeFileSync } = await import('node:fs');
    const root = ${JSON.stringify(root)};
    keep(root, ['src/a.js']);
    writeFileSync(root + '/src/a.js', 'PLANTED BUG\\n');
    const r = exec({ argv: ['sleep', '30'], cwd: root });
    writeFileSync(root + '/ready', String(process.pid));
    await r;`;
  return spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'ignore' });
}

async function ready(root: string): Promise<void> {
  for (let i = 0; i < 200 && !existsSync(join(root, 'ready')); i++) await new Promise((r) => setTimeout(r, 25));
  assert.ok(existsSync(join(root, 'ready')), 'the child process never got going');
}

function exited(child: ReturnType<typeof spawn>): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((done) => child.on('close', (code, signal) => done({ code, signal })));
}

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  test(`a run stopped with ${sig} puts the planted bug back and stops what it started`, async () => {
    const { root, cleanup } = repo();
    try {
      const child = plantAndWait(root);
      await ready(root);
      assert.equal(readFileSync(join(root, 'src/a.js'), 'utf8'), 'PLANTED BUG\n');
      child.kill(sig);
      const { code } = await exited(child);
      assert.equal(code, 128 + (sig === 'SIGTERM' ? 15 : 2));
      assert.equal(readFileSync(join(root, 'src/a.js'), 'utf8'), 'ONE\nTWO\nTHREE\n');
      assert.deepEqual(stranded(root), []);
    } finally {
      cleanup();
    }
  });
}

test('a run killed outright leaves a record; later commands refuse until restore puts the file back', async () => {
  const { root, cleanup } = repo();
  try {
    const child = plantAndWait(root);
    await ready(root);
    child.kill('SIGKILL');
    await exited(child);
    assert.equal(readFileSync(join(root, 'src/a.js'), 'utf8'), 'PLANTED BUG\n');
    assert.deepEqual(stranded(root), ['src/a.js']);
    assert.throws(() => refuseIfStranded(root), /killed before it could put back 1 file\(s\) it had changed: src\/a\.js.*catchwright restore/);
    assert.deepEqual(restoreStranded(root), ['src/a.js']);
    assert.equal(readFileSync(join(root, 'src/a.js'), 'utf8'), 'ONE\nTWO\nTHREE\n');
    assert.deepEqual(stranded(root), []);
    assert.doesNotThrow(() => refuseIfStranded(root));
  } finally {
    cleanup();
  }
});

test('a record whose files are already back is dropped quietly', async () => {
  const { root, cleanup } = repo();
  try {
    const child = plantAndWait(root);
    await ready(root);
    child.kill('SIGKILL');
    await exited(child);
    writeFileSync(join(root, 'src/a.js'), 'ONE\nTWO\nTHREE\n');
    assert.deepEqual(stranded(root), []);
    assert.deepEqual(restoreStranded(root), []);
  } finally {
    cleanup();
  }
});

test('keep puts back changed, removed and created files, and forgets them once restored', () => {
  const { root, cleanup } = repo();
  try {
    const k = keep(root, ['src/a.js', 'README.md', 'src/new.js']);
    writeFileSync(join(root, 'src/a.js'), 'changed\n');
    writeFileSync(join(root, 'src/new.js'), 'made during the run\n');
    k.restore();
    assert.equal(readFileSync(join(root, 'src/a.js'), 'utf8'), 'ONE\nTWO\nTHREE\n');
    assert.equal(existsSync(join(root, 'src/new.js')), false);
    k.restore();
    assert.deepEqual(stranded(root), []);
  } finally {
    cleanup();
  }
});

test('files moved aside come back when the work in between throws', async () => {
  const { withoutFiles } = await import('../src/verify.js');
  const { root, cleanup } = repo();
  try {
    await assert.rejects(
      withoutFiles(root, join(root, '.catchwright', 'aside'), ['test/a.test.js'], () => {
        assert.equal(existsSync(join(root, 'test/a.test.js')), false);
        return Promise.reject(new Error('mutation tool failed'));
      }),
      /mutation tool failed/,
    );
    assert.equal(readFileSync(join(root, 'test/a.test.js'), 'utf8'), 'kills src/a.js:1\n');
  } finally {
    cleanup();
  }
});
