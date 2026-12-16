// Step two: don't trust the agent, check it. Undo anything it changed, keep
// only new test files, then keep only the tests that are stable, leave the
// suite green and catch mutants the existing tests missed.
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { ADAPTERS } from './adapters/index.js';
import { exec, tailLines } from './exec.js';
import { compare, isTracked, removeFiles, restoreTracked, snapshot } from './git.js';
import { contextFor, mutateChange, suiteCommand, type Plan } from './plan.js';
import { lost, newlyCaught, score, scoreText } from './score.js';
import type { Adapter, Equivalent, ExecResult, MutationRun } from './types.js';

export type DropReason = 'not-a-test' | 'flaky' | 'fails' | 'breaks-suite' | 'catches-nothing' | 'redundant';

export interface Dropped {
  file: string;
  reason: DropReason;
  detail?: string;
}

export interface LangResult {
  lang: Plan['langs'][number]['lang'];
  before: MutationRun;
  after: MutationRun;
  newlyCaught: string[];
  lost: string[];
}

export interface SuspectedBug {
  file: string;
  line?: number;
  why: string;
}

export type { Equivalent } from './types.js';

export interface Verdict {
  kept: string[];
  dropped: Dropped[];
  /** Existing files the agent changed or deleted, put back. */
  reverted: string[];
  langs: LangResult[];
  /** What the agent wrote in its notes. Claims, not checked facts. */
  notes: { criteria: string[]; suspectedBugs: SuspectedBug[]; equivalent: Equivalent[]; text?: string };
  ms: number;
}

export interface VerifyOptions {
  outDir: string;
  prune: boolean;
  log: (msg: string) => void;
  adapters?: readonly Adapter[];
}

/** Files under .catchwright/ belong to the tool (plans, notes, reports), never to the agent's output. */
export function isOwnFile(path: string): boolean {
  return path === '.catchwright' || path.startsWith('.catchwright/');
}

function inPlan(plan: Plan, opts: VerifyOptions): Adapter[] {
  const langs = new Set(plan.langs.map((l) => l.lang));
  return (opts.adapters ?? ADAPTERS).filter((a) => langs.has(a.lang));
}

function adapterFor(plan: Plan, opts: VerifyOptions, lang: string): Adapter | undefined {
  return inPlan(plan, opts).find((a) => a.lang === lang);
}

/** The adapter whose test-file rules accept this file, preferring the one that owns its extension. */
function ownerOf(plan: Plan, opts: VerifyOptions, file: string): Adapter | undefined {
  const active = inPlan(plan, opts);
  return active.find((a) => a.owns(file) && a.isTestFile(file)) ?? active.find((a) => a.isTestFile(file));
}

/** Reverts edits to existing files and removes new files that aren't tests. Returns the candidate test files. */
export async function sortOut(plan: Plan, opts: VerifyOptions): Promise<{ candidates: string[]; reverted: string[]; dropped: Dropped[] }> {
  const changes = compare(new Map(plan.snapshot), await snapshot(plan.root));
  const touched = changes.touched.filter((f) => !isOwnFile(f));
  const tracked: string[] = [];
  for (const f of touched) if (await isTracked(plan.root, f)) tracked.push(f);
  if (tracked.length > 0) opts.log(`reverting ${tracked.length} existing file(s) the agent changed`);
  await restoreTracked(plan.root, tracked);
  const untrackedTouched = touched.filter((f) => !tracked.includes(f));
  for (const f of untrackedTouched) opts.log(`warning: ${f} was there before and changed; it's untracked, so it can't be restored`);
  const candidates: string[] = [];
  const dropped: Dropped[] = [];
  for (const f of changes.added.filter((p) => !isOwnFile(p))) {
    if (ownerOf(plan, opts, f)) candidates.push(f);
    else dropped.push({ file: f, reason: 'not-a-test' });
  }
  stash(plan.root, opts.outDir, 'dropped', dropped.map((d) => d.file));
  removeFiles(plan.root, dropped.map((d) => d.file));
  return { candidates, reverted: touched, dropped };
}

/** Copies files into the run directory, so dropped and kept tests can be read afterwards. */
function stash(root: string, outDir: string, kind: 'kept' | 'dropped', files: string[]): void {
  for (const f of files) {
    const to = join(outDir, kind, f);
    mkdirSync(dirname(to), { recursive: true });
    if (existsSync(join(root, f))) copyFileSync(join(root, f), to);
  }
}

function drop(plan: Plan, opts: VerifyOptions, files: string[], reason: DropReason, out: Dropped[], detail?: string): void {
  stash(plan.root, opts.outDir, 'dropped', files);
  removeFiles(plan.root, files);
  for (const file of files) out.push({ file, reason, ...(detail ? { detail } : {}) });
}

/** Each file runs `plan.runs` times; one failure drops it. */
/**
 * Why a test file failed: the lines that name it (a compiler or lint error is often far
 * above the end of a build log), then the end of the output.
 */
export function failureDetail(r: ExecResult, file: string): string {
  const name = basename(file).replace(/\.[^.]+$/, '');
  const named = `${r.stdout}\n${r.stderr}`
    .split('\n')
    .filter((l) => name.length > 0 && l.includes(name))
    .slice(0, 5);
  const tail = tailLines(r, 15);
  return named.length > 0 ? `${named.join('\n')}\n...\n${tail}` : tail;
}

/** A run the build tool refused says nothing about the test, so the file stays and verify stops. */
export function commandRefused(lang: string, file: string, argv: string[], error: string): string {
  return [
    `the test command for ${file} was refused before any test ran, so the tests can't be judged:`,
    `  ${error}`,
    `  command: ${argv.join(' ')}`,
    `The file was left in place. Set languages.${lang}.test in .catchwright.json if the command needs changing, then run verify again.`,
  ].join('\n');
}

async function flakeRuns(plan: Plan, opts: VerifyOptions, files: string[], dropped: Dropped[]): Promise<string[]> {
  const kept: string[] = [];
  for (const file of files) {
    const adapter = ownerOf(plan, opts, file);
    if (!adapter) continue;
    const cmd = adapter.testCommand(contextFor({ ...plan, log: opts.log }, adapter.lang), [file]);
    let failedAt = 0;
    let tail = '';
    for (let i = 1; i <= plan.runs && failedAt === 0; i++) {
      const r = await exec(cmd);
      if (r.code !== 0 || r.timedOut) {
        const refused = adapter.commandError?.(r);
        if (refused) throw new Error(commandRefused(adapter.lang, file, cmd.argv, refused));
        failedAt = i;
        tail = failureDetail(r, file);
      }
    }
    if (failedAt === 0) kept.push(file);
    else drop(plan, opts, [file], failedAt === 1 ? 'fails' : 'flaky', dropped, failedAt === 1 ? tail : `failed on run ${failedAt} of ${plan.runs}`);
    opts.log(`${file}: ${failedAt === 0 ? `passed ${plan.runs} of ${plan.runs} runs` : `failed on run ${failedAt}`}`);
  }
  return kept;
}

/** The full suite of every language in the change must still pass. */
async function suitePasses(plan: Plan, opts: VerifyOptions): Promise<string | undefined> {
  for (const l of plan.langs) {
    const adapter = adapterFor(plan, opts, l.lang);
    if (!adapter) continue;
    const r = await exec(suiteCommand(adapter, contextFor({ ...plan, log: opts.log }, l.lang)));
    if (r.code !== 0 || r.timedOut) return `${l.lang}: ${tailLines(r, 15)}`;
    opts.log(`${l.lang}: the full suite passes with the new tests (${r.ms} ms)`);
  }
  return undefined;
}

async function mutateAll(plan: Plan, opts: VerifyOptions): Promise<Map<string, MutationRun>> {
  const runs = new Map<string, MutationRun>();
  for (const l of plan.langs) {
    const adapter = adapterFor(plan, opts, l.lang);
    if (!adapter) continue;
    const run = await mutateChange(adapter, contextFor({ ...plan, log: opts.log }, l.lang), l, plan.undoLimit);
    const sc = score(run.mutants);
    opts.log(`${l.lang}: ${adapter.mutationTool}: the tests now catch ${scoreText(sc)} (${run.ms} ms)`);
    runs.set(l.lang, run);
  }
  return runs;
}

function caughtIds(plan: Plan, runs: Map<string, MutationRun>): Set<string> {
  const ids = new Set<string>();
  for (const l of plan.langs) {
    const after = runs.get(l.lang);
    if (after) for (const id of newlyCaught(l.before, after)) ids.add(`${l.lang}:${id}`);
  }
  return ids;
}

/** Leave-one-out: a file whose removal loses no newly caught mutant adds nothing the others don't. */
async function prune(plan: Plan, opts: VerifyOptions, files: string[], full: Set<string>, dropped: Dropped[]): Promise<string[]> {
  let kept = [...files];
  for (const file of files) {
    if (kept.length < 2) break;
    const aside = join(opts.outDir, 'aside');
    mkdirSync(dirname(join(aside, file)), { recursive: true });
    renameSync(join(plan.root, file), join(aside, file));
    const without = caughtIds(plan, await mutateAll(plan, opts));
    const needed = [...full].some((id) => !without.has(id));
    renameSync(join(aside, file), join(plan.root, file));
    if (!needed) {
      drop(plan, opts, [file], 'redundant', dropped, 'the other kept files catch every mutant it catches');
      kept = kept.filter((f) => f !== file);
    }
    opts.log(`${file}: ${needed ? 'needed' : 'redundant'}`);
  }
  return kept;
}

function records(v: unknown): Array<Record<string, unknown>> {
  return Array.isArray(v) ? v.map((b) => (b ?? {}) as Record<string, unknown>) : [];
}

export function readNotes(path: string): Verdict['notes'] {
  try {
    const o = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    const criteria = Array.isArray(o['criteria']) ? o['criteria'].filter((c): c is string => typeof c === 'string') : [];
    const equivalent = records(o['equivalent_mutants'])
      .filter((e) => typeof e['mutant'] === 'string' && typeof e['why'] === 'string')
      .map((e) => ({ mutant: e['mutant'] as string, why: e['why'] as string }));
    const suspectedBugs = records(o['suspected_bugs'])
      .filter((b) => typeof b['file'] === 'string' && typeof b['why'] === 'string')
      .map((b) => ({ file: b['file'] as string, why: b['why'] as string, ...(typeof b['line'] === 'number' ? { line: b['line'] } : {}) }));
    return { criteria, suspectedBugs, equivalent, ...(typeof o['notes'] === 'string' ? { text: o['notes'] } : {}) };
  } catch {
    return { criteria: [], suspectedBugs: [], equivalent: [] };
  }
}

function results(plan: Plan, runs: Map<string, MutationRun>): LangResult[] {
  return plan.langs.map((l) => {
    const after = runs.get(l.lang) ?? l.before;
    return { lang: l.lang, before: l.before, after, newlyCaught: newlyCaught(l.before, after), lost: lost(l.before, after) };
  });
}

export async function verify(plan: Plan, opts: VerifyOptions): Promise<Verdict> {
  const started = Date.now();
  const { candidates, reverted, dropped } = await sortOut(plan, opts);
  opts.log(`${candidates.length} new test file(s) to check`);
  let kept = await flakeRuns(plan, opts, candidates, dropped);
  const broken = kept.length > 0 ? await suitePasses(plan, opts) : undefined;
  if (broken) {
    drop(plan, opts, kept, 'breaks-suite', dropped, broken);
    kept = [];
  }
  let runs = new Map(plan.langs.map((l) => [l.lang as string, l.before]));
  if (kept.length > 0) {
    runs = await mutateAll(plan, opts);
    const full = caughtIds(plan, runs);
    if (full.size === 0) {
      drop(plan, opts, kept, 'catches-nothing', dropped);
      kept = [];
      runs = new Map(plan.langs.map((l) => [l.lang as string, l.before]));
    } else if (opts.prune) kept = await prune(plan, opts, kept, full, dropped);
  }
  stash(plan.root, opts.outDir, 'kept', kept);
  return { kept, dropped, reverted, langs: results(plan, runs), notes: readNotes(plan.notesPath), ms: Date.now() - started };
}
