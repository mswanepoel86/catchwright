import assert from 'node:assert/strict';
import test from 'node:test';
import { mutateSteady } from '../src/plan.js';
import { score, scoreText } from '../src/score.js';
import { scope, settle, unsure } from '../src/steady.js';
import type { ChangedLines, Mutant, MutantStatus, MutationRun } from '../src/types.js';
import type { Hunk } from '../src/undo.js';
import { fakeAdapter, quiet } from './helpers.js';

const m = (id: string, status: MutantStatus, extra: Partial<Mutant> = {}): Mutant => ({ id, file: 'src/a.js', line: 1, mutator: 'M', status, ...extra });
const run = (...mutants: Mutant[]): MutationRun => ({ tool: 'fake', ms: 10, mutants });

test('unsure: only against a baseline, and only the newly caught', () => {
  const before = run(m('a', 'survived'), m('b', 'killed'), m('c', 'survived'), m('d', 'killed'));
  const after = run(m('a', 'killed'), m('b', 'survived'), m('c', 'survived'), m('d', 'killed'), m('e', 'timeout'), m('f', 'timeout'));
  assert.deepEqual([...unsure(undefined, after)], []);
  assert.deepEqual([...unsure(run(...before.mutants, m('f', 'survived')), after)].sort(), ['a', 'f']);
});

test('scope: only the lines and undone regions that hold the mutants', () => {
  const h1: Hunk = { file: 'src/a.js', start: 3, newLines: ['p', 'q'], oldLines: ['x'] };
  const h2: Hunk = { file: 'src/b.js', start: 9, newLines: ['r'], oldLines: ['y'] };
  const ms = [
    m('a', 'killed', { line: 2, endLine: 4 }),
    m('b', 'killed', { file: 'src/b.js', line: 7 }),
    m('skip', 'killed', { line: 30 }),
    m('undo:src/a.js:3', 'killed', { mutator: 'ChangeUndone', line: 3 }),
  ];
  const s = scope(ms, new Set(['a', 'b', 'undo:src/a.js:3']), [h1, h2]);
  assert.deepEqual(s.changed, [['src/a.js', [2, 3, 4]], ['src/b.js', [7]]]);
  assert.deepEqual(s.hunks, [h1]);
  assert.deepEqual(scope([m('undo:src/b.js', 'killed', { mutator: 'ChangeUndone' })], new Set(['undo:src/b.js']), [h1, h2]).hunks, [h2]);
  assert.deepEqual(scope([m('undo:*', 'killed', { mutator: 'ChangeUndone' })], new Set(['undo:*']), [h1, h2]).hunks, [h1, h2]);
});

test('settle: a result that changes side, or that any rerun fails to confirm, is unsteady and left out of the score', () => {
  const first = run(m('a', 'killed'), m('b', 'timeout'), m('c', 'killed'), m('d', 'survived'), m('e', 'killed'), m('f', 'killed'));
  const again = run(m('a', 'survived'), m('b', 'timeout'), m('c', 'error'), m('d', 'survived'), m('f', 'killed'));
  const twice = run(m('b', 'timeout'), m('c', 'error'), m('e', 'killed'), m('f', 'killed'));
  const out = settle(first, [again, twice], new Set(['a', 'b', 'c', 'e', 'f']));
  // a flips; c errored on both reruns; e was missing on the first rerun; f was confirmed by both.
  assert.deepEqual(out.mutants.map((x) => x.status), ['unsteady', 'timeout', 'unsteady', 'survived', 'unsteady', 'killed']);
  assert.equal(out.mutants[0]?.was, 'killed');
  assert.equal(out.ms, 30);
  const sc = score(out.mutants);
  assert.deepEqual([sc.caught, sc.missed, sc.errors, sc.unsteady], [2, 1, 0, 3]);
  assert.equal(scoreText(sc), '2 of 3 mutants; 3 gave a different result when run again');
  assert.equal(scoreText({ ...sc, errors: 2 }), "2 of 3 mutants; 2 more couldn't be built or run; 3 gave a different result when run again");
});

test('settle: a mutant the old tests caught and now miss is unsteady without a rerun', () => {
  const before = run(m('a', 'killed'), m('b', 'killed'), m('c', 'survived'));
  const after = run(m('a', 'survived'), m('b', 'killed'), m('c', 'survived'));
  const out = settle(after, [], new Set(), before);
  assert.deepEqual(out.mutants.map((x) => [x.status, x.was]), [['unsteady', 'survived'], ['killed', undefined], ['survived', undefined]]);
  assert.equal(out.ms, 10);
});

test('mutateSteady: reruns only the newly caught lines, not timeouts, and marks a flip unsteady', async () => {
  const calls: ChangedLines[] = [];
  let n = 0;
  const adapter = fakeAdapter({
    mutate: (_ctx, changed) => {
      calls.push(changed);
      n++;
      // Line 1 is caught on the first run only; line 2 is always a survivor; line 3 times out every time.
      const all = [m('L1', n === 1 ? 'killed' : 'survived', { line: 1 }), m('L2', 'survived', { line: 2 }), m('L3', 'timeout', { line: 3 })];
      return Promise.resolve(run(...all.filter((x) => changed.get('src/a.js')?.includes(x.line))));
    },
  });
  const ctx = { root: '/x', timeoutMs: 1000, overrides: {}, log: quiet };
  const before = run(m('L1', 'survived', { line: 1 }), m('L2', 'survived', { line: 2 }), m('L3', 'timeout', { line: 3 }));
  const out = await mutateSteady(adapter, ctx, { changed: [['src/a.js', [1, 2, 3]]], before });
  assert.deepEqual(calls.map((c) => [...c]), [[['src/a.js', [1, 2, 3]]], [['src/a.js', [1]]]]);
  assert.deepEqual(out.mutants.map((x) => x.status), ['unsteady', 'survived', 'timeout']);

  calls.length = 0;
  n = 0;
  const off = await mutateSteady(adapter, ctx, { changed: [['src/a.js', [1, 2, 3]]], before }, 20, 0);
  assert.equal(calls.length, 1);
  assert.equal(off.mutants[0]?.status, 'killed');

  calls.length = 0;
  n = 5;
  const twice = await mutateSteady(adapter, ctx, { changed: [['src/a.js', [2]]] }, 20, 2);
  assert.equal(calls.length, 1, 'no baseline, so no rerun');
  assert.equal(twice.mutants.length, 1);

  calls.length = 0;
  n = 5;
  const caughtBefore = run(m('L2', 'killed', { line: 2 }));
  const dropped = await mutateSteady(adapter, ctx, { changed: [['src/a.js', [2]]], before: caughtBefore });
  assert.equal(calls.length, 1, 'a lost mutant needs no rerun');
  assert.equal(dropped.mutants[0]?.status, 'unsteady');
  const kept = await mutateSteady(adapter, ctx, { changed: [['src/a.js', [2]]], before: caughtBefore }, 20, 0);
  assert.equal(kept.mutants[0]?.status, 'survived', 'with rechecks off it stays a lost mutant');
});
