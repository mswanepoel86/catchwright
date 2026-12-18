import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

interface Counts { caught: number; missed: number; errors: number; unsteady: number }
interface Bench {
  counts: (e: Counts & { lang: string }) => Counts;
  differences: (expected: Counts | undefined, got: Counts) => string[];
  kind: (expected: Counts | undefined, got: Counts) => string;
}

// dist/test -> repository root
const ROOT = join(import.meta.dirname, '..', '..');
const load = async (): Promise<Bench> => (await import(pathToFileURL(join(ROOT, 'scripts', 'bench.mjs')).href)) as Bench;
const c = (caught: number, missed: number, errors = 0, unsteady = 0): Counts => ({ caught, missed, errors, unsteady });

test('bench: a count that changes fails and says what kind of change it is', async () => {
  const b = await load();
  assert.deepEqual(b.counts({ lang: 'go', ...c(3, 1, 2, 0) }), c(3, 1, 2, 0));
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
