import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addUsage, agentCommand, agentError, agentUsage, kickoff, runAgent } from '../src/agents.js';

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

test("usage comes from Claude Code's JSON result, and adds up across rounds", () => {
  const out = 'progress\n{"type":"result","total_cost_usd":0.42,"num_turns":12,"usage":{"input_tokens":1200,"output_tokens":3400,"cache_read_input_tokens":50000,"cache_creation_input_tokens":8000}}\n';
  const u = agentUsage('claude', out);
  assert.deepEqual(u, { costUsd: 0.42, inputTokens: 1200, outputTokens: 3400, cacheTokens: 58000, turns: 12 });
  assert.equal(agentUsage('copilot', out), undefined, 'only Claude Code prints usage Catchwright reads');
  assert.equal(agentUsage('claude', 'no json here'), undefined);
  assert.equal(agentUsage('claude', '{not json'), undefined);
  assert.equal(agentUsage('claude', '{"type":"result"}'), undefined, 'nothing to report');
  assert.deepEqual(addUsage(u, { costUsd: 0.08, turns: 3 }), { costUsd: 0.5, turns: 15 }, 'a figure missing on one side is left out of the total');
  assert.deepEqual(addUsage(undefined, u), u);
  assert.deepEqual(addUsage(u, undefined), u);
});

test('a failed agent run is summed up in one line: the error, else the last line', () => {
  const r = (code: number, stdout: string, stderr = '', timedOut = false) => ({ code, stdout, stderr, timedOut, ms: 1 });
  assert.equal(agentError(r(0, 'fine')), undefined);
  assert.equal(agentError(r(1, '', '\nError: Authentication failed (Request ID: 1)\n\nYour token may be invalid.\n')), 'Error: Authentication failed (Request ID: 1)');
  assert.equal(agentError(r(2, 'one\ntwo\n')), 'two');
  assert.equal(agentError(r(1, '', '', true)), 'it timed out');
  assert.equal(agentError(r(1, '')), undefined);
  assert.equal(agentError(r(1, `error ${'x'.repeat(300)}`))?.length, 200);
});
