// Loads the test-writing standard: Catchwright's own clauses plus any the project adds.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

export type Level = 'gate' | 'advisory';

export interface Example {
  situation: string;
  expect: 'pass' | 'fail';
  reason: string;
}

export interface Clause {
  id: string;
  level: Level;
  title: string;
  statement: string;
  why: string;
  check: string;
  examples: Example[];
  /** Where the clause came from: "catchwright" or the project file's path. */
  source: string;
}

/** The standard shipped with Catchwright. */
export const BUILTIN_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'standards', 'tests.yaml');
/** Where a project adds its own clauses. */
export const PROJECT_PATH = join('.catchwright', 'standards.yaml');

function str(v: unknown, what: string): string {
  if (typeof v !== 'string' || v.trim() === '') throw new Error(`${what} must be a non-empty string`);
  return v.trim();
}

function toExample(v: unknown, where: string): Example {
  const o = (v ?? {}) as Record<string, unknown>;
  const expect = o['expect'];
  if (expect !== 'pass' && expect !== 'fail') throw new Error(`${where}: expect must be pass or fail`);
  return { situation: str(o['situation'], `${where}.situation`), expect, reason: str(o['reason'], `${where}.reason`) };
}

function toClause(v: unknown, source: string, i: number): Clause {
  const o = (v ?? {}) as Record<string, unknown>;
  const where = `${source} clause ${i + 1}`;
  const level = o['level'];
  if (level !== 'gate' && level !== 'advisory') throw new Error(`${where}: level must be gate or advisory`);
  const examples = o['examples'] ?? [];
  if (!Array.isArray(examples)) throw new Error(`${where}: examples must be a list`);
  return {
    id: str(o['id'], `${where}.id`),
    level,
    title: str(o['title'], `${where}.title`),
    statement: str(o['statement'], `${where}.statement`),
    why: str(o['why'], `${where}.why`),
    check: str(o['check'], `${where}.check`),
    examples: examples.map((e, j) => toExample(e, `${where} example ${j + 1}`)),
    source,
  };
}

/** Parses one standards file. Throws with the file and clause on a malformed entry. */
export function parseStandards(text: string, source: string): Clause[] {
  const doc = (parse(text) ?? {}) as Record<string, unknown>;
  const clauses = doc['clauses'];
  if (!Array.isArray(clauses)) throw new Error(`${source}: expected a top-level "clauses" list`);
  return clauses.map((c, i) => toClause(c, source, i));
}

/**
 * The built-in clauses, then the project's. A project clause with the id of a
 * built-in advisory clause replaces it; built-in gates can't be replaced, since
 * the harness enforces them in code.
 */
export function loadStandards(root: string, builtinPath = BUILTIN_PATH): Clause[] {
  const builtin = parseStandards(readFileSync(builtinPath, 'utf8'), 'catchwright');
  const projectFile = join(root, PROJECT_PATH);
  if (!existsSync(projectFile)) return builtin;
  const own = parseStandards(readFileSync(projectFile, 'utf8'), PROJECT_PATH);
  const out = [...builtin];
  for (const c of own) {
    const at = out.findIndex((b) => b.id === c.id);
    if (at < 0) out.push(c);
    else if (out[at]?.level === 'gate' && out[at]?.source === 'catchwright')
      throw new Error(`${PROJECT_PATH}: ${c.id} is a built-in gate and can't be replaced`);
    else out[at] = c;
  }
  return out;
}

/** The standard as the agent reads it: every clause, with one passing and one failing example. */
export function renderStandards(clauses: Clause[]): string {
  const parts = clauses.map((c) => {
    const tag = c.level === 'gate' ? 'enforced: tests that break it are discarded' : 'expected';
    const ex = [c.examples.find((e) => e.expect === 'pass'), c.examples.find((e) => e.expect === 'fail')]
      .filter((e): e is Example => e !== undefined)
      .map((e) => `  - ${e.expect === 'pass' ? 'Good' : 'Bad'}: ${e.situation} (${e.reason})`);
    return [`### ${c.id}: ${c.title} (${tag})`, c.statement, `Why: ${c.why}`, ...ex].join('\n');
  });
  return parts.join('\n\n');
}
