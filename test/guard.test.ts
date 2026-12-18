import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
    assert.deepEqual(restoreStranded(root).files, ['src/a.js']);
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
    assert.deepEqual(restoreStranded(root).files, []);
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
      withoutFiles(root, ['test/a.test.js'], () => {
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

test('restoreStranded puts back the oldest record last across PIDs and recreates missing parent directories', () => {
  const { root, cleanup } = repo();
  try {
    const dir = join(root, '.git', 'catchwright-keep');
    mkdirSync(dir, { recursive: true });
    // PID 99999991 is numerically larger than 99999990, but older by createdAt.
    writeFileSync(join(dir, '99999991-1.json'), JSON.stringify({ pid: 99999991, root, createdAt: 1000, files: { 'src/a.js': Buffer.from('ORIGINAL\n').toString('base64') } }));
    writeFileSync(join(dir, '99999990-1.json'), JSON.stringify({ pid: 99999990, root, createdAt: 2000, files: { 'src/a.js': Buffer.from('MUTANT 1\n').toString('base64') } }));
    rmSync(join(root, 'src'), { recursive: true, force: true });
    assert.deepEqual(restoreStranded(root).files, ['src/a.js']);
    assert.equal(readFileSync(join(root, 'src/a.js'), 'utf8'), 'ORIGINAL\n');
  } finally {
    cleanup();
  }
});

test('a record from a killed run with the same pid (a container restart) is still found, and restore works from a subfolder', () => {
  const { root, cleanup } = repo();
  try {
    const dir = join(root, '.git', 'catchwright-keep');
    mkdirSync(dir, { recursive: true });
    // Same pid as this process, but another run and, where /proc tells, another start time.
    writeFileSync(join(dir, 'oldrun-1.json'), JSON.stringify({ run: 'oldrun', pid: process.pid, start: 'not-this-start', root, createdAt: 1, files: { 'src/a.js': Buffer.from('ORIGINAL\n').toString('base64') } }));
    writeFileSync(join(root, 'src/a.js'), 'PLANTED\n');
    assert.deepEqual(stranded(root), ['src/a.js']);
    const k = keep(root, ['README.md']);
    assert.ok(existsSync(join(dir, 'oldrun-1.json')), 'a new run never writes over an old record');
    k.restore();
    const { files, saved } = restoreStranded(join(root, 'src'));
    assert.deepEqual(files, ['src/a.js']);
    assert.equal(readFileSync(join(root, 'src/a.js'), 'utf8'), 'ORIGINAL\n');
    assert.equal(existsSync(join(root, 'src/src/a.js')), false);
    assert.equal(readFileSync(join(saved ?? '', 'src/a.js'), 'utf8'), 'PLANTED\n', 'what the file held is saved before restore writes over it');
  } finally {
    cleanup();
  }
});
