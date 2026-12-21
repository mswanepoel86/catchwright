import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

interface Totals { caught: number; missed: number; errors: number; unsteady: number }
interface Counts extends Totals { mutants?: string[] }
interface Bench {
  counts: (e: Totals & { lang: string; mutants?: { id: string; status: string }[] }) => Counts;
  differences: (expected: Counts | undefined, got: Counts) => string[];
  kind: (expected: Counts | undefined, got: Counts) => string;
}

// dist/test -> repository root
const ROOT = join(import.meta.dirname, '..', '..');
const load = async (): Promise<Bench> => (await import(pathToFileURL(join(ROOT, 'scripts', 'bench.mjs')).href)) as Bench;
const c = (caught: number, missed: number, errors = 0, unsteady = 0): Totals => ({ caught, missed, errors, unsteady });

test('bench: a count that changes fails and says what kind of change it is', async () => {
  const b = await load();
  assert.deepEqual(b.counts({ lang: 'go', ...c(3, 1, 2, 0) }), { ...c(3, 1, 2, 0), mutants: [] });
  assert.deepEqual(b.counts({ lang: 'go', ...c(1, 1), mutants: [{ id: 'b:2', status: 'survived' }, { id: 'a:1', status: 'killed' }] }).mutants, ['a:1 killed', 'b:2 survived']);
  const was = { ...c(1, 1), mutants: ['a:1 killed', 'b:2 survived'] };
  const swapped = { ...c(1, 1), mutants: ['a:1 survived', 'b:2 killed'] };
  assert.deepEqual(b.differences(was, swapped), ['2 mutant(s) changed: a:1: killed -> survived; b:2: survived -> killed'], 'same counts, a swap');
  const timedOut = { ...was, mutants: ['a:1 timeout', 'b:2 survived'] };
  assert.deepEqual(b.differences(was, timedOut), [], 'killed and timeout are both caught; which one depends on the machine');
  const missedKind = { ...was, mutants: ['a:1 killed', 'b:2 no_coverage'] };
  assert.equal(b.differences(was, missedKind).length, 1, 'any other switch still counts');
  assert.equal(b.kind(was, swapped), 'different results');
  assert.equal(b.kind(was, { ...c(1, 1), mutants: ['a:1 killed', 'c:3 survived'] }), 'different mutants planted');
  assert.deepEqual(b.differences(c(4, 0), c(4, 0)), []);
  assert.deepEqual(b.differences(c(4, 0), c(3, 1)), ['caught 4 -> 3', 'missed 0 -> 1']);
  assert.deepEqual(b.differences(undefined, c(1, 0)), ['no expected counts yet: run with --update']);
  assert.equal(b.kind(c(4, 0), c(3, 1)), 'lost a catch');
  assert.equal(b.kind(c(3, 1), c(4, 0)), 'more caught than expected');
  assert.equal(b.kind(c(4, 0), c(4, 1)), 'different mutants planted');
  assert.equal(b.kind(c(3, 1), c(3, 0, 1)), 'different results');
  assert.equal(b.kind(undefined, c(1, 0)), 'new');
});

test('bench: every case names a pinned commit, a language and kept tests that exist', () => {
  const file = JSON.parse(readFileSync(join(ROOT, 'bench', 'cases.json'), 'utf8')) as { cases: { name: string; lang: string; commit: string; kept: string[] }[] };
  const langs = new Set(file.cases.map((k) => k.lang));
  for (const l of ['typescript', 'python', 'java', 'go', 'rust']) assert.ok(langs.has(l), `no ${l} case`);
  for (const k of file.cases) {
    assert.match(k.commit, /^[0-9a-f]{40}$/, `${k.name}: pin a full commit`);
    assert.ok(k.kept.length > 0, `${k.name}: no kept tests`);
    for (const f of k.kept) readFileSync(join(ROOT, 'bench', 'kept', k.name, f));
  }
});
