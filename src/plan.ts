// Step one: read the change, check the project's tests pass, find the mutants
// they miss, and write the agent's brief. The result is saved as a plan so that
// any agent, run by Catchwright or not, can work between prepare and verify.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ADAPTERS, route } from './adapters/index.js';
import { tailLines, exec } from './exec.js';
import { changedHunks, changedLines, diffText, headSha, requireTopLevel, snapshot } from './git.js';
import { buildPrompt } from './prompt.js';
import { score, scoreText } from './score.js';
import { RECHECKS, scope, settle, unsure } from './steady.js';
import { readStandards, renderSeikika } from './seikika.js';
import type { SeikikaConfig } from './seikika.js';
import { loadStandards, renderStandards } from './standards.js';
import type { Adapter, AdapterContext, ChangedLines, Cmd, Equivalent, Kind, Lang, Mutant, MutationRun } from './types.js';
import { callMutants } from './boundary.js';
import { undoable, undoMutants, type Hunk } from './undo.js';

export const UNDO_LIMIT = 20;
export const CALL_LIMIT = 12;

export type Overrides = Partial<Record<Lang, { test?: string[]; suite?: string[]; mutate?: string[] }>>;

export interface Settings {
  root: string;
  base: string;
  head?: string;
  issue?: string;
  /** Repeated runs per kept test file. */
  runs: number;
  /** Unit tests (the default) or integration tests through a real boundary. */
  kind?: Kind;
  /** Hard limit for one test or mutation tool run. */
  timeoutMs: number;
  overrides: Overrides;
  /** Where the plan, brief, notes and report go. */
  outDir: string;
  log: (msg: string) => void;
  /** Undo each changed region as one more planted bug (default on), at most undoLimit of them. */
  undo?: boolean;
  undoLimit?: number;
  /** Plant bugs at calls into other code on the changed lines (default off), at most callLimit of them. */
  calls?: boolean;
  callLimit?: number;
  /** When the existing tests already catch every mutant, brief the agent to hunt for real bugs (default on). */
  hunt?: boolean;
  /** Extra runs for the results that decide the outcome; a result that changes is left out (default 1, 0 turns it off). */
  rechecks?: number;
  /** The language adapters to use; all of them unless a test passes its own. */
  adapters?: readonly Adapter[];
  /** Where the project's seikika standards are, when not in the usual places. */
  seikika?: SeikikaConfig;
}

export interface LangPlan {
  lang: Lang;
  changed: Array<[string, number[]]>;
  before: MutationRun;
  /** Changed regions to undo as planted bugs; none when undo is off. */
  hunks?: Hunk[];
  /** How long the full suite took on the unchanged code. */
  suiteMs?: number;
  /** The most bugs to plant at calls into other code; none when that is off. */
  callLimit?: number;
}

/** Everything verify needs, saved as plan.json in the run directory. */
export interface Plan {
  version: 1;
  root: string;
  base: string;
  head?: string;
  sha: string;
  runs: number;
  /** The kind of test asked for; older plans have none and mean unit. */
  kind?: Kind;
  timeoutMs: number;
  overrides: Overrides;
  /** The most changed regions to undo per language. */
  undoLimit?: number;
  /** Extra runs for the results that decide the outcome; older plans have none and mean the default. */
  rechecks?: number;
  langs: LangPlan[];
  /** Changed files in a language no adapter could handle in this project. */
  skipped: string[];
  snapshot: Array<[string, string]>;
  promptPath: string;
  notesPath: string;
  createdAt: string;
  /** Set on a challenge round: the earlier agent's claims that the survivors can't be caught. */
  claims?: Equivalent[];
  /** The brief is a bug hunt: the existing tests already catch every mutant on the changed lines. */
  hunt?: boolean;
}

/** The adapter's view of a run. `changed` defaults to the plan's own changed files for the language, when the settings are a plan. */
export function contextFor(
  s: Pick<Settings, 'root' | 'timeoutMs' | 'overrides' | 'log'> & { langs?: Array<Pick<LangPlan, 'lang' | 'changed'>> },
  lang: Lang,
  changed?: string[],
): AdapterContext {
  const files = changed ?? s.langs?.find((l) => l.lang === lang)?.changed.map(([f]) => f);
  const ctx: AdapterContext = { root: s.root, timeoutMs: s.timeoutMs, overrides: s.overrides[lang] ?? {}, log: (m) => s.log(`[${lang}] ${m}`) };
  if (files) ctx.changed = files;
  return ctx;
}

async function checkTools(adapter: Adapter, ctx: AdapterContext): Promise<void> {
  const missing = (await adapter.tools(ctx)).filter((t) => !t.present);
  if (missing.length === 0) return;
  const lines = missing.map((t) => `  - ${t.name}: ${t.install}`).join('\n');
  throw new Error(`${adapter.lang}: missing tools\n${lines}`);
}

/** The project's full suite: the user's `suite` command when set, else the adapter's. */
export function suiteCommand(adapter: Adapter, ctx: AdapterContext): Cmd {
  const own = ctx.overrides.suite;
  return own && own.length > 0 ? { argv: [...own], cwd: ctx.root, timeoutMs: ctx.timeoutMs } : adapter.testCommand(ctx);
}

/** The suite must pass before anything else means something. */
async function checkSuite(adapter: Adapter, ctx: AdapterContext): Promise<void> {
  const r = await exec(suiteCommand(adapter, ctx));
  if (r.code !== 0 || r.timedOut) {
    const hint = `If part of the suite can't run here, set languages.${adapter.lang}.suite in .catchwright.json to a narrower command that passes.`;
    throw new Error(`${adapter.lang}: the test suite fails before any change (${r.timedOut ? 'timed out' : `exit ${r.code}`}):\n${tailLines(r)}\n${hint}`);
  }
}

export function planDir(root: string, outDir: string): { promptPath: string; notesPath: string } {
  return { promptPath: join(outDir, 'prompt.md'), notesPath: join(outDir, 'notes.json') };
}

/** The mutation tool's run, plus one undone-change mutant per changed region and the bugs planted at calls into other code. */
export async function mutateChange(
  adapter: Adapter,
  ctx: AdapterContext,
  l: Pick<LangPlan, 'changed' | 'hunks' | 'suiteMs' | 'callLimit'> & { before?: MutationRun },
  limit = UNDO_LIMIT,
): Promise<MutationRun> {
  // A file whose change only deletes lines has nothing for the mutation tool, but its undo still counts.
  const lines = new Map(l.changed.filter(([, ls]) => ls.length > 0));
  const run = lines.size > 0 ? await adapter.mutate(ctx, lines) : { tool: adapter.mutationTool, ms: 0, mutants: [] };
  const hunks = l.hunks ?? [];
  if (hunks.length === 0 && !l.callLimit) return run;
  const start = Date.now();
  const timing = l.suiteMs ? { suiteMs: l.suiteMs } : {};
  const undo = hunks.length > 0 ? await undoMutants(adapter, ctx, { hunks, limit, ...timing }) : [];
  const calls = l.callLimit ? await callMutants(adapter, ctx, { changed: new Map(l.changed), limit: l.callLimit, tool: run.mutants, ...timing }) : [];
  return { ...run, ms: run.ms + Date.now() - start, mutants: [...run.mutants, ...(adapter.compilesFirst ? needed(undo, l.before) : undo), ...calls] };
}

/**
 * mutateChange, then the results that decide the outcome run again `rechecks` times:
 * a mutant whose result changes is marked unsteady and left out of the score.
 */
export async function mutateSteady(
  adapter: Adapter,
  ctx: AdapterContext,
  l: Pick<LangPlan, 'changed' | 'hunks' | 'suiteMs' | 'callLimit'> & { before?: MutationRun },
  limit = UNDO_LIMIT,
  rechecks = RECHECKS,
): Promise<MutationRun> {
  const run = await mutateChange(adapter, ctx, l, limit);
  if (rechecks < 1) return run;
  const ids = unsure(l.before, run);
  const reruns: MutationRun[] = [];
  if (ids.size > 0) {
    const part = scope(run.mutants, ids, l.hunks ?? []);
    ctx.log(`running ${ids.size} result(s) that decide the score again`);
    for (let i = 0; i < rechecks; i++) reruns.push(await mutateChange(adapter, ctx, { ...l, ...part }, limit));
  }
  const steady = settle(run, reruns, ids, l.before);
  const flipped = steady.mutants.filter((m) => m.status === 'unsteady').length;
  if (flipped > 0) ctx.log(`${flipped} mutant(s) gave a different result when run again; they are left out of the score`);
  return steady;
}

/**
 * An undo that built and survived before the new tests, and no longer builds with them, is caught:
 * the new tests can't even compile without the change.
 */
export function needed(undo: Mutant[], before?: MutationRun): Mutant[] {
  if (!before) return undo;
  const survived = new Set(before.mutants.filter((m) => m.status === 'survived').map((m) => m.id));
  return undo.map((m) => (m.status === 'error' && survived.has(m.id) ? { ...m, status: 'killed', neededToBuild: true } : m));
}

/** Every changed file's lines, split by language, with the baseline mutation run for each. */
/** Runs the adapter's tidy step, saying what it removed. */
export function tidy(adapter: Adapter, root: string, files: string[], log: (m: string) => void): void {
  for (const f of adapter.tidy?.(root, files) ?? []) log(`${adapter.lang}: removed ${f}, built from a test file that is no longer there`);
}

async function baseline(s: Settings, byAdapter: Map<Adapter, ChangedLines>): Promise<LangPlan[]> {
  const langs: LangPlan[] = [];
  const files = [...byAdapter.values()].flatMap((c) => [...c.keys()]);
  const all = s.undo === false ? [] : await changedHunks(s.root, s.base, s.head, files);
  for (const [adapter, changed] of byAdapter) {
    const ctx = contextFor(s, adapter.lang, [...changed.keys()]);
    await checkTools(adapter, ctx);
    tidy(adapter, s.root, [...changed.keys()], s.log);
    s.log(`${adapter.lang}: running the existing tests`);
    const suiteStart = Date.now();
    await checkSuite(adapter, ctx);
    const suiteMs = Date.now() - suiteStart;
    s.log(`${adapter.lang}: the existing tests pass (${suiteMs} ms)`);
    s.log(`${adapter.lang}: ${adapter.mutationTool} on ${changed.size} changed file(s)`);
    const hunks = undoable(adapter, all).filter((h) => changed.has(h.file));
    const l = { changed: [...changed], hunks, suiteMs, ...(s.calls ? { callLimit: s.callLimit ?? CALL_LIMIT } : {}) };
    const before = await mutateSteady(adapter, ctx, l, s.undoLimit, s.rechecks);
    const sc = score(before.mutants);
    s.log(`${adapter.lang}: existing tests catch ${scoreText(sc)} (${before.ms} ms)`);
    langs.push({ lang: adapter.lang, ...l, before });
  }
  return langs;
}

/** A bug hunt fits when nothing survives but the existing tests do catch something: the change is measured and fully covered. */
export function huntable(langs: LangPlan[]): boolean {
  const all = langs.flatMap((l) => l.before.mutants);
  const s = score(all);
  return s.missed === 0 && s.caught > 0;
}

/** The project's own test command from .catchwright.json, which replaces the run line the adapter's guide gives. */
export function ownTestCommand(test: string[] | undefined): string {
  if (!test?.length) return '';
  return `\n\nThis project sets its own test command, which replaces the run line above. Run test files with:\n  ${test.join(' ')} <test file>...`;
}

export function briefFor(s: Settings, langs: LangPlan[], diff: string, notesPath: string, claims?: Equivalent[]): string {
  const survivors = langs.flatMap((l) => l.before.mutants.filter((m) => m.status === 'survived' || m.status === 'no_coverage'));
  const caught = langs.reduce((n, l) => n + score(l.before.mutants).caught, 0);
  const hunt = s.hunt !== false && huntable(langs);
  const unbuilt = langs.reduce((n, l) => n + score(l.before.mutants).errors, 0);
  const guides = langs.map((l) => {
    const a = (s.adapters ?? ADAPTERS).find((x) => x.lang === l.lang);
    return a ? `### ${l.lang}\n${a.testGuide(s.root, l.changed.map(([f]) => f))}${ownTestCommand(s.overrides[l.lang]?.test)}` : '';
  });
  return buildPrompt({
    issue: s.issue,
    diff,
    survivors,
    caught,
    unbuilt,
    guides,
    standards: [renderStandards(loadStandards(s.root)), renderSeikika(readStandards(s.root, s.seikika))].filter((t) => t !== '').join('\n\n'),
    notesPath,
    runs: s.runs,
    kind: s.kind ?? 'unit',
    ...(claims && claims.length > 0 ? { claims } : {}),
    ...(hunt ? { hunt } : {}),
  });
}

/** Why a changed file in a known language was left out. */
export function skipReason(root: string, file: string, adapters: readonly Adapter[] = ADAPTERS): string {
  const owner = adapters.find((a) => a.owns(file));
  return owner?.notDetected?.(root) ?? "its language's build files weren't found at the repo root";
}

/** Reads the change and writes plan.json and prompt.md into the run directory. */
export async function prepare(s: Settings): Promise<Plan> {
  const root = resolve(s.root);
  await requireTopLevel(root);
  const changed = await changedLines(root, s.base, s.head);
  const { byAdapter, skipped } = route(root, changed, s.adapters);
  for (const f of skipped) s.log(`skipped ${f}: ${skipReason(root, f, s.adapters)}`);
  if (byAdapter.size === 0) {
    const why = skipped.length > 0 ? ` (${skipped.length} skipped: ${skipReason(root, skipped[0] as string, s.adapters)})` : '';
    throw new Error(`no changed source files in a supported language (test files are not mutated)${why}`);
  }
  mkdirSync(s.outDir, { recursive: true });
  const langs = await baseline({ ...s, root }, byAdapter);
  const files = langs.flatMap((l) => l.changed.map(([f]) => f));
  const diff = await diffText(root, s.base, s.head, files);
  const { promptPath, notesPath } = planDir(root, s.outDir);
  writeFileSync(promptPath, briefFor({ ...s, root }, langs, diff, notesPath));
  const plan: Plan = {
    version: 1,
    root,
    base: s.base,
    ...(s.head ? { head: s.head } : {}),
    sha: await headSha(root),
    runs: s.runs,
    kind: s.kind ?? 'unit',
    timeoutMs: s.timeoutMs,
    overrides: s.overrides,
    undoLimit: s.undoLimit ?? UNDO_LIMIT,
    rechecks: s.rechecks ?? RECHECKS,
    langs,
    skipped,
    snapshot: [...(await snapshot(root))],
    promptPath,
    notesPath,
    createdAt: new Date().toISOString(),
    ...(s.hunt !== false && huntable(langs) ? { hunt: true } : {}),
  };
  writeFileSync(join(s.outDir, 'plan.json'), `${JSON.stringify(plan, null, 2)}\n`);
  s.log(`brief written to ${promptPath}`);
  return plan;
}

/** Why no agent is needed for this plan, or undefined when there are mutants left to catch. */
export function nothingToDo(plan: Plan): string | undefined {
  const all = plan.langs.flatMap((l) => l.before.mutants);
  const s = score(all);
  if (s.missed > 0) return undefined;
  if (s.caught === 0) {
    const broken = all.filter((m) => m.status === 'error').length;
    if (broken > 0) return `the mutation tool made ${broken} mutant(s) on the changed lines, but none of them could be built or run, so this change can't be measured this way`;
    return "the mutation tool made no mutants on the changed lines, so this change can't be measured this way";
  }
  return `the existing tests already catch all ${s.caught} mutant(s) on the changed lines`;
}

export function readPlan(outDir: string): Plan {
  const plan = JSON.parse(readFileSync(join(outDir, 'plan.json'), 'utf8')) as Plan;
  if (plan.version !== 1) throw new Error(`unsupported plan version ${String(plan.version)}`);
  return plan;
}
