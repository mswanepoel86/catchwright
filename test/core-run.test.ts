import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { nothingToDo, prepare, readPlan, type Settings } from '../src/plan.js';
import { combine, run } from '../src/run.js';
import { verify } from '../src/verify.js';
import { agentScript, fakeAdapter, git, quiet, repo, write } from './helpers.js';

function settings(root: string, base: string, outDir: string, extra: Partial<Settings> = {}): Settings {
  return { root, base, runs: 3, timeoutMs: 60_000, overrides: {}, outDir, log: quiet, adapters: [fakeAdapter()], undo: false, ...extra };
}

test('prepare records the baseline and writes a brief naming the surviving mutants', async () => {
  const { root, base, cleanup } = repo();
  try {
    const out = join(root, '.catchwright', 'runs', 'p');
    const plan = await prepare(settings(root, base, out, { issue: 'Uppercase every line.' }));
    assert.deepEqual(plan.langs.map((l) => l.lang), ['typescript']);
    assert.deepEqual(plan.langs[0]?.before.mutants.map((m) => `${m.id}=${m.status}`), [
      'src/a.js:1=killed',
      'src/a.js:2=survived',
      'src/a.js:3=survived',
    ]);
    const brief = readFileSync(plan.promptPath, 'utf8');
    assert.match(brief, /existing tests catch 1 of them/);
    assert.match(brief, /- src\/a\.js:2 Flip: not src\/a\.js:2/);
    assert.match(brief, /Uppercase every line\./);
    assert.match(brief, /Put tests in test\/<name>\.test\.js\./);
    assert.match(brief, /CW-ADD-ONLY/);
    assert.deepEqual(readPlan(out).sha, plan.sha);
  } finally {
    cleanup();
  }
});

test('prepare refuses when nothing in a supported language changed, or the suite is already red', async () => {
  const { root, base, cleanup } = repo();
  try {
    const out = join(root, '.catchwright', 'runs', 'q');
    const none = fakeAdapter({ owns: (f) => f.endsWith('.py') });
    await assert.rejects(prepare(settings(root, base, out, { adapters: [none] })), /no changed source files/);
    write(root, 'test/b.test.js', 'FAIL\n');
    await assert.rejects(prepare(settings(root, base, out)), /suite fails before any change/);
    const missing = fakeAdapter({ tools: () => Promise.resolve([{ name: 'stryker', present: false, install: 'npm i -D stryker' }]) });
    await assert.rejects(prepare(settings(root, base, out, { adapters: [missing] })), /missing tools\n {2}- stryker: npm i -D stryker/);
  } finally {
    cleanup();
  }
});

test('run keeps only tests that are stable, keep the suite green and catch something new', async () => {
  const { root, base, cleanup } = repo();
  const scratch = mkdtempSync(join(tmpdir(), 'cw-agent-'));
  try {
    const agent = agentScript(scratch, {
      'test/good.test.js': 'kills src/a.js:2\n',
      'test/also.test.js': 'kills src/a.js:2\n',
      'test/third.test.js': 'kills src/a.js:3\n',
      'test/red.test.js': 'FAIL\n',
      'test/flaky.test.js': 'FLAKY\n',
      'notes.txt': 'not a test\n',
      'src/a.js': 'edited by the agent\n',
      '.catchwright/runs/r/notes.json': JSON.stringify({
        criteria: ['uppercases'],
        suspected_bugs: [{ file: 'src/a.js', line: 2, why: 'wrong case' }, { nope: 1 }],
        equivalent_mutants: [{ mutant: 'src/a.js:9 Flip', why: 'dead code' }],
        notes: 'done',
      }),
    });
    const out = join(root, '.catchwright', 'runs', 'r');
    const s = settings(root, base, out);
    const { report, markdown } = await run({ ...s, rounds: 1, prune: true, challenge: false, agent: { kind: 'command', command: [process.execPath, agent], timeoutMs: 60_000 } });
    const v = report.verdict;
    assert.deepEqual(v.kept.sort(), ['test/good.test.js', 'test/third.test.js']);
    const reasons = Object.fromEntries(v.dropped.map((d) => [d.file, d.reason]));
    assert.deepEqual(reasons, {
      'notes.txt': 'not-a-test',
      'test/red.test.js': 'fails',
      'test/flaky.test.js': 'flaky',
      'test/also.test.js': 'redundant',
    });
    assert.deepEqual(v.reverted, ['src/a.js']);
    assert.deepEqual(v.notes, {
      criteria: ['uppercases'],
      suspectedBugs: [{ file: 'src/a.js', line: 2, why: 'wrong case' }],
      equivalent: [{ mutant: 'src/a.js:9 Flip', why: 'dead code' }],
    });
    assert.equal(readFileSync(join(root, 'src/a.js'), 'utf8'), 'ONE\nTWO\nTHREE\n');
    assert.ok(!existsSync(join(root, 'notes.txt')));
    assert.ok(existsSync(join(out, 'dropped', 'test', 'red.test.js')));
    assert.ok(existsSync(join(out, 'kept', 'test', 'third.test.js')));
    assert.ok(!existsSync(join(root, 'test', 'also.test.js')));
    assert.deepEqual(v.langs[0]?.newlyCaught, ['src/a.js:2', 'src/a.js:3']);
    assert.match(markdown, /2 new test file\(s\) catch 2 of the 2 mutant\(s\) the existing tests missed/);
    assert.match(markdown, /\| typescript \| 1 of 3 \(33%\) \| 3 of 3 \(100%\) \| 2 \|/);
    assert.match(readFileSync(join(out, 'report.md'), 'utf8'), /### Dropped/);
    assert.equal(git(root, 'status', '--porcelain', '--', 'src'), '');
  } finally {
    cleanup();
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('verify drops everything when the new tests catch nothing, or break the suite', async () => {
  const { root, base, cleanup } = repo();
  try {
    const out = join(root, '.catchwright', 'runs', 'v');
    let plan = await prepare(settings(root, base, out));
    write(root, 'test/weak.test.js', 'asserts nothing useful\n');
    let v = await verify(plan, { outDir: out, prune: false, log: quiet, adapters: [fakeAdapter()] });
    assert.deepEqual(v.kept, []);
    assert.deepEqual(v.dropped, [{ file: 'test/weak.test.js', reason: 'catches-nothing' }]);
    plan = await prepare(settings(root, base, out));
    write(root, 'test/clash.test.js', 'kills src/a.js:2\nBREAKSUITE\n');
    v = await verify(plan, { outDir: out, prune: false, log: quiet, adapters: [fakeAdapter()] });
    assert.equal(v.dropped[0]?.reason, 'breaks-suite');
    assert.ok(!existsSync(join(root, 'test/clash.test.js')));
  } finally {
    cleanup();
  }
});

test('verify stops, and keeps the file, when the build tool refuses the test command itself', async () => {
  const { root, base, cleanup } = repo();
  try {
    const out = join(root, '.catchwright', 'runs', 'r');
    const plan = await prepare(settings(root, base, out));
    write(root, 'test/good.test.js', 'kills src/a.js:2\n');
    const refusing = fakeAdapter({
      testCommand: (ctx) => ({ argv: [process.execPath, '-e', 'console.error("error: specification `x` is ambiguous"); process.exit(101)'], cwd: ctx.root, timeoutMs: ctx.timeoutMs }),
      commandError: (r) => /^error: specification.*$/m.exec(r.stderr)?.[0],
    });
    await assert.rejects(verify(plan, { outDir: out, prune: false, log: quiet, adapters: [refusing] }), /refused before any test ran[\s\S]*ambiguous[\s\S]*left in place/);
    assert.ok(existsSync(join(root, 'test/good.test.js')));
  } finally {
    cleanup();
  }
});

test('a second round aims at what still survives and reports against the first baseline', async () => {
  const { root, base, cleanup } = repo();
  const scratch = mkdtempSync(join(tmpdir(), 'cw-agent-'));
  try {
    // The agent writes a different file each round: a counter picks which.
    const agent = join(scratch, 'agent.mjs');
    write(scratch, 'agent.mjs', [
      "import { existsSync, writeFileSync, mkdirSync } from 'node:fs';",
      "mkdirSync('test', { recursive: true });",
      "if (!existsSync('test/r1.test.js')) writeFileSync('test/r1.test.js', 'kills src/a.js:2\\n');",
      "else writeFileSync('test/r2.test.js', 'kills src/a.js:3\\n');",
    ].join('\n'));
    const out = join(root, '.catchwright', 'runs', 'two');
    const { report } = await run({ ...settings(root, base, out), rounds: 3, prune: false, challenge: false, agent: { kind: 'command', command: [process.execPath, agent], timeoutMs: 60_000 } });
    assert.equal(report.rounds, 2, 'stops once nothing survives');
    assert.deepEqual(report.verdict.kept, ['test/r1.test.js', 'test/r2.test.js']);
    assert.deepEqual(report.verdict.langs[0]?.newlyCaught, ['src/a.js:2', 'src/a.js:3']);
    assert.match(readFileSync(join(out, 'prompt.md'), 'utf8'), /existing tests catch 3 of them/);
  } finally {
    cleanup();
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('run with nothing to catch skips the agent', async () => {
  const { root, base, cleanup } = repo();
  try {
    write(root, 'test/a.test.js', 'kills src/a.js:1\nkills src/a.js:2\nkills src/a.js:3\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'tests');
    const out = join(root, '.catchwright', 'runs', 'n');
    const { report, markdown } = await run({ ...settings(root, base, out), rounds: 1, prune: false, challenge: false, agent: { kind: 'command', command: ['false'], timeoutMs: 1000 } });
    assert.equal(report.agent, undefined);
    assert.match(markdown, /already catch every mutant/);
    assert.match(nothingToDo(readPlan(out)) ?? '', /already catch all 3 mutant/);
  } finally {
    cleanup();
  }
});

test('combine needs at least one round', () => {
  assert.throws(() => combine({} as never, []), /no rounds ran/);
});

test('a suite override replaces only the full-suite run', async () => {
  const { root, base, cleanup } = repo();
  try {
    write(root, 'test/b.test.js', 'FAIL\n');
    const out = join(root, '.catchwright', 'runs', 's');
    const ok = [process.execPath, '-e', ''];
    const plan = await prepare(settings(root, base, out, { overrides: { typescript: { suite: ok } } }));
    assert.equal(plan.langs.length, 1);
  } finally {
    cleanup();
  }
});

test('a challenge round hands the "can\'t be caught" claims to a fresh agent and counts the wrong ones', async () => {
  const { root, base, cleanup } = repo();
  const scratch = mkdtempSync(join(tmpdir(), 'cw-agent-'));
  try {
    // Round 1 catches line 2 and claims line 3 can't be caught; the challenger catches line 3.
    const agent = join(scratch, 'agent.mjs');
    const out = join(root, '.catchwright', 'runs', 'c');
    write(scratch, 'agent.mjs', [
      "import { existsSync, writeFileSync, mkdirSync } from 'node:fs';",
      "import { join } from 'node:path';",
      "mkdirSync('test', { recursive: true });",
      'if (!existsSync(\'test/r1.test.js\')) {',
      "  writeFileSync('test/r1.test.js', 'kills src/a.js:2\\n');",
      `  writeFileSync(${JSON.stringify(join(out, 'notes.json'))}, JSON.stringify({ equivalent_mutants: [{ mutant: 'src/a.js:3 Flip', why: 'same output' }] }));`,
      "} else writeFileSync('test/r2.test.js', 'kills src/a.js:3\\n');",
    ].join('\n'));
    const { report, markdown } = await run({ ...settings(root, base, out), rounds: 1, prune: false, challenge: true, agent: { kind: 'command', command: [process.execPath, agent], timeoutMs: 60_000 } });
    assert.deepEqual(report.challenge, { claims: 1, covered: ['src/a.js:3'], refuted: ['src/a.js:3'], upheld: [] });
    assert.deepEqual(report.verdict.kept, ['test/r1.test.js', 'test/r2.test.js']);
    assert.deepEqual(report.verdict.notes.equivalent, [], 'a claim proved wrong is dropped');
    assert.match(markdown, /1 were caught after all/);
    assert.match(readFileSync(join(out, 'prompt.md'), 'utf8'), /Catch the bugs another agent said can't be caught[\s\S]*src\/a\.js:3 Flip/);
  } finally {
    cleanup();
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('a challenge that catches nothing keeps the claim, now made by two agents', async () => {
  const { root, base, cleanup } = repo();
  const scratch = mkdtempSync(join(tmpdir(), 'cw-agent-'));
  try {
    const agent = join(scratch, 'agent.mjs');
    const out = join(root, '.catchwright', 'runs', 'u');
    write(scratch, 'agent.mjs', [
      "import { existsSync, writeFileSync, mkdirSync } from 'node:fs';",
      "mkdirSync('test', { recursive: true });",
      'if (!existsSync(\'test/r1.test.js\')) {',
      "  writeFileSync('test/r1.test.js', 'kills src/a.js:2\\n');",
      `  writeFileSync(${JSON.stringify(join(out, 'notes.json'))}, JSON.stringify({ equivalent_mutants: [{ mutant: 'src/a.js:3 Flip', why: 'same output' }] }));`,
      "} else process.exit(3);",
    ].join('\n'));
    const logs: string[] = [];
    const { report, markdown } = await run({ ...settings(root, base, out, { log: (t) => logs.push(t) }), rounds: 1, prune: false, challenge: true, agent: { kind: 'command', command: [process.execPath, agent], timeoutMs: 60_000 } });
    assert.deepEqual(report.challenge?.upheld, ['src/a.js:3']);
    assert.deepEqual(report.verdict.notes.equivalent, [{ mutant: 'src/a.js:3 Flip', why: 'same output' }]);
    assert.match(markdown, /1 are still missed; both agents/);
    assert.ok(logs.some((l) => /challenge agent exited with 3/.test(l)));
  } finally {
    cleanup();
    rmSync(scratch, { recursive: true, force: true });
  }
});
