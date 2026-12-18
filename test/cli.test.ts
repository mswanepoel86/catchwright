import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { main, prepared, settings, stamp, USAGE } from '../src/cli.js';
import { DEFAULTS } from '../src/config.js';
import { prepare, type Plan } from '../src/plan.js';
import { writeReport } from '../src/run.js';
import { verify } from '../src/verify.js';
import { fakeAdapter, quiet, repo, write } from './helpers.js';

async function capture(args: string[]): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const code = await main(args, (t) => lines.push(t));
  return { code, out: lines.join('\n') };
}

test('help and usage errors', async () => {
  assert.deepEqual(await capture(['--help']), { code: 0, out: USAGE });
  assert.equal((await capture([])).code, 2);
  await assert.rejects(main(['frobnicate'], () => undefined), /unknown command "frobnicate"/);
  await assert.rejects(main(['run', '--nope'], () => undefined), /Unknown option '--nope'/);
  await assert.rejects(main(['score', '--runs', '0'], () => undefined), /--runs must be a whole number/);
  await assert.rejects(main(['run', '--agent', 'gpt', '--root', mkdtempSync(join(tmpdir(), 'cw-cli-'))], () => undefined), /--agent must be/);
  await assert.rejects(main(['verify'], () => undefined), /verify needs --out/);
  await assert.rejects(main(['score', '--kind', 'e2e', '--root', mkdtempSync(join(tmpdir(), 'cw-cli-'))], () => undefined), /--kind must be unit or integration/);
  assert.equal(stamp(new Date('2026-12-14T10:11:12.345Z')), '2026-12-14T10-11-12-345Z');
});

test('--version, extra arguments, restore, and --root below the top level', async () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
  assert.deepEqual(await capture(['--version']), { code: 0, out: pkg.version });
  await assert.rejects(main(['doctor', 'foo'], () => undefined), /unexpected argument "foo" after doctor/);
  const { root, base, cleanup } = repo();
  try {
    assert.deepEqual(await capture(['restore', '--root', root]), { code: 0, out: 'Nothing to put back.' });
    await assert.rejects(main(['score', '--root', join(root, 'src'), '--base', base], () => undefined), /--root must be the repository's top level.*pass --root/);
    await assert.rejects(main(['doctor', '--root', join(root, 'src')], () => undefined), /--root must be the repository's top level.*pass --root/);
    const outside = mkdtempSync(join(tmpdir(), 'cw-nogit-'));
    assert.match((await capture(['doctor', '--root', outside])).out, /^typescript: no project found/, 'doctor works outside a git repository');
    write(root, 'build.gradle', 'plugins {}\n');
    const doc = await capture(['doctor', '--root', root]);
    assert.match(doc.out, /java: Gradle build found; only Maven projects are supported/);
  } finally {
    cleanup();
  }
});

test('doctor and score on a repo with no supported project', async () => {
  const { root, base, cleanup } = repo();
  try {
    const doc = await capture(['doctor', '--root', root]);
    assert.match(doc.out, /^typescript: no project found\npython: /);
    const sc = await capture(['score', '--root', root, '--base', base, '--head', 'HEAD']);
    assert.equal(sc.out, 'No changed source files in a supported language.');
    const js = await capture(['score', '--root', root, '--base', base, '--head', 'HEAD', '--json']);
    assert.deepEqual(JSON.parse(js.out), { langs: [] });
  } finally {
    cleanup();
  }
});

test('challenge writes a fresh brief over a checked run and keeps the earlier round\'s files', async () => {
  const { root, base, cleanup } = repo();
  try {
    const out = join(root, '.catchwright', 'runs', 'c');
    const adapters = [fakeAdapter()];
    await assert.rejects(main(['challenge', '--root', root], () => undefined), /challenge needs --out/);
    const plan = await prepare({ root, base, runs: 3, timeoutMs: 60_000, overrides: {}, outDir: out, log: quiet, adapters, undo: false });
    await assert.rejects(main(['challenge', '--root', root, '--out', out], () => undefined), /no report\.json/);
    write(root, 'test/r1.test.js', 'kills src/a.js:2\n');
    const check = async (notes: object): Promise<string> => {
      writeFileSync(plan.notesPath, JSON.stringify(notes));
      writeReport(out, { plan, verdict: await verify(plan, { outDir: out, prune: false, log: quiet, adapters }), rounds: 1 });
      return (await capture(['challenge', '--root', root, '--out', out])).out;
    };
    assert.match(await check({}), /Nothing to challenge: the agent claimed no mutant/);
    write(root, 'test/r3.test.js', 'kills src/a.js:3\n');
    assert.match(await check({ equivalent_mutants: [{ mutant: 'src/a.js:3', why: 'x' }] }), /Nothing to challenge: every mutant is caught/);
    write(root, 'test/r3.test.js', 'not yet\n');
    const said = await check({ equivalent_mutants: [{ mutant: 'src/a.js:3 Flip', why: 'same output' }] });
    assert.match(said, /^Challenge brief \(1 claim\(s\)\): .*prompt\.md\nWhen the agent is done: catchwright verify --out /);
    for (const f of ['plan-1.json', 'prompt-1.md', 'notes-1.json', 'report-1.json', 'report-1.md']) assert.ok(existsSync(join(out, f)), f);
    assert.ok(!existsSync(join(out, 'notes.json')));
    const next = JSON.parse(readFileSync(join(out, 'plan.json'), 'utf8')) as { claims: unknown[]; kind: string };
    assert.deepEqual(next.claims, [{ mutant: 'src/a.js:3 Flip', why: 'same output' }]);
    assert.match(readFileSync(join(out, 'prompt.md'), 'utf8'), /Catch the bugs another agent said can't be caught/);
    // Stranded files in plan.root stop both verify and challenge even when invoked without --root.
    const keepDir = join(root, '.git', 'catchwright-keep');
    mkdirSync(keepDir, { recursive: true });
    writeFileSync(join(keepDir, '99999999-1.json'), JSON.stringify({ pid: 99999999, root, files: { 'src/a.js': Buffer.from('BEFORE\n').toString('base64') } }));
    await assert.rejects(main(['verify', '--out', out], () => undefined), /killed before it could put back 1 file/);
    await assert.rejects(main(['challenge', '--out', out], () => undefined), /killed before it could put back 1 file/);
  } finally {
    cleanup();
  }
});

test('settings take undo from the config unless --no-undo says otherwise', () => {
  const cfg = { ...DEFAULTS };
  assert.equal(settings({}, cfg, '/r', quiet).undo, true);
  assert.equal(settings({ 'no-undo': true }, cfg, '/r', quiet).undo, false);
  assert.equal(settings({}, { ...cfg, undo: false, undoLimit: 3 }, '/r', quiet).undoLimit, 3);
  assert.match(USAGE, /--no-undo/);
  assert.equal(settings({}, cfg, '/r', quiet).calls, false);
  assert.equal(settings({ calls: true }, cfg, '/r', quiet).calls, true);
  assert.equal(settings({}, { ...cfg, calls: true, callLimit: 4 }, '/r', quiet).callLimit, 4);
  assert.match(USAGE, /--calls/);
  assert.equal(settings({}, cfg, '/r', quiet).hunt, true);
  assert.equal(settings({ 'no-hunt': true }, cfg, '/r', quiet).hunt, false);
  assert.match(USAGE, /--no-hunt/);
  assert.equal(settings({}, cfg, '/r', quiet).rechecks, 1);
  assert.equal(settings({ rechecks: '0' }, cfg, '/r', quiet).rechecks, 0);
  assert.equal(settings({}, { ...cfg, rechecks: 3 }, '/r', quiet).rechecks, 3);
  assert.throws(() => settings({ rechecks: 'x' }, cfg, '/r', quiet), /--rechecks must be a whole number of at least 0/);
  assert.match(USAGE, /--rechecks N/);
});

test('prepare says where the brief is, why no agent is needed, or that it hunts for bugs', () => {
  const killed = { id: 'a.js:1', file: 'a.js', line: 1, mutator: 'X', status: 'killed' as const };
  const base = { promptPath: '/o/prompt.md', langs: [{ lang: 'typescript' as const, changed: [], before: { tool: 't', ms: 0, mutants: [killed] } }] } as unknown as Plan;
  assert.match(prepared({ ...base, hunt: true }, '/o'), /^The existing tests already catch all 1 mutant\(s\) on the changed lines, so the brief asks the agent to look for real bugs instead: \/o\/prompt\.md\nWhen the agent is done: catchwright verify --out \/o$/);
  assert.match(prepared(base, '/o'), /^Nothing for an agent to do: the existing tests already catch all 1/);
  const open = { ...base, langs: [{ ...base.langs[0]!, before: { tool: 't', ms: 0, mutants: [{ ...killed, status: 'survived' as const }] } }] } as Plan;
  assert.match(prepared(open, '/o'), /^Brief: \/o\/prompt\.md\n/);
});
