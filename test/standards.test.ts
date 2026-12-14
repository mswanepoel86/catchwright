import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadStandards, parseStandards, renderStandards } from '../src/standards.js';
import { write } from './helpers.js';

test('the built-in standard parses, and its gates are the four the harness enforces', () => {
  const clauses = loadStandards(mkdtempSync(join(tmpdir(), 'cw-std-')));
  assert.deepEqual(clauses.filter((c) => c.level === 'gate').map((c) => c.id), ['CW-ADD-ONLY', 'CW-STABLE', 'CW-SUITE', 'CW-EARNS']);
  for (const c of clauses) assert.ok(c.examples.length > 0, `${c.id} has examples`);
  const text = renderStandards(clauses);
  assert.match(text, /### CW-STABLE: Kept tests pass every time \(enforced: tests that break it are discarded\)/);
  assert.match(text, /- Good: expect\(round\(2\.5\)\)\.toBe\(3\)/);
});

test('a project adds clauses and may replace advisory ones, but not gates', () => {
  const root = mkdtempSync(join(tmpdir(), 'cw-std-'));
  try {
    const clause = (id: string): string =>
      `  - id: ${id}\n    level: advisory\n    title: Ours\n    statement: Use our factories.\n    why: Consistency.\n    check: Review.\n`;
    write(root, '.catchwright/standards.yaml', `clauses:\n${clause('ACME-1')}${clause('CW-EXACT')}`);
    const clauses = loadStandards(root);
    assert.equal(clauses.find((c) => c.id === 'CW-EXACT')?.source, '.catchwright/standards.yaml');
    assert.equal(clauses.at(-1)?.id, 'ACME-1');
    write(root, '.catchwright/standards.yaml', `clauses:\n${clause('CW-STABLE')}`);
    assert.throws(() => loadStandards(root), /CW-STABLE is a built-in gate/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('malformed standards name the file and clause', () => {
  assert.throws(() => parseStandards('{}', 'f.yaml'), /f\.yaml: expected a top-level "clauses" list/);
  assert.throws(() => parseStandards('clauses: [{id: A, level: must}]', 'f.yaml'), /f\.yaml clause 1: level must be gate or advisory/);
  assert.throws(() => parseStandards('clauses: [{id: A, level: gate, title: T}]', 'f.yaml'), /statement must be a non-empty string/);
  const base = 'id: A, level: gate, title: T, statement: S, why: W, check: C';
  assert.throws(() => parseStandards(`clauses: [{${base}, examples: x}]`, 'f'), /examples must be a list/);
  assert.throws(() => parseStandards(`clauses: [{${base}, examples: [{situation: s, expect: maybe, reason: r}]}]`, 'f'), /expect must be pass or fail/);
  assert.equal(parseStandards(`clauses: [{${base}}]`, 'f')[0]?.examples.length, 0);
});
