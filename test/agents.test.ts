import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agentCommand, kickoff, runAgent } from '../src/agents.js';

const job = { root: '/repo', promptPath: '/run/prompt.md', dir: '/run' };

test('claude runs headless with edits allowed and git, network and publishing denied', () => {
  const c = agentCommand({ kind: 'claude', model: 'claude-opus-5-5', timeoutMs: 5 }, job);
  assert.equal(c.argv[0], 'claude');
  assert.equal(c.argv[2], kickoff(job));
  assert.equal(c.cwd, '/repo');
  assert.equal(c.timeoutMs, 5);
  const denied = c.argv[c.argv.indexOf('--disallowedTools') + 1] ?? '';
  for (const d of ['WebFetch', 'Bash(git:*)', 'Bash(curl:*)', 'Bash(npm publish:*)']) assert.ok(denied.includes(d), d);
  assert.deepEqual(c.argv.slice(-2), ['--model', 'claude-opus-5-5']);
  assert.ok(c.argv.includes('/run'));
});

test('copilot runs non-interactively with write and shell, minus git and network commands', () => {
  const c = agentCommand({ kind: 'copilot', model: 'gpt-x', timeoutMs: 5 }, job);
  assert.deepEqual(c.argv.slice(0, 5), ['copilot', '-p', kickoff(job), '-s', '--no-ask-user']);
  assert.ok(c.argv.includes('shell(git)'));
  assert.equal(c.argv.at(-1), '--model=gpt-x');
  assert.ok(!agentCommand({ kind: 'copilot', timeoutMs: 5 }, job).argv.some((a) => a.startsWith('--model')));
});

test('a custom command gets the brief, root and run directory filled in', async () => {
  const c = agentCommand({ kind: 'command', command: ['my-agent', '--brief={prompt}', '{root}', '{dir}'], timeoutMs: 5 }, job);
  assert.deepEqual(c.argv, ['my-agent', '--brief=/run/prompt.md', '/repo', '/run']);
  assert.throws(() => agentCommand({ kind: 'command', timeoutMs: 5 }, job), /needs a command/);
  const r = await runAgent({ kind: 'command', command: [process.execPath, '-e', 'process.stdout.write(process.argv[1])', '{prompt}'], timeoutMs: 10_000 }, { ...job, root: process.cwd() });
  assert.equal(r.stdout, '/run/prompt.md');
});
