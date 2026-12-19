import assert from 'node:assert/strict';
import { readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { prepare } from '../src/plan.js';
import { REPORT_VERSION, withStandards, writeReport } from '../src/run.js';
import { EVIDENCE } from '../src/seikika.js';
import { verify } from '../src/verify.js';
import { fakeAdapter, quiet, repo, write } from './helpers.js';

type Schema = { $ref?: string; type?: string | string[]; required?: string[]; properties?: Record<string, Schema>; items?: Schema; enum?: unknown[]; const?: unknown; $defs?: Record<string, Schema> };

const ROOT = join(import.meta.dirname, '..', '..');
const schema = JSON.parse(readFileSync(join(ROOT, 'docs', 'public', 'report.schema.json'), 'utf8')) as Schema;

function kindOf(value: unknown): string {
  if (Array.isArray(value)) return 'array';
  if (value === null) return 'null';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

/** Enough of JSON Schema for this file: $ref, type, required, properties, items, enum, const. */
function check(value: unknown, s: Schema, path: string, problems: string[]): void {
  if (s.$ref) return check(value, schema.$defs?.[s.$ref.replace('#/$defs/', '')] ?? {}, path, problems);
  if (s.const !== undefined && value !== s.const) problems.push(`${path}: expected ${JSON.stringify(s.const)}`);
  if (s.enum && !s.enum.includes(value)) problems.push(`${path}: ${JSON.stringify(value)} is not one of ${JSON.stringify(s.enum)}`);
  const kind = kindOf(value);
  const types = s.type === undefined ? [] : Array.isArray(s.type) ? s.type : [s.type];
  if (types.length > 0 && !types.includes(kind) && !(types.includes('number') && kind === 'integer')) problems.push(`${path}: expected ${types.join(' or ')}, got ${kind}`);
  if (Array.isArray(value) && s.items) value.forEach((v, i) => check(v, s.items as Schema, `${path}[${i}]`, problems));
  if (kind === 'object') checkObject(value as Record<string, unknown>, s, path, problems);
}

function checkObject(o: Record<string, unknown>, s: Schema, path: string, problems: string[]): void {
  for (const r of s.required ?? []) if (!(r in o)) problems.push(`${path}: missing ${r}`);
  for (const [k, sub] of Object.entries(s.properties ?? {})) if (k in o) check(o[k], sub, `${path}.${k}`, problems);
}

test('report.json follows its published schema', async () => {
  const { root, base, cleanup } = repo();
  const out = mkdtempSync(join(tmpdir(), 'cw-report-'));
  try {
    const adapters = [fakeAdapter()];
    const plan = await prepare({ root, base, runs: 2, timeoutMs: 60_000, overrides: {}, outDir: out, log: quiet, adapters, undo: false });
    write(root, 'test/new.test.js', 'kills src/a.js:2\n');
    write(out, 'notes.json', JSON.stringify({ criteria: ['c'], equivalent_mutants: [{ mutant: 'src/a.js:3 Flip', why: 'same' }], suspected_bugs: [{ file: 'src/a.js', why: 'w' }] }));
    const verdict = await verify(plan, { outDir: out, prune: false, log: quiet, adapters });
    // Written after verify, which removes any new file that isn't a test; a project's standards are committed.
    write(root, 'standards/caught.yaml', `id: https://example.org/s/caught\nmust: Catch them all.\nwhy: W.\nfix: F.\nevidence: ${EVIDENCE}\nrequire: {missed: 0, kept_files: {min: 1}}\n`);
    write(root, 'standards/broken.yaml', 'id: x\nmust: m\nwhy: w\nfix: f\nevidence: https://a.b/v1\nrequire: {n: 1}\n');
    writeReport(out, withStandards({ plan, verdict, rounds: 1, agent: { kind: 'command', ms: 5, exit: 0 }, challenge: { claims: 1, covered: [], refuted: [], upheld: [], unjudged: [], challenger: { exit: 0, timedOut: false, claims: 0 } } }, root));
    const report = JSON.parse(readFileSync(join(out, 'report.json'), 'utf8')) as Record<string, unknown>;
    assert.equal(report['version'], REPORT_VERSION);
    assert.equal((report['standards'] as { clauses: unknown[] }).clauses.length, 1, 'the standards section is in the report checked');
    const problems: string[] = [];
    check(report, schema, 'report', problems);
    assert.deepEqual(problems, []);
    const broken: string[] = [];
    check({ ...report, version: 2, verdict: { kept: [] } }, schema, 'report', broken);
    assert.ok(broken.some((p) => /version: expected 1/.test(p)) && broken.some((p) => /missing dropped/.test(p)), 'the check itself works');
  } finally {
    cleanup();
    rmSync(out, { recursive: true, force: true });
  }
});
