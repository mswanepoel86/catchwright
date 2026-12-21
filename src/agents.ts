// The agents that can write the tests. Catchwright doesn't call a model itself:
// it drives a coding agent the user already has, then checks its work.
import { exec } from './exec.js';
import type { Cmd, ExecResult } from './types.js';

export type AgentKind = 'claude' | 'copilot' | 'command';

export interface AgentSpec {
  kind: AgentKind;
  /** Model name passed to the agent CLI, when it takes one. */
  model?: string;
  /** For kind "command": argv with {prompt}, {root} and {dir} placeholders. */
  command?: string[];
  timeoutMs: number;
}

export interface AgentJob {
  root: string;
  /** File holding the full brief. */
  promptPath: string;
  /** Directory the agent may write its notes to, outside the repo's tracked files. */
  dir: string;
}

/** What the agent is told on the command line: the brief itself is in a file, which keeps argv short. */
export function kickoff(job: AgentJob): string {
  return `Read ${job.promptPath} and do exactly what it says. The project is the current directory (${job.root}).`;
}

// Shell commands an agent has no reason to run here.
const DENIED_SHELL = ['git', 'curl', 'wget', 'ssh', 'scp', 'npm publish', 'gh'];

export function claudeCommand(spec: AgentSpec, job: AgentJob): Cmd {
  const argv = [
    'claude',
    '-p',
    kickoff(job),
    '--permission-mode',
    'acceptEdits',
    '--allowedTools',
    'Read,Write,Edit,Glob,Grep,Bash',
    '--disallowedTools',
    ['WebFetch', 'WebSearch', ...DENIED_SHELL.map((c) => `Bash(${c}:*)`)].join(','),
    '--add-dir',
    job.dir,
    '--output-format',
    'json',
  ];
  if (spec.model) argv.push('--model', spec.model);
  return { argv, cwd: job.root, timeoutMs: spec.timeoutMs };
}

export function copilotCommand(spec: AgentSpec, job: AgentJob): Cmd {
  const argv = ['copilot', '-p', kickoff(job), '-s', '--no-ask-user', '--allow-tool', 'write', '--allow-tool', 'shell'];
  for (const c of DENIED_SHELL) argv.push('--deny-tool', `shell(${c})`);
  argv.push('--add-dir', job.dir);
  if (spec.model) argv.push(`--model=${spec.model}`);
  return { argv, cwd: job.root, timeoutMs: spec.timeoutMs };
}

export function customCommand(spec: AgentSpec, job: AgentJob): Cmd {
  if (!spec.command || spec.command.length === 0) throw new Error('agent "command" needs a command, e.g. ["my-agent", "{prompt}"]');
  const fill = (s: string): string =>
    s.replaceAll('{prompt}', job.promptPath).replaceAll('{root}', job.root).replaceAll('{dir}', job.dir);
  return { argv: spec.command.map(fill), cwd: job.root, timeoutMs: spec.timeoutMs };
}

export function agentCommand(spec: AgentSpec, job: AgentJob): Cmd {
  switch (spec.kind) {
    case 'claude':
      return claudeCommand(spec, job);
    case 'copilot':
      return copilotCommand(spec, job);
    case 'command':
      return customCommand(spec, job);
  }
}

/** What an agent run cost, as far as the agent's own output says. */
export interface Usage {
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
  /** Prompt tokens read from or written to the model's cache. */
  cacheTokens?: number;
  turns?: number;
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined;
}

/**
 * Usage from Claude Code's --output-format json result: its last line that is a JSON object.
 * Other agents print no usage Catchwright can read, so theirs is undefined.
 */
export function agentUsage(kind: AgentKind, stdout: string): Usage | undefined {
  if (kind !== 'claude') return undefined;
  const line = stdout.trim().split('\n').reverse().find((l) => l.trimStart().startsWith('{'));
  if (!line) return undefined;
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return undefined;
  }
  const u = (o['usage'] ?? {}) as Record<string, unknown>;
  const cache = (num(u['cache_read_input_tokens']) ?? 0) + (num(u['cache_creation_input_tokens']) ?? 0);
  const out: Usage = {
    ...(num(o['total_cost_usd']) !== undefined ? { costUsd: num(o['total_cost_usd']) } : {}),
    ...(num(u['input_tokens']) !== undefined ? { inputTokens: num(u['input_tokens']) } : {}),
    ...(num(u['output_tokens']) !== undefined ? { outputTokens: num(u['output_tokens']) } : {}),
    ...(cache > 0 ? { cacheTokens: cache } : {}),
    ...(num(o['num_turns']) !== undefined ? { turns: num(o['num_turns']) } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Two usages added up; a figure missing from either side stays missing, so a total is never short. */
export function addUsage(a: Usage | undefined, b: Usage | undefined): Usage | undefined {
  if (!a) return b;
  if (!b) return a;
  const out: Usage = {};
  for (const k of ['costUsd', 'inputTokens', 'outputTokens', 'cacheTokens', 'turns'] as const) {
    const x = a[k];
    const y = b[k];
    if (x !== undefined && y !== undefined) out[k] = x + y;
  }
  return out;
}

/**
 * Why an agent run failed, in one short line: the first line of its output that says error or
 * failed, else its last line; undefined when it succeeded. Kept short, since it goes in the report.
 */
export function agentError(r: ExecResult): string | undefined {
  if (r.code === 0 && !r.timedOut) return undefined;
  if (r.timedOut) return 'it timed out';
  const lines = `${r.stderr}\n${r.stdout}`.split('\n').map((l) => l.trim()).filter((l) => l !== '');
  const line = lines.find((l) => /\b(error|failed|denied|unauthori[sz]ed|forbidden)\b/i.test(l)) ?? lines[lines.length - 1];
  return line === undefined ? undefined : line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

export async function runAgent(spec: AgentSpec, job: AgentJob): Promise<ExecResult> {
  return exec(agentCommand(spec, job));
}
