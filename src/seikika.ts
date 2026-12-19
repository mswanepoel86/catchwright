// A project's seikika standards, read without the seikika binary.
//
// Seikika keeps standards two ways. Portable clauses (OpenClauseSpec: six fields, decided on
// facts) live as YAML files, often beside a .guide.yaml that says how strictly to apply them.
// A portal manifest (seikika.yaml) holds rubrics: questions a reviewer answers, with examples.
//
// Catchwright uses both. The testing ones go into the agent's brief. Clauses written against
// Catchwright's own facts (EVIDENCE below) are decided on every run and score, and a failing
// one at trial gate fails the command.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { parse } from 'yaml';
import { decide, InvalidClause, parseClause, testText } from './clause.js';
import type { Decision, Facts, SpecClause } from './clause.js';
import { isCaught, isMissed } from './score.js';
import type { MutationRun } from './types.js';
import type { Verdict } from './verify.js';

/** The measurement contract for the facts Catchwright reports. A change in what a fact means gets a new id. */
export const EVIDENCE = 'https://mswanepoel86.github.io/catchwright/evidence/mutation/v1';

/** How strictly to apply a clause, as a seikika guide's trial says: only gate can fail the command. */
export type Trial = 'gate' | 'report' | 'review';

export interface FoundClause {
  clause: SpecClause;
  /** Repo-relative path of the clause file. */
  path: string;
  trial: Trial;
}

export interface Criterion {
  rubric: string;
  name: string;
  question: string;
  guidance?: string;
  examples: { verdict: 'pass' | 'fail'; case: string; reason?: string }[];
  path: string;
}

export interface Standards {
  clauses: FoundClause[];
  /** Files that look like clauses but break the format, with why. */
  invalid: { path: string; why: string }[];
  criteria: Criterion[];
  /** Includes the reader couldn't follow (a package from GitHub or a registry). */
  unread: string[];
}

export interface SeikikaConfig {
  /** Globs, relative to the project root, of more clause files. */
  clauses?: string[];
  /** The portal directory or manifest, when it isn't .seikika/ or the root. */
  portal?: string;
}

export interface ClauseResult {
  id: string;
  path: string;
  trial: Trial;
  decision: Decision;
  must: string;
  fix: string;
  /** Each requirement as the clause states it, with the fact Catchwright measured. */
  require: { fact: string; test: string; got?: number | boolean }[];
}

export interface StandardsResult {
  evidence: string;
  facts: Record<string, number | boolean>;
  clauses: ClauseResult[];
  invalid: { path: string; why: string }[];
}

const SKIP = new Set(['.git', 'node_modules', 'target', '.venv', 'venv', 'dist', 'build', '.catchwright']);
const TESTING = /\b(?:tests?|testing|tested|mutations?|mutants?|asserts?|assertions?|flaky|oracles?)\b/gi;
const TESTING_NAME = /tests?|testing|mutation|mutant|coverage|oracle|assert/i;
/** The most of each kind the brief shows, so a large handbook doesn't crowd out the task. */
const BRIEF_CLAUSES = 6;
const BRIEF_CRITERIA = 4;
const MAX_FILES = 5000;

/** A glob as a regex over repo-relative paths with forward slashes: ** any depth, * and ? within a name. */
export function globRegex(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*' && glob[i + 1] === '*') {
      i++;
      if (glob[i + 1] === '/') {
        i++;
        re += '(?:.*/)?';
      } else re += '.*';
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** Files under dir (repo-relative, forward slashes), skipping build and dependency folders. */
function walk(root: string, dir: string, out: string[] = []): string[] {
  const abs = join(root, dir);
  if (!existsSync(abs) || out.length >= MAX_FILES) return out;
  for (const e of readdirSync(abs, { withFileTypes: true })) {
    if (out.length >= MAX_FILES) break;
    const rel = dir === '' ? e.name : `${dir}/${e.name}`;
    if (e.isDirectory() && !SKIP.has(e.name)) walk(root, rel, out);
    else if (e.isFile()) out.push(rel);
  }
  return out;
}

/** Repo-relative files matching a glob; the walk starts at the glob's fixed leading folders. */
export function glob(root: string, pattern: string): string[] {
  const clean = pattern.replace(/^\.\//, '');
  const parts = clean.split('/');
  const fixed: string[] = [];
  for (const p of parts.slice(0, -1)) {
    if (/[*?]/.test(p)) break;
    fixed.push(p);
  }
  const re = globRegex(clean);
  return walk(root, fixed.join('/')).filter((f) => re.test(f));
}

function readYaml(path: string): unknown {
  try {
    return parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

/** The portal manifest: config, then .seikika/seikika.yaml, then seikika.yaml at the root. */
function manifestPath(root: string, cfg: SeikikaConfig): string | undefined {
  const tries = cfg.portal ? [cfg.portal, join(cfg.portal, 'seikika.yaml')] : ['.seikika/seikika.yaml', 'seikika.yaml'];
  return tries.map((t) => resolve(root, t)).find((p) => existsSync(p) && statSync(p).isFile());
}

function toCriteria(rubrics: unknown, path: string): Criterion[] {
  if (!Array.isArray(rubrics)) return [];
  const out: Criterion[] = [];
  for (const r of rubrics as Record<string, unknown>[]) {
    if (typeof r?.['name'] !== 'string' || !Array.isArray(r['criteria'])) continue;
    for (const c of r['criteria'] as Record<string, unknown>[]) {
      if (typeof c?.['name'] !== 'string' || typeof c['question'] !== 'string') continue;
      const examples = Array.isArray(c['examples'])
        ? (c['examples'] as Record<string, unknown>[])
            .filter((e) => (e?.['verdict'] === 'pass' || e?.['verdict'] === 'fail') && typeof e['case'] === 'string')
            .map((e) => ({ verdict: e['verdict'] as 'pass' | 'fail', case: e['case'] as string, ...(typeof e['reason'] === 'string' ? { reason: e['reason'] } : {}) }))
        : [];
      out.push({ rubric: r['name'], name: c['name'], question: c['question'], ...(typeof c['guidance'] === 'string' ? { guidance: c['guidance'] } : {}), examples, path });
    }
  }
  return out;
}

/** Rubric criteria from the manifest and the local files and package folders it includes. */
function readPortal(root: string, cfg: SeikikaConfig): { criteria: Criterion[]; files: string[]; unread: string[] } {
  const manifest = manifestPath(root, cfg);
  if (!manifest) return { criteria: [], files: [], unread: [] };
  const portal = dirname(manifest);
  const rel = (p: string): string => relative(root, p).split(sep).join('/');
  const files = [rel(manifest)];
  const unread: string[] = [];
  const doc = (readYaml(manifest) ?? {}) as Record<string, unknown>;
  for (const inc of Array.isArray(doc['include']) ? doc['include'] : []) {
    if (typeof inc === 'string') files.push(...glob(root, rel(join(portal, inc))));
    else if (inc && typeof (inc as Record<string, unknown>)['package'] === 'string') {
      const pkg = (inc as Record<string, string>)['package']!;
      const dir = join(portal, pkg);
      if (/^[a-z]+:/.test(pkg) || !existsSync(dir)) unread.push(pkg);
      else files.push(...glob(root, `${rel(dir)}/**/*.yaml`));
    }
  }
  const criteria = files.flatMap((f) => {
    const d = readYaml(join(root, f)) as Record<string, unknown> | undefined;
    return toCriteria(d?.['rubrics'], f);
  });
  return { criteria, files, unread };
}

/** A YAML file worth trying as a clause: the six fields at the top level. */
function looksLikeClause(text: string): boolean {
  return ['id', 'must', 'evidence', 'require'].every((f) => new RegExp(`^${f}:`, 'm').test(text));
}

/** Follows each seikika guide (.guide.yaml) to its clause, and notes the guide's trial. */
function guides(root: string, candidates: Set<string>, trial: Map<string, Trial>): void {
  for (const g of [...candidates].filter((f) => f.endsWith('.guide.yaml'))) {
    const d = readYaml(join(root, g)) as Record<string, unknown> | undefined;
    const clause = d?.['clause'];
    if (typeof clause !== 'string') continue;
    const path = clause.replace(/^\.\//, '');
    candidates.add(path);
    const t = d?.['trial'];
    if (t === 'gate' || t === 'report' || t === 'review') trial.set(path, t);
  }
}

/** Every clause the project keeps: in the portal's folder, in standards/, beside guides, and in the configured globs. */
export function readStandards(root: string, cfg: SeikikaConfig = {}): Standards {
  const portal = readPortal(root, cfg);
  const portalDir = portal.files[0] ? dirname(portal.files[0]) : undefined;
  const trial = new Map<string, Trial>();
  // A portal at the root would mean walking the whole repository, so only its own files are read.
  const candidates = new Set<string>([
    ...portal.files,
    ...(portalDir !== undefined && portalDir !== '.' ? glob(root, `${portalDir}/**/*.yaml`) : []),
    ...glob(root, '.seikika/**/*.yaml'),
    ...glob(root, 'standards/**/*.yaml'),
    ...(cfg.clauses ?? []).flatMap((g) => glob(root, g)),
  ]);
  guides(root, candidates, trial);
  const clauses: FoundClause[] = [];
  const invalid: Standards['invalid'] = [];
  for (const path of [...candidates].sort()) {
    const abs = join(root, path);
    if (path.endsWith('.guide.yaml') || path.endsWith('.contract.yaml') || !existsSync(abs)) continue;
    const bytes = readFileSync(abs);
    if (!looksLikeClause(bytes.toString('utf8'))) continue;
    try {
      clauses.push({ clause: parseClause(bytes), path, trial: trial.get(path) ?? 'gate' });
    } catch (e) {
      if (e instanceof InvalidClause) invalid.push({ path, why: e.message });
      else throw e;
    }
  }
  return { clauses, invalid, criteria: portal.criteria, unread: portal.unread };
}

function hits(t: string | undefined): number {
  return t === undefined ? 0 : (t.replace(/[-_]/g, ' ').match(TESTING) ?? []).length;
}

/** How much a standard is about tests: words in the obligation count double, a testing name adds 2. 0 when the obligation itself never mentions tests. */
export function testingWeight(main: string, rest: (string | undefined)[], names: string[]): number {
  const m = hits(main);
  if (m === 0) return 0;
  return m * 2 + rest.reduce((n, t) => n + hits(t), 0) + (names.some((x) => TESTING_NAME.test(x)) ? 2 : 0);
}

function top<T>(items: T[], weight: (t: T) => number, n: number): { shown: T[]; more: T[] } {
  const ranked = items.map((t) => ({ t, w: weight(t) })).filter((x) => x.w > 0).sort((a, b) => b.w - a.w);
  return { shown: ranked.slice(0, n).map((x) => x.t), more: ranked.slice(n).map((x) => x.t) };
}

/** The testing standards for the agent's brief, or '' when the project has none. */
export function renderSeikika(s: Standards): string {
  const ours = s.clauses.filter((c) => c.clause.evidence === EVIDENCE);
  const other = top(
    s.clauses.filter((c) => c.clause.evidence !== EVIDENCE),
    (c) => testingWeight(c.clause.must, [c.clause.why], [c.path, c.clause.evidence]),
    BRIEF_CLAUSES,
  );
  const criteria = top(s.criteria, (c) => testingWeight(c.question, [c.guidance], [c.rubric, c.name]), BRIEF_CRITERIA);
  if (ours.length + other.shown.length + criteria.shown.length === 0) return '';
  const out = ["## The project's own standards (seikika)", '', 'The project keeps these standards in seikika. Follow them in the tests you write.'];
  for (const c of ours) {
    const req = Object.entries(c.clause.require).map(([k, t]) => `${k} ${testText(t)}`).join(', ');
    const tag = c.trial === 'gate' ? 'enforced: Catchwright checks it on its own result, and the run fails if it fails' : 'reported, not enforced';
    out.push('', `### ${c.path} (${tag})`, c.clause.must, `Why: ${c.clause.why}`, `Measured as: ${req}`);
  }
  for (const c of other.shown) out.push('', `### ${c.path} (expected; the project measures it, not Catchwright)`, c.clause.must, `Why: ${c.clause.why}`);
  for (const c of criteria.shown) {
    const ex = [c.examples.find((e) => e.verdict === 'pass'), c.examples.find((e) => e.verdict === 'fail')]
      .filter((e) => e !== undefined)
      .map((e) => `  - ${e.verdict === 'pass' ? 'Good' : 'Bad'}: ${e.case}${e.reason ? ` (${e.reason})` : ''}`);
    out.push('', `### ${c.rubric} / ${c.name} (a reviewer's question)`, c.question, ...(c.guidance ? [`Guidance: ${c.guidance}`] : []), ...ex);
  }
  const more = [...other.more.map((c) => c.path), ...criteria.more.map((c) => `${c.path} (${c.rubric} / ${c.name})`)];
  if (more.length > 0) out.push('', `${more.length} more of the project's standards mention tests; read them if they bear on this change: ${[...new Set(more)].join(', ')}.`);
  return out.join('\n');
}

function tally(runs: MutationRun[]): { caught: number; missed: number; errors: number; unsteady: number } {
  const t = { caught: 0, missed: 0, errors: 0, unsteady: 0 };
  for (const m of runs.flatMap((r) => r.mutants)) {
    if (isCaught(m)) t.caught++;
    else if (isMissed(m)) t.missed++;
    else if (m.status === 'error') t.errors++;
    else t.unsteady++;
  }
  return t;
}

/**
 * Catchwright's facts under EVIDENCE, over every language in the change. caught, missed, errors,
 * unsteady and mutants count the planted bugs (undone changes included) against the tests in the
 * tree when the command finished; caught_percent is left out when no planted bug was scored.
 * With a verdict, the existing tests' counts and the agent's files are added.
 */
export function factsFor(final: MutationRun[], verdict?: Verdict): Facts {
  const now = tally(final);
  const mutants = now.caught + now.missed;
  const facts: Facts = {
    caught: BigInt(now.caught),
    missed: BigInt(now.missed),
    errors: BigInt(now.errors),
    unsteady: BigInt(now.unsteady),
    mutants: BigInt(mutants),
  };
  if (mutants > 0) facts['caught_percent'] = BigInt(Math.floor((now.caught * 100) / mutants));
  if (verdict) {
    const before = tally(verdict.langs.map((l) => l.before));
    facts['caught_before'] = BigInt(before.caught);
    facts['missed_before'] = BigInt(before.missed);
    facts['newly_caught'] = BigInt(verdict.langs.reduce((n, l) => n + l.newlyCaught.length, 0));
    facts['lost'] = BigInt(verdict.langs.reduce((n, l) => n + l.lost.length, 0));
    facts['kept_files'] = BigInt(verdict.kept.length);
    facts['dropped_files'] = BigInt(verdict.dropped.length);
    facts['reverted_files'] = BigInt(verdict.reverted.length);
    facts['suspected_bugs'] = BigInt(verdict.notes.suspectedBugs.filter((b) => b.check?.status === 'fails').length);
  }
  return facts;
}

/** JSON-safe facts: the counts fit a double. */
export function plainFacts(f: Facts): Record<string, number | boolean> {
  return Object.fromEntries(Object.entries(f).map(([k, v]) => [k, typeof v === 'bigint' ? Number(v) : v]));
}

/** Decides each clause written against Catchwright's facts. Measured is false when nothing was scored. */
export function checkStandards(s: Standards, facts: Facts, measured = true): StandardsResult {
  const plain = plainFacts(facts);
  const clauses = s.clauses
    .filter((c) => c.clause.evidence === EVIDENCE)
    .map((c) => ({
      id: c.clause.id,
      path: c.path,
      trial: c.trial,
      decision: decide(c.clause, measured ? facts : undefined),
      must: c.clause.must,
      fix: c.clause.fix,
      require: Object.entries(c.clause.require).map(([fact, t]) => ({ fact, test: testText(t), ...(measured && fact in plain ? { got: plain[fact] } : {}) })),
    }));
  return { evidence: EVIDENCE, facts: plain, clauses, invalid: s.invalid };
}

/** True when a clause at trial gate failed: the command then exits 3. */
export function gateFailed(r: StandardsResult | undefined): boolean {
  return (r?.clauses ?? []).some((c) => c.trial === 'gate' && c.decision === 'fail');
}

/** The report section: each clause on Catchwright's facts with its decision, and files that broke the format. */
export function standardsLines(r: StandardsResult | undefined): string[] {
  if (!r || (r.clauses.length === 0 && r.invalid.length === 0)) return [];
  const out = ['', '### Your standards', ''];
  const word = { pass: 'Pass', fail: 'Fail', unknown: 'Unknown' } as const;
  for (const c of r.clauses) {
    const got = c.require.map((q) => `${q.fact} ${q.got ?? 'not measured'} (needs ${q.test})`).join(', ');
    out.push(`- **${word[c.decision]}**${c.trial === 'gate' ? '' : ` (${c.trial}, doesn't fail the run)`}: ${c.must} \`${c.path}\`: ${got}.${c.decision === 'fail' ? ` ${c.fix}` : ''}`);
  }
  for (const i of r.invalid) out.push(`- Not read: \`${i.path}\` isn't a valid clause (${i.why}).`);
  return out;
}
