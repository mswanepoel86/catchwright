// .catchwright.json: per-project settings. Everything has a default; the file is optional.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AgentKind } from './agents.js';
import type { Overrides } from './plan.js';
import type { SeikikaConfig } from './seikika.js';
import type { Kind, Lang } from './types.js';

export interface Config {
  base: string;
  agent: AgentKind;
  model?: string;
  /** For agent "command". */
  command?: string[];
  runs: number;
  /** Unit tests or integration tests through a real boundary. */
  kind: Kind;
  rounds: number;
  prune: boolean;
  /** Run a challenge round on the agent's "can't be caught" claims. */
  challenge: boolean;
  /** Undo each changed region as one more planted bug, and the most regions to undo. */
  undo: boolean;
  undoLimit: number;
  /** Plant bugs at calls into other code on the changed lines (off by default), and the most to plant. */
  calls: boolean;
  callLimit: number;
  /** When the existing tests already catch every mutant, still brief the agent to look for real bugs. */
  hunt: boolean;
  /** Extra runs for the results that decide the outcome; 0 turns them off. */
  rechecks: number;
  timeoutMinutes: number;
  agentTimeoutMinutes: number;
  languages: Overrides;
  /** Where the project's seikika standards are, when not in the usual places. */
  seikika: SeikikaConfig;
}

export const DEFAULTS: Config = {
  base: 'origin/main',
  agent: 'claude',
  runs: 10,
  kind: 'unit',
  rounds: 1,
  prune: false,
  challenge: true,
  undo: true,
  undoLimit: 20,
  calls: false,
  callLimit: 12,
  hunt: true,
  rechecks: 1,
  timeoutMinutes: 30,
  agentTimeoutMinutes: 30,
  languages: {},
  seikika: {},
};

const LANGS: Lang[] = ['typescript', 'python', 'java', 'go', 'rust'];
const AGENTS: AgentKind[] = ['claude', 'copilot', 'command'];

function argv(v: unknown, where: string): string[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length === 0 || !v.every((s) => typeof s === 'string')) {
    throw new Error(`.catchwright.json: ${where} must be a non-empty list of strings (a command, no shell)`);
  }
  return v;
}

function positive(v: unknown, where: string, fallback: number): number {
  if (v === undefined) return fallback;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new Error(`.catchwright.json: ${where} must be a whole number of at least 1`);
  return v;
}

function whole(v: unknown, where: string, fallback: number): number {
  if (v === undefined) return fallback;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new Error(`.catchwright.json: ${where} must be a whole number of at least 0`);
  return v;
}

function languages(v: unknown): Overrides {
  const out: Overrides = {};
  if (v === undefined) return out;
  if (typeof v !== 'object' || v === null) throw new Error('.catchwright.json: languages must be an object');
  for (const [lang, o] of Object.entries(v as Record<string, unknown>)) {
    if (!LANGS.includes(lang as Lang)) throw new Error(`.catchwright.json: unknown language "${lang}" (use ${LANGS.join(', ')})`);
    const e = (o ?? {}) as Record<string, unknown>;
    const test = argv(e['test'], `languages.${lang}.test`);
    const suite = argv(e['suite'], `languages.${lang}.suite`);
    const mutate = argv(e['mutate'], `languages.${lang}.mutate`);
    out[lang as Lang] = { ...(test ? { test } : {}), ...(suite ? { suite } : {}), ...(mutate ? { mutate } : {}) };
  }
  return out;
}

function flag(v: unknown, name: 'challenge' | 'undo' | 'calls' | 'hunt'): boolean {
  if (v === undefined) return DEFAULTS[name];
  if (typeof v !== 'boolean') throw new Error(`.catchwright.json: ${name} must be true or false`);
  return v;
}

function seikika(v: unknown): SeikikaConfig {
  if (v === undefined) return {};
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('.catchwright.json: seikika must be an object');
  const o = v as Record<string, unknown>;
  for (const k of Object.keys(o)) if (k !== 'clauses' && k !== 'portal') throw new Error(`.catchwright.json: unknown seikika setting "${k}" (use clauses, portal)`);
  const clauses = o['clauses'];
  if (clauses !== undefined && (!Array.isArray(clauses) || !clauses.every((g) => typeof g === 'string' && g !== ''))) {
    throw new Error('.catchwright.json: seikika.clauses must be a list of globs');
  }
  const portal = o['portal'];
  if (portal !== undefined && (typeof portal !== 'string' || portal === '')) throw new Error('.catchwright.json: seikika.portal must be a path');
  return { ...(clauses ? { clauses: clauses as string[] } : {}), ...(portal ? { portal: portal } : {}) };
}

export function parseConfig(text: string): Config {
  const o = JSON.parse(text) as Record<string, unknown>;
  const agent = o['agent'] ?? DEFAULTS.agent;
  if (!AGENTS.includes(agent as AgentKind)) throw new Error(`.catchwright.json: agent must be one of ${AGENTS.join(', ')}`);
  const command = argv(o['command'], 'command');
  const kind = o['kind'] ?? DEFAULTS.kind;
  if (kind !== 'unit' && kind !== 'integration') throw new Error('.catchwright.json: kind must be unit or integration');
  return {
    base: typeof o['base'] === 'string' ? o['base'] : DEFAULTS.base,
    agent: agent as AgentKind,
    ...(typeof o['model'] === 'string' ? { model: o['model'] } : {}),
    ...(command ? { command } : {}),
    runs: positive(o['runs'], 'runs', DEFAULTS.runs),
    kind,
    rounds: positive(o['rounds'], 'rounds', DEFAULTS.rounds),
    prune: o['prune'] === true,
    challenge: flag(o['challenge'], 'challenge'),
    undo: flag(o['undo'], 'undo'),
    hunt: flag(o['hunt'], 'hunt'),
    undoLimit: positive(o['undoLimit'], 'undoLimit', DEFAULTS.undoLimit),
    calls: flag(o['calls'], 'calls'),
    callLimit: positive(o['callLimit'], 'callLimit', DEFAULTS.callLimit),
    rechecks: whole(o['rechecks'], 'rechecks', DEFAULTS.rechecks),
    timeoutMinutes: positive(o['timeoutMinutes'], 'timeoutMinutes', DEFAULTS.timeoutMinutes),
    agentTimeoutMinutes: positive(o['agentTimeoutMinutes'], 'agentTimeoutMinutes', DEFAULTS.agentTimeoutMinutes),
    languages: languages(o['languages']),
    seikika: seikika(o['seikika']),
  };
}

export function loadConfig(root: string): Config {
  const path = join(root, '.catchwright.json');
  return existsSync(path) ? parseConfig(readFileSync(path, 'utf8')) : { ...DEFAULTS };
}
