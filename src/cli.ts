// Command-line entry: catchwright run | prepare | verify | challenge | score | doctor | restore.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { ADAPTERS, route } from './adapters/index.js';
import type { AgentKind } from './agents.js';
import { judge, worthChallenging } from './challenge.js';
import type { Kind, MutationRun } from './types.js';
import { loadConfig, type Config } from './config.js';
import { changedHunks, changedLines, requireTopLevel } from './git.js';
import { refuseIfStranded, restoreStranded } from './guard.js';
import { contextFor, mutateSteady, nothingToDo, prepare, readPlan, tidy, type Plan, type Settings } from './plan.js';
import type { Report } from './report.js';
import { agentFailed, archiveRound, nextRound, run, withStandards, writeReport } from './run.js';
import { checkStandards, EVIDENCE, factsFor, gateFailed, readStandards, renderSeikika, standardsLines, type SeikikaConfig } from './seikika.js';
import { percent, score } from './score.js';
import { verify } from './verify.js';
import { undoable } from './undo.js';

export const USAGE = `catchwright: an agent writes tests for your change; mutation testing decides which ones to keep.

Usage:
  catchwright run      [options]   prepare, run the agent, verify, report
  catchwright prepare  [options]   write the agent's brief and stop (run any agent yourself)
  catchwright verify   --out DIR   check what an agent wrote after prepare
  catchwright challenge --out DIR  after verify: brief a fresh agent to catch what the
                                   last one said can't be caught, then verify again
  catchwright score    [options]   mutation score of the existing tests on the changed lines
  catchwright doctor   [options]   which languages and tools are ready here
  catchwright restore  [--root DIR] put back files a run that was killed outright
                                   left changed (planted bugs, moved test files)

Options:
  --base REF        compare against this commit (default from .catchwright.json, else origin/main)
  --head REF        the change's head (default: the working tree)
  --issue FILE      the issue or PR text the change is for
  --agent NAME      claude | copilot | command (default claude)
  --model NAME      model for the agent CLI
  --runs N          repeated runs per kept test file (default 10)
  --kind KIND       unit | integration: the kind of test to write (default unit)
  --rounds N        agent rounds, each aimed at what still survives (default 1)
  --prune           drop kept files that add nothing the others don't catch
  --no-challenge    run: skip the challenge round on "can't be caught" claims
  --no-undo         skip undoing each changed region as a planted bug
  --calls           also plant bugs at calls into other code on the changed
                    lines (a call left out, two arguments swapped, an await
                    dropped)
  --no-hunt         when the existing tests already catch every mutant, stop
                    there instead of briefing the agent to look for real bugs
  --rechecks N      rerun the mutants the new tests are credited with N more
                    times and leave out any that change (default 1; 0 turns it off)
  --json            score: print the result as JSON, one entry per language
  --out DIR         run directory (default .catchwright/runs/<time>)
  --root DIR        project root (default: current directory)
  -h, --help        this text
  --version         print the version

Exit codes: 0 done, 1 error (doctor: a tool is missing; run: the agent failed and wrote nothing), 2 bad usage,
            3 a seikika clause at trial gate failed on this result (run, verify, score).`;

const OPTIONS = {
  base: { type: 'string' },
  head: { type: 'string' },
  issue: { type: 'string' },
  agent: { type: 'string' },
  model: { type: 'string' },
  runs: { type: 'string' },
  kind: { type: 'string' },
  rounds: { type: 'string' },
  prune: { type: 'boolean' },
  'no-challenge': { type: 'boolean' },
  'no-undo': { type: 'boolean' },
  calls: { type: 'boolean' },
  json: { type: 'boolean' },
  rechecks: { type: 'string' },
  'no-hunt': { type: 'boolean' },
  out: { type: 'string' },
  root: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean' },
} as const;

/** The version in package.json, two levels up from both src/ and dist/src/. */
export function version(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const p of [join(here, '..', 'package.json'), join(here, '..', '..', 'package.json')]) {
    if (!existsSync(p)) continue;
    const pkg = JSON.parse(readFileSync(p, 'utf8')) as { name?: string; version?: string };
    if (pkg.name === 'catchwright' && pkg.version) return pkg.version;
  }
  return 'unknown';
}

export class UsageError extends Error {}

type Values = ReturnType<typeof parse>['values'];

function parse(args: string[]): { values: { [K in keyof typeof OPTIONS]?: (typeof OPTIONS)[K]['type'] extends 'boolean' ? boolean : string }; positionals: string[] } {
  try {
    return parseArgs({ args, options: OPTIONS, allowPositionals: true });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
}

function rechecks(v: string | undefined, fallback: number): number {
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new UsageError('--rechecks must be a whole number of at least 0');
  return n;
}

function count(v: string | undefined, fallback: number, name: string): number {
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new UsageError(`--${name} must be a whole number of at least 1`);
  return n;
}

export function stamp(d = new Date()): string {
  return d.toISOString().replace(/[:.]/g, '-');
}

export function settings(v: Values, cfg: Config, root: string, log: (m: string) => void): Settings {
  return {
    root,
    base: v.base ?? cfg.base,
    ...(v.head ? { head: v.head } : {}),
    ...(v.issue ? { issue: readFileSync(resolve(v.issue), 'utf8') } : {}),
    runs: count(v.runs, cfg.runs, 'runs'),
    kind: kindOf(v.kind, cfg.kind),
    timeoutMs: cfg.timeoutMinutes * 60_000,
    overrides: cfg.languages,
    undo: v['no-undo'] ? false : cfg.undo,
    undoLimit: cfg.undoLimit,
    calls: v['calls'] === true || cfg.calls,
    callLimit: cfg.callLimit,
    hunt: v['no-hunt'] ? false : cfg.hunt,
    rechecks: rechecks(v.rechecks, cfg.rechecks),
    seikika: cfg.seikika,
    outDir: resolve(v.out ?? join(root, '.catchwright', 'runs', stamp())),
    log,
  };
}

function kindOf(v: string | undefined, fallback: Kind): Kind {
  const k = v ?? fallback;
  if (k !== 'unit' && k !== 'integration') throw new UsageError('--kind must be unit or integration');
  return k;
}

function agentKind(v: string | undefined, cfg: Config): AgentKind {
  const k = v ?? cfg.agent;
  if (k !== 'claude' && k !== 'copilot' && k !== 'command') throw new UsageError('--agent must be claude, copilot or command');
  return k;
}

/** 1 when a language found here is missing a tool, so a CI step can stop on it. */
async function doctor(s: Settings, print: (t: string) => void): Promise<number> {
  // A folder below the top level is refused as for every command; a folder outside git is fine here.
  try {
    await requireTopLevel(s.root);
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('--root must be')) throw e;
  }
  let code = 0;
  for (const a of ADAPTERS) {
    if (!a.detect(s.root)) {
      const hint = a.notDetected?.(s.root);
      print(`${a.lang}: ${hint ?? 'no project found'}`);
      continue;
    }
    const tools = await a.tools(contextFor(s, a.lang));
    const missing = tools.filter((t) => !t.present);
    print(`${a.lang}: ${missing.length === 0 ? `ready (${a.mutationTool})` : 'missing tools'}`);
    for (const t of missing) print(`  - ${t.name}: ${t.install}`);
    if (missing.length > 0) code = 1;
  }
  const std = readStandards(s.root, s.seikika);
  const ours = std.clauses.filter((c) => c.clause.evidence === EVIDENCE).length;
  if (std.clauses.length + std.criteria.length + std.invalid.length > 0) {
    const brief = renderSeikika(std) === '' ? 'none about testing for the brief' : 'testing ones go into the brief';
    print(`seikika: ${std.clauses.length} clause(s), ${ours} on Catchwright's results; ${std.criteria.length} rubric question(s); ${brief}`);
    for (const i of std.invalid) print(`  - not a valid clause: ${i.path} (${i.why})`);
    for (const u of std.unread) print(`  - included package not read (only local folders are): ${u}`);
  }
  return code;
}

/** One language's result from `score --json`: the counts, and each mutant's id and status. */
export interface ScoreEntry {
  lang: string;
  tool: string;
  caught: number;
  missed: number;
  errors: number;
  unsteady: number;
  mutants: { id: string; status: string }[];
}

/** Prints the existing tests' score on the change; true when a seikika clause at trial gate failed on it. */
async function scoreOnly(s: Settings, print: (t: string) => void, json = false, rechecks = false): Promise<boolean> {
  if (rechecks) throw new UsageError('score has no baseline to recheck against; --rechecks applies to run, prepare and verify');
  await requireTopLevel(s.root);
  const { byAdapter } = route(s.root, await changedLines(s.root, s.base, s.head));
  const out: ScoreEntry[] = [];
  const runs: MutationRun[] = [];
  if (byAdapter.size === 0 && !json) print('No changed source files in a supported language.');
  const files = [...byAdapter.values()].flatMap((c) => [...c.keys()]);
  const all = s.undo === false || files.length === 0 ? [] : await changedHunks(s.root, s.base, s.head, files);
  for (const [a, changed] of byAdapter) {
    const hunks = undoable(a, all).filter((h) => changed.has(h.file));
    tidy(a, s.root, [...changed.keys()], s.log);
    const run = await mutateSteady(a, contextFor(s, a.lang, [...changed.keys()]), { changed: [...changed], hunks, ...(s.calls ? { callLimit: s.callLimit } : {}) }, s.undoLimit, s.rechecks);
    runs.push(run);
    const sc = score(run.mutants);
    out.push({ lang: a.lang, tool: run.tool, caught: sc.caught, missed: sc.missed, errors: sc.errors, unsteady: sc.unsteady, mutants: run.mutants.map((m) => ({ id: m.id, status: m.status })) });
    if (json) continue;
    const shaky = sc.unsteady > 0 ? `; ${sc.unsteady} more gave a different result when run again and are left out` : '';
    print(`${a.lang}: the existing tests catch ${sc.caught} of ${sc.caught + sc.missed} mutants on the changed lines (${percent(sc.ratio)})${shaky}`);
  }
  const standards = checkStandards(readStandards(s.root, s.seikika), factsFor(runs), runs.length > 0);
  const shown = standards.clauses.length > 0 || standards.invalid.length > 0;
  if (json) print(JSON.stringify({ langs: out, ...(shown ? { standards } : {}) }, null, 2));
  else if (shown) print(standardsLines(standards).slice(1).join('\n'));
  return gateFailed(standards);
}

/** The whole loop with the agent from the options and config. */
async function runAll(v: Values, cfg: Config, s: Settings): Promise<{ markdown: string; failed: boolean; agentFailed: boolean }> {
  const model = v.model ?? cfg.model;
  const agent = { kind: agentKind(v.agent, cfg), ...(model ? { model } : {}), ...(cfg.command ? { command: cfg.command } : {}), timeoutMs: cfg.agentTimeoutMinutes * 60_000 };
  const { markdown, report } = await run({ ...s, agent, rounds: count(v.rounds, cfg.rounds, 'rounds'), prune: v.prune ?? cfg.prune, challenge: v['no-challenge'] ? false : cfg.challenge });
  return { markdown, failed: gateFailed(report.standards), agentFailed: agentFailed(report) };
}

/** Checks what the agent wrote; after a challenge brief, also says which claims were wrong. */
async function verifyRun(outDir: string, prune: boolean, log: (t: string) => void, seikika: SeikikaConfig): Promise<{ markdown: string; failed: boolean }> {
  const plan = readPlan(outDir);
  const verdict = await verify(plan, { outDir, prune, log });
  const challenge = plan.claims
    ? { ...judge(plan.claims, plan.langs.map((l) => l.before), verdict.langs.map((l) => l.after)), challenger: { claims: verdict.notes.equivalent.length } }
    : undefined;
  const report = withStandards({ plan, verdict, rounds: 1, ...(challenge ? { challenge } : {}), ...(plan.hunt && !plan.claims ? { hunt: true } : {}) }, plan.root, seikika);
  return { markdown: writeReport(outDir, report), failed: gateFailed(report.standards) };
}

/** What prepare tells you: where the brief is, or why no agent is needed. */
export function prepared(plan: Plan, outDir: string): string {
  const why = nothingToDo(plan);
  const next = `When the agent is done: catchwright verify --out ${outDir}`;
  if (why && plan.hunt) return `${why.charAt(0).toUpperCase()}${why.slice(1)}, so the brief asks the agent to look for real bugs instead: ${plan.promptPath}\n${next}`;
  return why ? `Nothing for an agent to do: ${why}.` : `Brief: ${plan.promptPath}\n${next}`;
}

/** Writes a challenge brief over the last verdict in the run directory, keeping the earlier round's files. */
async function challengeBrief(s: Settings, plan: Plan): Promise<string> {
  refuseIfStranded(plan.root);
  const reportPath = join(s.outDir, 'report.json');
  if (!existsSync(reportPath)) throw new UsageError('challenge needs a run directory that verify has checked (no report.json)');
  const { verdict } = JSON.parse(readFileSync(reportPath, 'utf8')) as Report;
  const claims = verdict.notes.equivalent;
  if (!worthChallenging(claims, verdict.langs.map((l) => l.after))) {
    return claims.length === 0 ? 'Nothing to challenge: the agent claimed no mutant can\'t be caught.' : 'Nothing to challenge: every mutant is caught.';
  }
  let round = 1;
  while (existsSync(join(s.outDir, `plan-${round}.json`))) round++;
  archiveRound(s.outDir, round);
  const next = await nextRound({ ...s, kind: plan.kind ?? s.kind ?? 'unit' }, plan, verdict, claims);
  writeFileSync(join(s.outDir, 'plan.json'), `${JSON.stringify(next, null, 2)}\n`);
  return `Challenge brief (${claims.length} claim(s)): ${next.promptPath}\nWhen the agent is done: catchwright verify --out ${s.outDir}`;
}

function restore(root: string, print: (t: string) => void): number {
  const { files, saved } = restoreStranded(root);
  if (files.length === 0) {
    print('Nothing to put back.');
    return 0;
  }
  print(`Put back ${files.length} file(s): ${files.join(', ')}${saved ? `\nWhat they held before is saved in ${saved}` : ''}`);
  return 0;
}

/** run: prints the report; an error when the agent failed and wrote nothing, else 3 or 0 as the standards say. */
async function runCommand(v: Values, cfg: Config, s: Settings, print: (t: string) => void): Promise<number> {
  const r = await runAll(v, cfg, s);
  print(r.markdown);
  if (r.agentFailed) throw new Error('the agent failed before it wrote any test; see the report above');
  return exitFor(r.failed);
}

/** 3 when a seikika clause at trial gate failed on the result, else 0. */
function exitFor(gateFailed: boolean): number {
  return gateFailed ? 3 : 0;
}

export async function main(args: string[], print: (t: string) => void = (t) => process.stdout.write(`${t}\n`)): Promise<number> {
  const { values: v, positionals } = parse(args);
  const command = positionals[0];
  if (v.version) {
    print(version());
    return 0;
  }
  if (v.help || !command) {
    print(USAGE);
    return command || v.help ? 0 : 2;
  }
  if (positionals.length > 1) throw new UsageError(`unexpected argument "${positionals[1]}" after ${command}`);
  const root = resolve(v.root ?? process.cwd());
  if (command === 'restore') return restore(root, print);
  if (command !== 'doctor') refuseIfStranded(root);
  const cfg = loadConfig(root);
  const log = (m: string): void => void process.stderr.write(`catchwright: ${m}\n`);
  const s = settings(v, cfg, root, log);
  switch (command) {
    case 'run': {
      return runCommand(v, cfg, s, print);
    }
    case 'prepare': {
      const plan = await prepare(s);
      print(prepared(plan, s.outDir));
      return 0;
    }
    case 'verify': {
      if (!v.out) throw new UsageError('verify needs --out, the directory prepare wrote');
      const { markdown, failed } = await verifyRun(s.outDir, v.prune ?? cfg.prune, log, cfg.seikika);
      print(markdown);
      return exitFor(failed);
    }
    case 'challenge': {
      if (!v.out) throw new UsageError('challenge needs --out, a run directory that verify has checked');
      print(await challengeBrief(s, readPlan(s.outDir)));
      return 0;
    }
    case 'score':
      return exitFor(await scoreOnly(s, print, v.json === true, v.rechecks !== undefined));
    case 'doctor':
      return doctor(s, print);
    default:
      throw new UsageError(`unknown command "${command}"`);
  }
}
