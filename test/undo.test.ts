import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildError as goBuildError } from '../src/adapters/go.js';
import { javaBuildError } from '../src/adapters/java.js';
import { buildError as rustBuildError, rustAdapter } from '../src/adapters/rust.js';
import { sameRuntime } from '../src/adapters/typescript.js';
import { changedHunks } from '../src/git.js';
import { needed, nothingToDo, prepare } from '../src/plan.js';
import { survivorLines } from '../src/prompt.js';
import { undoLines } from '../src/report.js';
import type { ExecResult } from '../src/types.js';
import { joinHunks, onlyComments, parseHunks, undoable, undoCommand, undone, undoMutant, undoMutants, undoTimeLimit, type Hunk } from '../src/undo.js';
import { verify } from '../src/verify.js';
import { fakeAdapter, quiet, repo, write } from './helpers.js';

const DIFF = `diff --git a/src/a.ts b/src/a.ts
index 1..2 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -2 +2 @@ x
-old two
+new two
@@ -5,0 +6,2 @@ x
+added six
+added seven
@@ -20,2 +21,0 @@ x
-gone 20
-gone 21
diff --git "a/src/\\303\\251.ts" "b/src/\\303\\251.ts"
--- "a/src/\\303\\251.ts"
+++ "b/src/\\303\\251.ts"
@@ -1 +1 @@
-a
+b
diff --git a/new.ts b/new.ts
new file mode 100644
--- /dev/null
+++ b/new.ts
@@ -0,0 +1,2 @@
+n1
+n2
diff --git a/old.ts b/old.ts
deleted file mode 100644
--- a/old.ts
+++ /dev/null
@@ -1 +0,0 @@
-x
`;

test('parseHunks reads changes, additions and deletions, and skips deleted files', () => {
  const hunks = parseHunks(DIFF);
  assert.deepEqual(hunks, [
    { file: 'src/a.ts', start: 2, newLines: ['new two'], oldLines: ['old two'] },
    { file: 'src/a.ts', start: 6, newLines: ['added six', 'added seven'], oldLines: [] },
    { file: 'src/a.ts', start: 22, newLines: [], oldLines: ['gone 20', 'gone 21'] },
    { file: 'src/é.ts', start: 1, newLines: ['b'], oldLines: ['a'] },
    { file: 'new.ts', start: 1, newLines: ['n1', 'n2'], oldLines: [], created: true },
  ]);
  assert.equal(undoMutant(parseHunks(DIFF)[4]!, 'killed').replacement, 'without the new file');
});

test('joinHunks makes one region of edits a few lines apart, filling the gap from the file', () => {
  const head = ['l1', 'new two', 'l3', 'l4', 'l5', 'added six', 'added seven', 'l8'];
  const [a, b, c] = parseHunks(DIFF) as [Hunk, Hunk, Hunk];
  const joined = joinHunks([a, b, c], () => head);
  assert.equal(joined.length, 2);
  assert.deepEqual(joined[0], { file: 'src/a.ts', start: 2, newLines: ['new two', 'l3', 'l4', 'l5', 'added six', 'added seven'], oldLines: ['old two', 'l3', 'l4', 'l5'] });
  assert.equal(joined[1]?.start, 22);
  const other = { file: 'b.ts', start: 3, newLines: ['x'], oldLines: ['y'] };
  assert.equal(joinHunks([a, other], () => head).length, 2, 'another file is never joined');
});

test('a region that only touches comments and blank lines is not worth undoing', () => {
  assert.equal(onlyComments({ file: 'a.ts', start: 1, newLines: ['// new note', '', 'x = 1'], oldLines: ['x = 1'] }), true);
  assert.equal(onlyComments({ file: 'a.py', start: 1, newLines: ['# why', 'x = 1  '], oldLines: ['x = 1'] }), true);
  assert.equal(onlyComments({ file: 'a.py', start: 1, newLines: ['        c()'], oldLines: ['    c()'] }), false, 'in Python, indentation is code');
  assert.equal(onlyComments({ file: 'a.rs', start: 1, newLines: ['*p = 2;'], oldLines: ['*p = 1;'] }), false, 'a dereference is not a comment');
  assert.equal(onlyComments({ file: 'a.java', start: 1, newLines: ['--i;'], oldLines: ['i--;'] }), false, 'a decrement is not a comment');
  assert.equal(onlyComments({ file: 'a.ts', start: 1, newLines: ['#count = 2;'], oldLines: ['#count = 1;'] }), false, 'a private field is not a comment');
  assert.equal(onlyComments({ file: 'a.go', start: 1, newLines: [' * new wording', ' */'], oldLines: [' * old wording', ' */'] }), true, 'block comment lines');
  assert.equal(onlyComments({ file: 'a.rs', start: 1, newLines: ['#[inline]', 'fn f() {}'], oldLines: ['fn f() {}'] }), false, 'a Rust attribute is code');
  assert.equal(onlyComments({ file: 'a.ts', start: 1, newLines: ['x = 2'], oldLines: ['x = 1'] }), false);
});

test('undone puts the old lines back, keeps line endings, and refuses a file that moved on', () => {
  const h: Hunk = { file: 'a', start: 2, newLines: ['B', 'C'], oldLines: ['b'] };
  assert.equal(undone('a\nB\nC\nd\n', h), 'a\nb\nd\n');
  assert.equal(undone('a\r\nB\r\nC\r\nd', h), 'a\r\nb\r\nd');
  assert.equal(undone('a\nX\nC\nd\n', h), undefined);
  assert.equal(undone('a\n', h), undefined);
  assert.equal(undone('a\nb\n', { file: 'a', start: 2, newLines: [], oldLines: ['gone'] }), 'a\ngone\nb\n', 'a deletion is put back');
});

test('an undone-change mutant names the region and the old code', () => {
  const m = undoMutant({ file: 'src/a.ts', start: 4, newLines: ['x', 'y'], oldLines: ['  return a + b;', ''] }, 'survived');
  assert.deepEqual(m, { id: 'undo:src/a.ts:4', file: 'src/a.ts', line: 4, endLine: 5, mutator: 'ChangeUndone', replacement: 'back to: return a + b;', status: 'survived' });
  assert.equal(undoMutant({ file: 'a', start: 1, newLines: ['x'], oldLines: [] }, 'killed').replacement, 'without the added lines');
  assert.equal(undoMutant({ file: 'a', start: 1, newLines: ['x'], oldLines: ['y'.repeat(200)] }, 'killed').replacement?.endsWith('...'), true);
  assert.match(survivorLines([m]), /src\/a\.ts:4-5 ChangeUndone: the whole change here undone, back to: return a \+ b;\. Every test still passes without it/);
});

test('undoMutants undoes each region in turn, judges it with the suite and restores the file', async () => {
  const { root, base, cleanup } = repo();
  try {
    const hunks = await changedHunks(root, base, undefined, ['src/a.js']);
    assert.deepEqual(hunks, [{ file: 'src/a.js', start: 1, newLines: ['ONE', 'TWO', 'THREE'], oldLines: ['one', 'two', 'three'] }]);
    const ctx = { root, timeoutMs: 60_000, overrides: {}, log: quiet };
    const a = fakeAdapter();
    assert.deepEqual((await undoMutants(a, ctx, { hunks, limit: 5 })).map((m) => m.status), ['survived'], 'no test notices the change');
    write(root, 'test/notice.test.js', 'expects src/a.js TWO\n');
    assert.deepEqual((await undoMutants(a, ctx, { hunks, limit: 5, suiteMs: 10 })).map((m) => m.status), ['killed']);
    assert.equal(readFileSync(join(root, 'src/a.js'), 'utf8'), 'ONE\nTWO\nTHREE\n', 'the file is put back');
    assert.deepEqual(await undoMutants(a, ctx, { hunks, limit: 0 }), [], 'past the limit nothing runs');
    const same = fakeAdapter({ sameRuntime: () => true });
    assert.deepEqual(await undoMutants(same, ctx, { hunks, limit: 5 }), [], 'a change that runs the same is skipped');
    const builds = fakeAdapter({ buildError: (r) => r.stdout.includes('BUILD ERROR') });
    const broken: Hunk[] = [{ ...hunks[0]!, oldLines: ['BUILDFAIL'] }];
    assert.deepEqual((await undoMutants(builds, ctx, { hunks: broken, limit: 5 })).map((m) => m.status), ['error'], 'old code that no longer builds is an error');
    const stale: Hunk[] = [{ ...hunks[0]!, newLines: ['other'] }];
    assert.deepEqual(await undoMutants(a, ctx, { hunks: stale, limit: 5 }), [], 'a region that no longer matches the file is skipped');
  } finally {
    cleanup();
  }
});

test('the suite override, else the adapter\'s own undo command, judges an undone change', () => {
  const ctx = { root: '/r', timeoutMs: 5, overrides: {}, log: quiet };
  const a = fakeAdapter();
  assert.equal(undoCommand(a, ctx).argv.length, 2);
  assert.deepEqual(undoCommand(a, { ...ctx, overrides: { suite: ['make', 'test'] } }).argv, ['make', 'test']);
  assert.deepEqual(undoCommand(fakeAdapter({ undoCommand: () => ({ argv: ['own'], cwd: '/r' }) }), ctx).argv, ['own']);
  assert.deepEqual(undoable(a, [
    { file: 'src/a.js', start: 1, newLines: ['x'], oldLines: ['y'] },
    { file: 'test/a.test.js', start: 1, newLines: ['x'], oldLines: ['y'] },
    { file: 'src/a.py', start: 1, newLines: ['x'], oldLines: ['y'] },
    { file: 'src/b.js', start: 1, newLines: ['// x'], oldLines: [] },
  ]).map((h) => h.file), ['src/a.js']);
});

test('prepare adds the undone change to the mutants, so "all caught" is no longer the end', async () => {
  const { root, base, cleanup } = repo();
  try {
    write(root, 'test/a.test.js', 'kills src/a.js:1\nkills src/a.js:2\nkills src/a.js:3\n');
    const s = { root, base, runs: 2, timeoutMs: 60_000, overrides: {}, log: quiet, adapters: [fakeAdapter()] };
    const off = await prepare({ ...s, undo: false, outDir: join(root, '.catchwright', 'runs', 'off') });
    assert.match(nothingToDo(off) ?? '', /already catch all 3/);
    const out = join(root, '.catchwright', 'runs', 'on');
    const plan = await prepare({ ...s, outDir: out });
    assert.equal(plan.undoLimit, 20);
    assert.deepEqual(plan.langs[0]?.before.mutants.map((m) => `${m.id}=${m.status}`).slice(-1), ['undo:src/a.js:1=survived']);
    assert.equal(nothingToDo(plan), undefined);
    assert.match(readFileSync(plan.promptPath, 'utf8'), /src\/a\.js:1-3 ChangeUndone/);
    write(root, 'test/new.test.js', 'expects src/a.js THREE\n');
    const v = await verify(plan, { outDir: out, prune: false, log: quiet, adapters: [fakeAdapter()] });
    assert.deepEqual(v.kept, ['test/new.test.js']);
    assert.deepEqual(v.langs[0]?.newlyCaught, ['undo:src/a.js:1']);
  } finally {
    cleanup();
  }
});

const res = (stdout: string, code = 101): ExecResult => ({ code, stdout, stderr: '', timedOut: false, ms: 1 });

test('each compiled language tells a build failure from a failing test', () => {
  assert.equal(rustBuildError(res('error: could not compile `bytes` (lib) due to 1 previous error')), true);
  assert.equal(rustBuildError(res('error: test failed, to rerun pass `--lib`')), false);
  assert.equal(goBuildError(res('FAIL\tgithub.com/x/y [build failed]')), true);
  assert.equal(goBuildError(res('--- FAIL: TestX\nFAIL\tgithub.com/x/y\t0.1s')), false);
  assert.equal(javaBuildError(res('[ERROR] COMPILATION ERROR :')), true);
  assert.equal(javaBuildError(res('Tests run: 3, Failures: 1')), false);
});

test('Rust judges an undone change with doctests too', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cw-undo-rs-'));
  try {
    write(dir, 'Cargo.toml', '[package]\nname = "x"\nversion = "0.1.0"\n');
    const ctx = { root: dir, timeoutMs: 60_000, overrides: {}, log: quiet };
    assert.ok(rustAdapter.testCommand(ctx).argv.includes('--tests'));
    assert.ok(!(rustAdapter.undoCommand?.(ctx).argv ?? ['--tests']).includes('--tests'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('TypeScript: a change to types only runs the same', () => {
  const root = process.cwd();
  assert.equal(sameRuntime(root, 'a.ts', 'export function f(x: number) { return x; }', 'export function f(x: number | string): unknown { return x; }'), true);
  assert.equal(sameRuntime(root, 'a.ts', 'export const x = 1;', 'export const x = 2;'), false);
  assert.equal(sameRuntime(root, 'a.js', 'x', 'x'), false, 'only TypeScript files');
});

test('the report says how many undone changes the tests notice, before and after', () => {
  const u = (status: 'killed' | 'survived' | 'error', line = 1) => undoMutant({ file: 'a.ts', start: line, newLines: ['x'], oldLines: ['y'] }, status);
  const run = (...mutants: ReturnType<typeof u>[]) => ({ tool: 'fake', ms: 1, mutants });
  const v = { kept: [], dropped: [], reverted: [], notes: { criteria: [], suspectedBugs: [], equivalent: [] }, ms: 1 };
  const langs = [{ lang: 'typescript' as const, before: run(u('survived'), u('killed', 2), u('error', 3)), after: run(u('killed'), u('killed', 2), u('error', 3)), newlyCaught: [], lost: [] }];
  assert.deepEqual(undoLines({ ...v, langs }), ['', 'Each changed region was also undone, back to its old code, as one more planted bug. The tests noticed 1 of 2 before and 2 of 2 after.']);
  assert.deepEqual(undoLines({ ...v, langs: [{ ...langs[0]!, before: run(), after: run() }] }), []);
});

test("when undone regions don't build alone, their file is undone whole, then the whole change", async () => {
  const { root, cleanup } = repo();
  try {
    const ctx = { root, timeoutMs: 60_000, overrides: {}, log: quiet };
    const a = fakeAdapter({ buildError: (r) => r.stdout.includes('BUILD ERROR') });
    write(root, 'src/b.js', 'new b\n');
    write(root, 'test/n.test.js', 'expects src/a.js top\nexpects src/b.js b\n');
    const pair: Hunk[] = [
      { file: 'src/a.js', start: 1, newLines: ['ONE'], oldLines: ['top NEEDS:zed'] },
      { file: 'src/a.js', start: 3, newLines: ['THREE'], oldLines: ['DEF:zed'] },
    ];
    write(root, 'src/a.js', 'ONE top\nTWO\nTHREE\n');
    const fixed: Hunk[] = [{ ...pair[0]!, newLines: ['ONE top'] }, pair[1]!];
    const ms = await undoMutants(a, ctx, { hunks: fixed, limit: 9 });
    assert.deepEqual(ms.map((m) => `${m.id}=${m.status}`), ['undo:src/a.js:1=error', 'undo:src/a.js:3=survived', 'undo:src/a.js=survived']);
    assert.equal(ms[2]?.replacement, 'every change in src/a.js undone together');
    assert.equal(readFileSync(join(root, 'src/a.js'), 'utf8'), 'ONE top\nTWO\nTHREE\n');
    const across: Hunk[] = [
      { file: 'src/a.js', start: 1, newLines: ['ONE top'], oldLines: ['top NEEDS:zed DEF:yak'] },
      { file: 'src/b.js', start: 1, newLines: ['new b'], oldLines: ['b DEF:zed NEEDS:yak'] },
    ];
    const all = await undoMutants(a, ctx, { hunks: across, limit: 9 });
    assert.deepEqual(all.map((m) => `${m.id}=${m.status}`), ['undo:src/a.js:1=error', 'undo:src/b.js:1=error', 'undo:*=survived']);
    assert.equal(all[2]?.replacement, 'every change undone together (2 files)');
    assert.deepEqual((await undoMutants(a, ctx, { hunks: across, limit: 2 })).map((m) => m.id), ['undo:src/a.js:1', 'undo:src/b.js:1'], 'the limit counts every run');
  } finally {
    cleanup();
  }
});

test('undoing a file the change created removes it for the run, then puts it back', async () => {
  const { root, cleanup } = repo();
  try {
    write(root, 'src/new.js', 'fresh\n');
    write(root, 'test/n.test.js', 'expects src/new.js fresh\n');
    const ctx = { root, timeoutMs: 60_000, overrides: {}, log: quiet };
    const h: Hunk = { file: 'src/new.js', start: 1, newLines: ['fresh'], oldLines: [], created: true };
    assert.deepEqual((await undoMutants(fakeAdapter(), ctx, { hunks: [h], limit: 3 })).map((m) => m.status), ['killed']);
    assert.equal(readFileSync(join(root, 'src/new.js'), 'utf8'), 'fresh\n');
  } finally {
    cleanup();
  }
});

test('an undo the new tests need just to build counts as caught, but only if it built and survived before', () => {
  const m = (id: string, status: 'survived' | 'error' | 'killed') => ({ id, file: 'a.rs', line: 1, mutator: 'ChangeUndone', status });
  const before = { mutants: [m('undo:a.rs:1', 'survived'), m('undo:a.rs:9', 'error')], ms: 0, tool: 'cargo-mutants' };
  const after = needed([m('undo:a.rs:1', 'error'), m('undo:a.rs:9', 'error'), m('undo:a.rs:20', 'error')], before);
  assert.deepEqual(after.map((x) => x.status), ['killed', 'error', 'error']);
  assert.equal(after[0]?.neededToBuild, true);
  assert.deepEqual(needed([m('undo:a.rs:1', 'error')]).map((x) => x.status), ['error']);
});

test('an undone change may run five times a full suite run, at least a minute, never past the overall limit', () => {
  assert.equal(undoTimeLimit(1_800_000), 1_800_000, 'no suite time known: the overall limit');
  assert.equal(undoTimeLimit(1_800_000, 2_000), 60_000);
  assert.equal(undoTimeLimit(1_800_000, 100_000), 500_000);
  assert.equal(undoTimeLimit(300_000, 100_000), 300_000);
});
