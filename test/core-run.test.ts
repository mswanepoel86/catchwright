import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { nothingToDo, prepare, readPlan, type Settings } from '../src/plan.js';
import { combine, run } from '../src/run.js';
import { toMarkdown } from '../src/report.js';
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
    assert.ok(existsSync(join(out, 'dropped', 'test', 'red.test.js.txt')));
    assert.ok(existsSync(join(out, 'kept', 'test', 'third.test.js.txt')), 'copies end in .txt, so no test runner picks them up');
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
    const { report, markdown } = await run({ ...settings(root, base, out, { hunt: false }), rounds: 1, prune: false, challenge: false, agent: { kind: 'command', command: ['false'], timeoutMs: 1000 } });
    assert.equal(report.agent, undefined);
    assert.equal(report.hunt, undefined);
    assert.match(markdown, /already catch every mutant on the changed lines\. Nothing to add\./);
    assert.match(nothingToDo(readPlan(out)) ?? '', /already catch all 3 mutant/);
    assert.equal(readPlan(out).hunt, undefined);
  } finally {
    cleanup();
  }
});

test('with nothing left to catch, the agent hunts for real bugs and its failing test is set aside', async () => {
  const { root, base, cleanup } = repo();
  const scratch = mkdtempSync(join(tmpdir(), 'cw-agent-'));
  try {
    write(root, 'test/a.test.js', 'kills src/a.js:1\nkills src/a.js:2\nkills src/a.js:3\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'tests');
    const out = join(root, '.catchwright', 'runs', 'h');
    const notes = JSON.stringify({ suspected_bugs: [{ file: 'src/a.js', line: 2, why: 'drops the last line', test: 'test/bug.test.js' }] });
    const agent = agentScript(scratch, { 'test/bug.test.js': 'FAIL\n', 'test/extra.test.js': 'kills src/a.js:2\n', '.catchwright/runs/h/notes.json': notes });
    const { report, markdown } = await run({ ...settings(root, base, out), rounds: 3, prune: false, challenge: true, agent: { kind: 'command', command: [process.execPath, agent], timeoutMs: 60_000 } });
    assert.equal(readPlan(out).hunt, true);
    const brief = readFileSync(join(out, 'prompt.md'), 'utf8');
    assert.match(brief, /# Look for real bugs in this change/);
    assert.match(brief, /existing tests catch all 3 of them/);
    assert.doesNotMatch(brief, /## Mutants your tests should catch/);
    assert.equal(report.rounds, 1, 'a hunt is one round');
    assert.equal(report.hunt, true);
    assert.ok(report.agent);
    assert.equal(report.challenge, undefined);
    assert.deepEqual(report.verdict.kept, []);
    assert.equal(report.verdict.notes.suspectedBugs[0]?.check?.status, 'fails');
    assert.ok(existsSync(join(out, 'suspected', 'test', 'bug.test.js.txt')));
    assert.ok(!existsSync(join(root, 'test', 'extra.test.js')), 'a test that catches nothing new is dropped');
    assert.match(markdown, /so the agent looked for real bugs instead/);
    assert.match(markdown, /It comes with a test that fails on the current code/);
  } finally {
    cleanup();
    rmSync(scratch, { recursive: true, force: true });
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
    assert.deepEqual(report.challenge, { claims: 1, covered: ['src/a.js:3'], refuted: ['src/a.js:3'], upheld: [], unjudged: [], challenger: { exit: 0, timedOut: false, claims: 0 } });
    assert.deepEqual(report.verdict.kept, ['test/r1.test.js', 'test/r2.test.js']);
    assert.deepEqual(report.verdict.notes.equivalent, [], 'a claim proved wrong is dropped');
    assert.match(markdown, /1 were caught after all/);
    assert.match(readFileSync(join(out, 'prompt.md'), 'utf8'), /Catch the bugs another agent said can't be caught[\s\S]*src\/a\.js:3 Flip/);
  } finally {
    cleanup();
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('a challenge that catches nothing keeps the claim, but a challenger that failed doesn\'t count as agreeing', async () => {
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
    assert.match(markdown, /1 are still missed\. The second agent exited with 3, so only the first agent says they can't be caught/);
    assert.ok(logs.some((l) => /challenge agent exited with 3/.test(l)));
  } finally {
    cleanup();
    rmSync(scratch, { recursive: true, force: true });
  }
});

test('a test the agent wrote for a suspected bug is run alone: a failing one is set aside, a passing one judged like the rest', async () => {
  const { root, base, cleanup } = repo();
  try {
    const out = join(root, '.catchwright', 'runs', 's');
    const plan = await prepare(settings(root, base, out));
    write(root, 'test/bug.test.js', 'FAIL\n');
    write(root, 'test/fine.test.js', 'kills src/a.js:2\n');
    write(root, 'test/other.test.js', 'kills src/a.js:3\n');
    write(
      root,
      plan.notesPath.slice(root.length + 1),
      JSON.stringify({
        suspected_bugs: [
          { file: 'src/a.js', line: 2, why: 'drops the last line', test: './test/bug.test.js' },
          { file: 'src/a.js', line: 3, why: 'wrong case', test: 'test/fine.test.js' },
          { file: 'src/a.js', why: 'not a new file', test: 'src/a.js' },
          { file: 'src/a.js', why: 'outside the tree', test: '../x.test.js' },
        ],
      }),
    );
    const v = await verify(plan, { outDir: out, prune: false, log: quiet, adapters: [fakeAdapter()] });
    assert.deepEqual(v.kept.sort(), ['test/fine.test.js', 'test/other.test.js']);
    assert.deepEqual(v.dropped, []);
    const [bug, fine, notNew, outside] = v.notes.suspectedBugs;
    assert.equal(bug?.check?.status, 'fails');
    assert.equal(bug?.check?.runs, 3);
    assert.equal(bug?.check?.saved, join('suspected', 'test', 'bug.test.js.txt'));
    assert.ok(existsSync(join(out, 'suspected', 'test', 'bug.test.js.txt')));
    assert.ok(!existsSync(join(root, 'test', 'bug.test.js')));
    assert.deepEqual(fine?.check, { status: 'passes', runs: 1 });
    assert.equal(notNew?.check?.status, 'missing');
    assert.equal(outside?.test, undefined);
    const md = toMarkdown({ plan: { base: 'main', sha: plan.sha, runs: 3, skipped: [] }, verdict: v, rounds: 1 });
    assert.match(md, /also wrote a test that fails on the current code because of a suspected bug\. It is kept out of the suite/);
    assert.match(md, /One of these comes with a test that fails on the current code/);
    assert.match(md, /- `src\/a\.js:2`: drops the last line Its test `test\/bug\.test\.js` fails on the current code in 3 of 3 runs, so the code does behave as described\. Saved as `suspected\/test\/bug\.test\.js\.txt` \(take off the \.txt to run it\)\./);
    assert.match(md, /`test\/fine\.test\.js` passes on the current code, so the suspicion isn't backed/);
    assert.match(md, /- `src\/a\.js`: outside the tree\n/);
  } finally {
    cleanup();
  }
});

test('verify drops a new test file whose run passes without running any of its tests', async () => {
  const { root, base, cleanup } = repo();
  try {
    const out = join(root, '.catchwright', 'runs', 'n');
    const plan = await prepare(settings(root, base, out));
    write(root, 'test/empty.test.js', 'kills src/a.js:2\nNOTESTS\n');
    write(root, 'test/real.test.js', 'kills src/a.js:3\n');
    const counting = fakeAdapter({ noTestsRan: (r) => (r.stdout.includes('NO TESTS RAN') ? 'none of its tests ran' : undefined) });
    const v = await verify(plan, { outDir: out, prune: false, log: quiet, adapters: [counting] });
    assert.deepEqual(v.kept, ['test/real.test.js']);
    assert.deepEqual(v.dropped, [{ file: 'test/empty.test.js', reason: 'fails', detail: 'none of its tests ran' }]);
    assert.ok(!existsSync(join(root, 'test', 'empty.test.js')));
  } finally {
    cleanup();
  }
});

test('a suspected-bug test that does not build, or whose command is refused, shows nothing and does not stop verify', async () => {
  const { root, base, cleanup } = repo();
  try {
    const out = join(root, '.catchwright', 'runs', 'b');
    const plan = await prepare(settings(root, base, out));
    write(root, 'test/broken.test.js', 'FAIL\nBUILD\n');
    write(root, plan.notesPath.slice(root.length + 1), JSON.stringify({ suspected_bugs: [{ file: 'src/a.js', why: 'x', test: 'test/broken.test.js' }] }));
    const building = fakeAdapter({ buildError: (r) => r.code !== 0 });
    let v = await verify(plan, { outDir: out, prune: false, log: quiet, adapters: [building] });
    assert.equal(v.notes.suspectedBugs[0]?.check?.status, 'no-build');
    const again = await prepare(settings(root, base, out));
    write(root, 'test/broken.test.js', 'FAIL\n');
    write(root, again.notesPath.slice(root.length + 1), JSON.stringify({ suspected_bugs: [{ file: 'src/a.js', why: 'x', test: 'test/broken.test.js' }] }));
    const refusing = fakeAdapter({ commandError: (r) => (r.code !== 0 ? 'refused' : undefined) });
    v = await verify(again, { outDir: out, prune: false, log: quiet, adapters: [refusing] });
    assert.deepEqual(v.notes.suspectedBugs[0]?.check, { status: 'not-run', runs: 1, detail: 'refused', saved: join('suspected', 'test', 'broken.test.js.txt') });
  } finally {
    cleanup();
  }
});

test('a credit the old tests make on their own, on a rerun, is unsteady and not the new tests\' catch', async () => {
  const { root, base, cleanup } = repo();
  try {
    const out = join(root, '.catchwright', 'runs', 'b');
    const plan = await prepare(settings(root, base, out, { undo: false }));
    // As if the old test that catches line 1 had missed it by chance in the baseline.
    const l = plan.langs[0];
    assert.ok(l);
    l.before = { ...l.before, mutants: l.before.mutants.map((m) => (m.line === 1 ? { ...m, status: 'survived' as const } : m)) };
    write(root, 'test/new.test.js', 'kills src/a.js:1\nkills src/a.js:2\n');
    const logs: string[] = [];
    const v = await verify(plan, { outDir: out, prune: false, log: (t) => logs.push(t), adapters: [fakeAdapter()] });
    const lang = v.langs[0];
    assert.deepEqual(lang?.newlyCaught, ['src/a.js:2']);
    assert.deepEqual(lang?.after.mutants.find((m) => m.line === 1)?.status, 'unsteady');
    assert.ok(logs.some((t) => /old tests alone catch 1 of them/.test(t)));
    assert.equal(readFileSync(join(root, 'test/new.test.js'), 'utf8'), 'kills src/a.js:1\nkills src/a.js:2\n', 'the new test is back after the rerun');
  } finally {
    cleanup();
  }
});

test('verify refuses when HEAD moved since prepare, and keeps its own files when --out is inside the repo', async () => {
  const { root, base, cleanup } = repo();
  try {
    const out = join(root, 'cw');
    const plan = await prepare(settings(root, base, out, { undo: false }));
    write(out, 'notes.json', JSON.stringify({ criteria: ['kept'] }));
    write(root, 'test/new.test.js', 'kills src/a.js:2\n');
    const v = await verify(plan, { outDir: out, prune: false, log: quiet, adapters: [fakeAdapter()] });
    assert.deepEqual(v.kept, ['test/new.test.js']);
    assert.deepEqual(v.notes.criteria, ['kept']);
    assert.ok(existsSync(join(out, 'plan.json')) && existsSync(join(out, 'notes.json')));
    assert.ok(!v.dropped.some((d) => d.file.startsWith('cw/')));
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'agent commit');
    await assert.rejects(verify(plan, { outDir: out, prune: false, log: quiet, adapters: [fakeAdapter()] }), /HEAD moved since prepare.*git reset --soft/);
  } finally {
    cleanup();
  }
});

test('confirmBaseline rechecks newly caught boundary call mutants against the old tests alone', async () => {
  const { root, base, cleanup } = repo();
  try {
    write(root, 'src/a.js', 'export function f() {\n  helper(1, 2);\n}\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'call');
    const out = join(root, '.catchwright', 'runs', 'call-recheck');
    const adapter = fakeAdapter({
      testCommand: (ctx) => ({
        argv: [process.execPath, '-e', "const fs = require('fs'); process.exit(fs.readFileSync('src/a.js', 'utf8').includes('helper(1, 2)') ? 0 : 1);"],
        cwd: ctx.root,
        timeoutMs: ctx.timeoutMs,
      }),
    });
    const plan = await prepare({ ...settings(root, base, out, { undo: false }), calls: true, callLimit: 5, adapters: [adapter] });
    const l = plan.langs[0];
    assert.ok(l);
    const callIds = l.before.mutants.filter((m) => m.id.startsWith('call:')).map((m) => m.id);
    assert.ok(callIds.length > 0, 'expected at least one boundary call mutant');
    // Pretend the old tests missed the call mutant by chance in the baseline.
    l.before = { ...l.before, mutants: l.before.mutants.map((m) => (m.id.startsWith('call:') ? { ...m, status: 'survived' as const } : m)) };
    write(root, 'test/new.test.js', 'kills src/a.js:2\n');
    const v = await verify(plan, { outDir: out, prune: false, log: quiet, adapters: [adapter] });
    const lang = v.langs[0];
    assert.ok(lang);
    assert.deepEqual(v.kept, ['test/new.test.js']);
    assert.deepEqual(lang.newlyCaught, ['src/a.js:2']);
    for (const id of callIds) assert.equal(lang.after.mutants.find((m) => m.id === id)?.status, 'unsteady');
  } finally {
    cleanup();
  }
});
