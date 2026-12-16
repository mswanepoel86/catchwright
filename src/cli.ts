// Command-line entry: catchwright run | prepare | verify | score | doctor.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { ADAPTERS, route } from './adapters/index.js';
import type { AgentKind } from './agents.js';
import type { Kind } from './types.js';
import { loadConfig, type Config } from './config.js';
import { changedLines } from './git.js';
import { contextFor, nothingToDo, prepare, readPlan, type Settings } from './plan.js';
import { run, writeReport } from './run.js';
import { percent, score } from './score.js';
import { verify } from './verify.js';

export const USAGE = `catchwright: an agent writes tests for your change; mutation testing decides which ones to keep.

Usage:
  catchwright run      [options]   prepare, run the agent, verify, report
  catchwright prepare  [options]   write the agent's brief and stop (run any agent yourself)
  catchwright verify   --out DIR   check what an agent wrote after prepare
  catchwright score    [options]   mutation score of the existing tests on the changed lines
  catchwright doctor   [options]   which languages and tools are ready here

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
  --out DIR         run directory (default .catchwright/runs/<time>)
  --root DIR        project root (default: current directory)
  -h, --help        this text

Exit codes: 0 done, 1 error, 2 bad usage.`;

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
  out: { type: 'string' },
  root: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} as const;

export class UsageError extends Error {}

type Values = ReturnType<typeof parse>['values'];

function parse(args: string[]): { values: { [K in keyof typeof OPTIONS]?: (typeof OPTIONS)[K]['type'] extends 'boolean' ? boolean : string }; positionals: string[] } {
  try {
    return parseArgs({ args, options: OPTIONS, allowPositionals: true });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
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

async function doctor(s: Settings, print: (t: string) => void): Promise<void> {
  for (const a of ADAPTERS) {
    if (!a.detect(s.root)) {
      print(`${a.lang}: no project found`);
      continue;
    }
    const tools = await a.tools(contextFor(s, a.lang));
    const missing = tools.filter((t) => !t.present);
    print(`${a.lang}: ${missing.length === 0 ? `ready (${a.mutationTool})` : 'missing tools'}`);
    for (const t of missing) print(`  - ${t.name}: ${t.install}`);
  }
}

async function scoreOnly(s: Settings, print: (t: string) => void): Promise<void> {
  const { byAdapter } = route(s.root, await changedLines(s.root, s.base, s.head));
  if (byAdapter.size === 0) {
    print('No changed source files in a supported language.');
    return;
  }
  for (const [a, changed] of byAdapter) {
    const sc = score((await a.mutate(contextFor(s, a.lang), changed)).mutants);
    print(`${a.lang}: the existing tests catch ${sc.caught} of ${sc.caught + sc.missed} mutants on the changed lines (${percent(sc.ratio)})`);
  }
}

export async function main(args: string[], print: (t: string) => void = (t) => process.stdout.write(`${t}\n`)): Promise<number> {
  const { values: v, positionals } = parse(args);
  const command = positionals[0];
  if (v.help || !command) {
    print(USAGE);
    return command || v.help ? 0 : 2;
  }
  const root = resolve(v.root ?? process.cwd());
  const cfg = loadConfig(root);
  const log = (m: string): void => void process.stderr.write(`catchwright: ${m}\n`);
  const s = settings(v, cfg, root, log);
  switch (command) {
    case 'run': {
      const agent = { kind: agentKind(v.agent, cfg), ...(v.model ?? cfg.model ? { model: v.model ?? cfg.model } : {}), ...(cfg.command ? { command: cfg.command } : {}), timeoutMs: cfg.agentTimeoutMinutes * 60_000 };
      const { markdown } = await run({ ...s, agent, rounds: count(v.rounds, cfg.rounds, 'rounds'), prune: v.prune ?? cfg.prune });
      print(markdown);
      return 0;
    }
    case 'prepare': {
      const plan = await prepare(s);
      const why = nothingToDo(plan);
      print(why ? `Nothing for an agent to do: ${why}.` : `Brief: ${plan.promptPath}\nWhen the agent is done: catchwright verify --out ${s.outDir}`);
      return 0;
    }
    case 'verify': {
      if (!v.out) throw new UsageError('verify needs --out, the directory prepare wrote');
      const plan = readPlan(s.outDir);
      const verdict = await verify(plan, { outDir: s.outDir, prune: v.prune ?? cfg.prune, log });
      print(writeReport(s.outDir, { plan, verdict, rounds: 1 }));
      return 0;
    }
    case 'score':
      await scoreOnly(s, print);
      return 0;
    case 'doctor':
      await doctor(s, print);
      return 0;
    default:
      throw new UsageError(`unknown command "${command}"`);
  }
}
