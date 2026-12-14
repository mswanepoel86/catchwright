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

export async function runAgent(spec: AgentSpec, job: AgentJob): Promise<ExecResult> {
  return exec(agentCommand(spec, job));
}
