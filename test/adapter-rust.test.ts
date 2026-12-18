import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exec } from '../src/exec.js';
import { restoreStranded, stranded } from '../src/guard.js';
import type { AdapterContext, ChangedLines } from '../src/types.js';
import {
  REG_MARK,
  agentRunCommand,
  baselinePassed,
  crateIdent,
  describe,
  findPackage,
  findPackages,
  healRegistrations,
  isTestFile,
  moduleSlug,
  mutantsArgs,
  owns,
  parseManifest,
  parseOutcomes,
  pkgSpec,
  commandError,
  buildError,
  readListed,
  withUnfinished,
  registeredName,
  registrationBlock,
  registrationsForFiles,
  registrationsForPackages,
  runWrapped,
  rustAdapter,
  selectionArgs,
  stripRegistration,
  synthDiff,
  targetFlags,
  unregisteredTests,
  withRegistrations,
  wrapperArgv,
} from '../src/adapters/rust.js';
import type { Outcomes, RawMutant } from '../src/adapters/rust.js';

const FIX = fileURLToPath(new URL('../../test/fixtures/rust/', import.meta.url));
const WS = join(FIX, 'ws');
const SINGLE = join(FIX, 'single');

/** A writable copy of a fixture tree, so tests that patch manifests never touch the originals. */
function copy(src: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'cw-rust-test-'));
  cpSync(src, dir, { recursive: true });
  return dir;
}

function ctx(root: string, overrides: AdapterContext['overrides'] = {}): AdapterContext {
  return { root, timeoutMs: 60_000, overrides, log: () => undefined };
}

function pkg(root: string, file: string) {
  const p = findPackage(root, file);
  assert.ok(p);
  return p;
}

test('parseManifest reads package, lib, autotests, test targets and dev-dependencies', () => {
  const m = parseManifest(readFileSync(join(WS, 'crates/a/Cargo.toml'), 'utf8'));
  assert.equal(m.name, 'alpha-core');
  assert.equal(m.libName, 'alpha');
  assert.equal(m.autotests, false);
  assert.equal(m.workspace, false);
  assert.deepEqual(m.tests, [{ name: 'integration', path: 'tests/lib.rs' }]);
  assert.deepEqual(m.devDeps.sort(), ['insta', 'proptest', 'rstest']);
  assert.deepEqual(m.targetDevDeps, { proptest: 'cfg(not(target_family = "wasm"))' });
  assert.equal(crateIdent(m), 'alpha');
});

test('a dev-dependency behind a [target] table is marked as usable only where that target holds', () => {
  const m = parseManifest(
    '[package]\nname = "bytes"\n\n[dev-dependencies]\nserde_test = "1.0"\n\n' +
      "[target.'cfg(loom)'.dev-dependencies]\nloom = \"0.7\"\n\n[target.x86_64-pc-windows-msvc.dev-dependencies.winapi]\nversion = \"0.3\"\n",
  );
  assert.deepEqual(m.devDeps, ['serde_test', 'loom', 'winapi']);
  assert.deepEqual(m.targetDevDeps, { loom: 'cfg(loom)', winapi: 'x86_64-pc-windows-msvc' });
  // Declared for every target as well: usable everywhere, whichever table comes first.
  const both = "[target.'cfg(unix)'.dev-dependencies]\ntokio = \"1\"\n\n[dev-dependencies]\ntokio = \"1\"\nlibc = \"0.2\"\n\n[target.'cfg(unix)'.dev-dependencies]\nlibc = \"0.2\"\n";
  assert.deepEqual(parseManifest(`[package]\nname = "x"\n\n${both}`).targetDevDeps, {});
  const root = mkdtempSync(join(tmpdir(), 'cw-rust-test-'));
  try {
    writeFileSync(join(root, 'Cargo.toml'), "[package]\nname = \"bytes\"\n\n[dev-dependencies]\nserde_test = \"1.0\"\n\n[target.'cfg(loom)'.dev-dependencies]\nloom = \"0.7\"\n");
    const guide = rustAdapter.testGuide(root, ['src/lib.rs']);
    assert.match(guide, /\(serde_test, loom only where `cfg\(loom\)` holds\)/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('parseManifest fills in missing test name or path and sees workspaces', () => {
  const m = parseManifest('[package]\nname = "x-y"\n\n[[test]]\nname = "smoke"\n\n[[test]]\npath = "./tests/deep/run.rs"\n\n[workspace]\n');
  assert.deepEqual(m.tests, [
    { name: 'smoke', path: 'tests/smoke.rs' },
    { name: 'run', path: 'tests/deep/run.rs' },
  ]);
  assert.equal(m.autotests, true);
  assert.equal(m.workspace, true);
  assert.equal(crateIdent(m), 'x_y');
  const virtual = parseManifest('[workspace]\nmembers = ["a"] # "quoted # not a comment"\n');
  assert.equal(virtual.name, undefined);
  assert.equal(virtual.workspace, true);
  assert.equal(parseManifest("[package]\nname = 'lit' # c\n").name, 'lit');
  assert.equal(parseManifest('[package]\nname = "esc\\"aped" # c\n').name, 'esc"aped');
});

test('owns and isTestFile follow Cargo and Rust conventions', () => {
  assert.equal(owns('src/lib.rs'), true);
  assert.equal(owns('Cargo.toml'), false);
  for (const f of ['tests/a.rs', 'crates/x/tests/deep/b.rs', 'src/tests.rs', 'src/foo/test.rs', 'src/parse_test.rs', 'src/parse_tests.rs', 'src/x/tests/mod.rs']) {
    assert.equal(isTestFile(f), true, f);
  }
  for (const f of ['src/lib.rs', 'src/testdata.rs', 'src/contest.rs', 'tests/data.json', 'benches/b.rs']) {
    assert.equal(isTestFile(f), false, f);
  }
});

test('findPackage walks up to the owning package; findPackages lists members', () => {
  assert.equal(pkg(WS, 'crates/a/src/civil/time.rs').dir, 'crates/a');
  assert.equal(pkg(SINGLE, 'src/lib.rs').dir, '');
  assert.equal(findPackage(WS, 'README.md'), undefined);
  assert.deepEqual(findPackages(WS).map((p) => p.manifest.name).sort(), ['alpha-core', 'beta']);
});

test('targetFlags picks the cargo target for each kind of test file', () => {
  const a = pkg(WS, 'crates/a/src/lib.rs');
  const b = pkg(WS, 'crates/b/src/main.rs');
  assert.deepEqual(targetFlags(WS, a, 'tests/lib.rs'), ['--test', 'integration']);
  assert.deepEqual(targetFlags(WS, a, 'tests/new_hours.rs'), ['--test', 'new_hours']);
  assert.deepEqual(targetFlags(WS, a, 'tests/integration.rs'), ['--test', 'integration_cw']);
  assert.deepEqual(targetFlags(WS, a, 'tests/nested/mod.rs'), ['--tests']);
  assert.deepEqual(targetFlags(WS, a, 'src/civil/tests.rs'), ['--lib']);
  assert.deepEqual(targetFlags(WS, b, 'tests/dbl.rs'), ['--test', 'dbl']);
  assert.deepEqual(targetFlags(WS, b, 'tests/suite/main.rs'), ['--test', 'suite']);
  assert.deepEqual(targetFlags(WS, b, 'src/tests.rs'), ['--bins']);
  assert.equal(registeredName(a.manifest, 'fresh'), 'fresh');
});

test('selectionArgs groups packages first, then deduplicated target flags', () => {
  const args = selectionArgs(WS, ['crates/b/tests/dbl.rs', 'crates/a/tests/new_hours.rs', 'crates/b/tests/dbl.rs', 'nowhere/x.rs']);
  assert.deepEqual(args, ['-p', 'beta@0.1.0', '-p', 'alpha-core@0.1.0', '--test', 'dbl', '--test', 'new_hours']);
});

test('unregisteredTests finds new top-level tests/ files but not helper modules', () => {
  const a = pkg(WS, 'crates/a/src/lib.rs');
  assert.deepEqual(unregisteredTests(WS, a).sort(), ['tests/integration.rs', 'tests/new_hours.rs']);
  assert.deepEqual(unregisteredTests(WS, pkg(WS, 'crates/b/src/main.rs')), []);
  const regs = registrationsForPackages(WS, findPackages(WS));
  assert.equal(regs.length, 1);
  assert.equal(regs[0]?.manifest, 'crates/a/Cargo.toml');
  assert.deepEqual(regs[0]?.targets.map((t) => t.name).sort(), ['integration_cw', 'new_hours']);
});

test('registrationsForFiles only registers what autotests=false would miss', () => {
  const regs = registrationsForFiles(WS, ['crates/a/tests/new_hours.rs', 'crates/a/tests/new_hours.rs', 'crates/a/tests/lib.rs', 'crates/b/tests/dbl.rs']);
  assert.deepEqual(regs, [{ manifest: 'crates/a/Cargo.toml', targets: [{ name: 'new_hours', path: 'tests/new_hours.rs' }] }]);
});

test('a registration block strips back to the exact original text', () => {
  const block = registrationBlock([{ name: 'n', path: 'tests/n.rs' }]);
  assert.match(block, /\[\[test\]\]\nname = "n"\npath = "tests\/n.rs"\n/);
  for (const original of ['[package]\nname = "x"\n', '[package]\nname = "x"', '']) {
    const patched = original + block;
    assert.equal(stripRegistration(patched), original);
    assert.equal(parseManifest(patched).tests.some((t) => t.name === 'n'), true);
  }
  assert.equal(stripRegistration('no block'), 'no block');
});

test('withRegistrations patches for the run and restores afterwards, even on failure', async () => {
  const root = copy(WS);
  const manifest = join(root, 'crates/a/Cargo.toml');
  const before = readFileSync(manifest, 'utf8');
  const regs = registrationsForFiles(root, ['crates/a/tests/new_hours.rs']);
  const seen = await withRegistrations(root, regs, 5_000, () => Promise.resolve(readFileSync(manifest, 'utf8')));
  assert.ok(seen.includes(REG_MARK));
  assert.equal(readFileSync(manifest, 'utf8'), before);
  await assert.rejects(withRegistrations(root, regs, 5_000, () => Promise.reject(new Error('boom'))), /boom/);
  assert.equal(readFileSync(manifest, 'utf8'), before);
  assert.equal(await withRegistrations(root, [], 5_000, () => Promise.resolve(7)), 7);
  rmSync(root, { recursive: true, force: true });
});

test('healRegistrations strips a block that a killed run left behind', () => {
  const root = copy(WS);
  const manifest = join(root, 'crates/a/Cargo.toml');
  const before = readFileSync(manifest, 'utf8');
  writeFileSync(manifest, before + registrationBlock([{ name: 'x', path: 'tests/x.rs' }]));
  healRegistrations(root);
  assert.equal(readFileSync(manifest, 'utf8'), before);
  rmSync(root, { recursive: true, force: true });
});

test('the wrapper registers, runs the command, unregisters and passes the exit code on', async () => {
  const root = copy(WS);
  const manifest = join(root, 'crates/a/Cargo.toml');
  const before = readFileSync(manifest, 'utf8');
  const regs = registrationsForFiles(root, ['crates/a/tests/new_hours.rs']);
  const check = `process.exit(require('fs').readFileSync(${JSON.stringify(manifest)}, 'utf8').includes('name = "new_hours"') ? 3 : 0)`;
  assert.equal(await runWrapped({ root, argv: [process.execPath, '-e', check], regs, timeoutMs: 30_000 }), 3);
  assert.equal(readFileSync(manifest, 'utf8'), before);
  const r = await exec({ argv: wrapperArgv({ root, argv: [process.execPath, '-e', check], regs, timeoutMs: 30_000 }), cwd: root, timeoutMs: 60_000 });
  assert.equal(r.code, 3, r.stderr);
  assert.equal(readFileSync(manifest, 'utf8'), before);
  rmSync(root, { recursive: true, force: true });
});

test('runWrapped restores Cargo.toml on SIGTERM and journals it for restore after SIGKILL', { skip: process.platform === 'win32' }, async () => {
  const root = copy(WS);
  try {
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: root });
    const manifest = join(root, 'crates/a/Cargo.toml');
    const before = readFileSync(manifest, 'utf8');
    const regs = registrationsForFiles(root, ['crates/a/tests/new_hours.rs']);
    const readyFile = join(root, 'ready');
    const hold = [process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(readyFile)}, '1'); setTimeout(() => {}, 30000);`];

    const start = (): ReturnType<typeof spawn> => {
      rmSync(readyFile, { force: true });
      const [program, ...args] = wrapperArgv({ root, argv: hold, regs, timeoutMs: 30_000 });
      return spawn(program!, args, { cwd: root, stdio: 'ignore' });
    };
    const waitReady = async (): Promise<void> => {
      for (let i = 0; i < 200 && !existsSync(readyFile); i++) await new Promise((r) => setTimeout(r, 25));
      assert.ok(existsSync(readyFile));
    };
    const done = (child: ReturnType<typeof spawn>): Promise<void> => new Promise((r) => child.on('close', () => r()));

    const term = start();
    await waitReady();
    assert.ok(readFileSync(manifest, 'utf8').includes(REG_MARK));
    term.kill('SIGTERM');
    await done(term);
    assert.equal(readFileSync(manifest, 'utf8'), before);
    assert.deepEqual(stranded(root), []);

    const killed = start();
    await waitReady();
    killed.kill('SIGKILL');
    await done(killed);
    assert.ok(readFileSync(manifest, 'utf8').includes(REG_MARK));
    assert.deepEqual(stranded(root), ['crates/a/Cargo.toml']);
    assert.deepEqual(restoreStranded(root).files, ['crates/a/Cargo.toml']);
    assert.equal(readFileSync(manifest, 'utf8'), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the wrapper stops a command that runs past its limit and still restores the manifest', async () => {
  const root = copy(WS);
  const manifest = join(root, 'crates/a/Cargo.toml');
  const before = readFileSync(manifest, 'utf8');
  const regs = registrationsForFiles(root, ['crates/a/tests/new_hours.rs']);
  const argv = wrapperArgv({ root, argv: [process.execPath, '-e', 'setTimeout(() => {}, 60000)'], regs, timeoutMs: 500 });
  const r = await exec({ argv, cwd: root, timeoutMs: 30_000 });
  assert.equal(r.timedOut, false);
  assert.notEqual(r.code, 0);
  assert.equal(readFileSync(manifest, 'utf8'), before);
  rmSync(root, { recursive: true, force: true });
});

test('testCommand: plain cargo test, nextest, overrides and the wrapper for autotests=false', () => {
  const plain = copy(WS);
  rmSync(join(plain, 'crates/a/tests/new_hours.rs'));
  rmSync(join(plain, 'crates/a/tests/integration.rs'));
  const full = rustAdapter.testCommand(ctx(plain));
  assert.deepEqual(full.argv, ['cargo', 'test', '--tests']);
  assert.equal(full.cwd, plain);
  assert.equal(full.env?.CARGO_TERM_COLOR, 'never');
  assert.deepEqual(rustAdapter.testCommand(ctx(plain), ['crates/b/tests/dbl.rs']).argv, ['cargo', 'test', '-p', 'beta@0.1.0', '--test', 'dbl']);
  assert.deepEqual(rustAdapter.testCommand(ctx(plain, { test: ['cargo', 'test', '--all-features'] }), ['crates/b/tests/dbl.rs']).argv, [
    'cargo', 'test', '--all-features', '-p', 'beta@0.1.0', '--test', 'dbl',
  ]);
  assert.deepEqual(rustAdapter.testCommand(ctx(SINGLE), ['tests/basic.rs']).argv, ['cargo', 'nextest', 'run', '-p', 'single@0.1.0', '--test', 'basic']);
  assert.deepEqual(rustAdapter.testCommand(ctx(SINGLE)).argv, ['cargo', 'nextest', 'run']);
  assert.deepEqual(rustAdapter.testCommand(ctx(plain, { test: ['make', 'check'] })).argv, ['make', 'check']);
  const wrapped = rustAdapter.testCommand(ctx(WS), ['crates/a/tests/new_hours.rs']);
  assert.equal(wrapped.argv[0], process.execPath);
  assert.match(wrapped.argv[3] ?? '', /runWrapped/);
  assert.match(wrapped.argv[3] ?? '', /"--test","new_hours"/);
  assert.match(rustAdapter.testCommand(ctx(WS)).argv[3] ?? '', /"name":"integration_cw"/);
  rmSync(plain, { recursive: true, force: true });
});

test('synthDiff writes the changed lines with their current text', () => {
  const changed: ChangedLines = new Map([
    ['src/b.rs', [2, 3, 5, 99]],
    ['src/a.rs', [1]],
    ['gone.rs', [1]],
  ]);
  const files: Record<string, string> = { 'src/a.rs': 'one\r\ntwo\r\n', 'src/b.rs': 'l1\nl2\nl3\nl4\nl5' };
  const diff = synthDiff(changed, (f) => files[f]);
  assert.equal(
    diff,
    [
      'diff --git a/src/a.rs b/src/a.rs', '--- a/src/a.rs', '+++ b/src/a.rs', '@@ -0,0 +1,1 @@', '+one',
      'diff --git a/src/b.rs b/src/b.rs', '--- a/src/b.rs', '+++ b/src/b.rs', '@@ -1,0 +2,2 @@', '+l2', '+l3', '@@ -2,0 +5,1 @@', '+l5',
      '',
    ].join('\n'),
  );
  assert.equal(synthDiff(new Map(), () => ''), '');
});

test('mutantsArgs scopes cargo-mutants to the diff and the owning packages, doctests included', () => {
  assert.deepEqual(mutantsArgs('/t/d.diff', '/t', ['a', 'b'], { nextest: false, jobs: 2 }), [
    '--in-diff', '/t/d.diff', '--output', '/t', '--no-shuffle', '--colors', 'never', '--jobs', '2', '--package', 'a', '--package', 'b',
  ]);
  assert.deepEqual(mutantsArgs('/d', '/o', [], { nextest: true, jobs: 1 }).slice(-2), ['--test-tool', 'nextest']);
});

test('parseOutcomes maps statuses, puts span mutants on a changed line, and keeps ids stable', () => {
  const recorded = JSON.parse(readFileSync(join(FIX, 'outcomes-toy.json'), 'utf8')) as Outcomes;
  assert.equal(baselinePassed(recorded), true);
  const changed: ChangedLines = new Map([['crates/a/src/lib.rs', [6]]]);
  const mutants = parseOutcomes(recorded, changed);
  assert.equal(mutants.length, 6);
  assert.ok(mutants.every((m) => m.status === 'survived' && m.line === 6));
  assert.deepEqual(mutants.map((m) => m.id).slice(0, 4), [
    'crates/a/src/lib.rs:6:5:FnValue:0',
    'crates/a/src/lib.rs:6:5:FnValue:1',
    'crates/a/src/lib.rs:6:5:FnValue:-1',
    'crates/a/src/lib.rs:6:10:BinaryOperator:==',
  ]);
  // A whole-body mutant starting on an unchanged line counts on the changed line it covers.
  const body = parseOutcomes(recorded, new Map([['crates/a/src/lib.rs', [9]]]));
  assert.deepEqual(body.map((m) => [m.line, m.replacement]), [
    [9, 'replace clamp -> i32 with 0'],
    [9, 'replace clamp -> i32 with 1'],
    [9, 'replace clamp -> i32 with -1'],
  ]);
});

test('describe gives the mutant in cargo-mutants\' words, so the brief says what was replaced and where', () => {
  const span = { start: { line: 908, column: 19 }, end: { line: 908, column: 20 } };
  assert.equal(
    describe({ name: 'src/bytes_mut.rs:908:19: replace - with + in BytesMut::extend_from_within', file: 'src/bytes_mut.rs', span, replacement: '+' }),
    'replace - with + in BytesMut::extend_from_within',
  );
  assert.equal(describe({ file: 'f.rs', span, replacement: '+' }), undefined);
  const o: Outcomes = { outcomes: [{ scenario: { Mutant: { name: 'f.rs:1:2: replace - with +\n  in f', file: 'f.rs', span, replacement: '+', genre: 'BinaryOperator' } }, summary: 'MissedMutant' }] };
  const [m] = parseOutcomes(o, new Map([['f.rs', [908]]]));
  // The id keeps the bare replacement, so plans written before this change still match.
  assert.equal(m?.id, 'f.rs:908:19:BinaryOperator:+');
  assert.equal(m?.replacement, 'replace - with + in f');
});

test('parseOutcomes covers every status, odd genres and duplicate ids', () => {
  const mk = (summary: string, genre: string | Record<string, unknown>, replacement = 'x') => ({
    scenario: { Mutant: { file: 'f.rs', span: { start: { line: 1, column: 2 }, end: { line: 1, column: 9 } }, replacement, genre } },
    summary,
  });
  const o: Outcomes = {
    outcomes: [
      { scenario: 'Baseline', summary: 'Success' },
      mk('CaughtMutant', 'BinaryOperator'),
      mk('CaughtMutant', 'BinaryOperator'),
      mk('Timeout', 'UnaryOperator', 'multi\n    line'),
      mk('Unviable', { StructField: {} }),
      mk('Failure', 'MatchArm'),
    ],
  };
  const ms = parseOutcomes(o, new Map([['f.rs', [1]]]));
  assert.deepEqual(ms.map((m) => m.status), ['killed', 'killed', 'timeout', 'error', 'error']);
  assert.deepEqual(ms.map((m) => m.id), ['f.rs:1:2:BinaryOperator:x', 'f.rs:1:2:BinaryOperator:x#2', 'f.rs:1:2:UnaryOperator:multi line', 'f.rs:1:2:StructField:x', 'f.rs:1:2:MatchArm:x']);
  assert.equal(parseOutcomes(o, new Map()).length, 0);
  assert.equal(baselinePassed({ outcomes: [{ scenario: 'Baseline', summary: 'Failure' }] }), false);
  assert.equal(baselinePassed({}), true);
});

test('mutate runs the mutation command on the diff with temporary registration, and cleans up', async () => {
  const root = copy(WS);
  const manifest = join(root, 'crates/a/Cargo.toml');
  const before = readFileSync(manifest, 'utf8');
  const report = join(root, '..', `${NAMEOF(root)}-report.json`);
  process.env.CW_FAKE_REPORT = report;
  process.env.CW_FAKE_MANIFEST = manifest;
  process.env.CW_FAKE_OUTCOMES = join(FIX, 'outcomes-toy.json');
  process.env.CW_FAKE_EXIT = '2';
  const fake = [process.execPath, join(FIX, 'fake-cargo-mutants.mjs')];
  const changed: ChangedLines = new Map([['crates/a/src/civil/time.rs', [2]], ['crates/a/src/lib.rs', [6]], ['README.md', [1]]]);
  const run = await rustAdapter.mutate(ctx(root, { mutate: fake }), changed);
  const seen = JSON.parse(readFileSync(report, 'utf8')) as { args: string[]; cwd: string; tmp: string; diff: string; manifest: string };
  assert.equal(run.tool, 'cargo-mutants');
  assert.deepEqual(seen.args.slice(seen.args.indexOf('--package'), seen.args.indexOf('--package') + 2), ['--package', 'alpha-core']);
  assert.match(seen.diff, /\+\+\+ b\/crates\/a\/src\/civil\/time\.rs\n@@ -1,0 \+2,1 @@\n\+ {4}x % 24\n/);
  assert.ok(seen.manifest.includes('name = "new_hours"'));
  assert.equal(readFileSync(manifest, 'utf8'), before);
  assert.equal(existsSync(join(root, 'Cargo.lock')), false);
  assert.ok(seen.tmp.startsWith(tmpdir()) && seen.args.includes(seen.tmp));
  assert.equal(existsSync(seen.tmp), false);
  assert.equal(run.mutants.length, 6);
  for (const k of ['CW_FAKE_REPORT', 'CW_FAKE_MANIFEST', 'CW_FAKE_OUTCOMES', 'CW_FAKE_EXIT']) delete process.env[k];
  rmSync(report, { force: true });
  rmSync(root, { recursive: true, force: true });
});

test('mutate fails clearly when cargo-mutants leaves no outcomes or the baseline fails', async () => {
  const root = copy(SINGLE);
  const fake = [process.execPath, join(FIX, 'fake-cargo-mutants.mjs')];
  const changed: ChangedLines = new Map([['src/lib.rs', [2]]]);
  const report = join(root, '..', `${NAMEOF(root)}-report.json`);
  process.env.CW_FAKE_REPORT = report;
  process.env.CW_FAKE_EXIT = '1';
  await assert.rejects(rustAdapter.mutate(ctx(root, { mutate: fake }), changed), /cargo-mutants failed \(exit 1\)/);
  process.env.CW_FAKE_EXIT = '0';
  assert.deepEqual((await rustAdapter.mutate(ctx(root, { mutate: fake }), changed)).mutants, []);
  const failed = join(root, '..', `${NAMEOF(root)}-baseline.json`);
  writeFileSync(failed, JSON.stringify({ outcomes: [{ scenario: 'Baseline', summary: 'Failure' }] }));
  process.env.CW_FAKE_OUTCOMES = failed;
  process.env.CW_FAKE_EXIT = '4';
  await assert.rejects(rustAdapter.mutate(ctx(root, { mutate: fake }), changed), /fail on the unmutated tree/);
  assert.deepEqual(await rustAdapter.mutate(ctx(root, { mutate: fake }), new Map([['README.md', [1]]])), { tool: 'cargo-mutants', ms: 0, mutants: [] });
  for (const k of ['CW_FAKE_REPORT', 'CW_FAKE_OUTCOMES', 'CW_FAKE_EXIT']) delete process.env[k];
  rmSync(report, { force: true });
  rmSync(failed, { force: true });
  rmSync(root, { recursive: true, force: true });
});

test('withUnfinished adds listed mutants without an outcome as errors, with the usual ids', () => {
  const recorded = JSON.parse(readFileSync(join(FIX, 'outcomes-toy.json'), 'utf8')) as Outcomes;
  const listed = JSON.parse(readFileSync(join(FIX, 'mutants-toy.json'), 'utf8')) as Parameters<typeof withUnfinished>[1];
  const changed: ChangedLines = new Map([['crates/a/src/lib.rs', [6]]]);
  const all = withUnfinished(recorded, listed);
  assert.equal(all.unfinished, 2);
  const ms = parseOutcomes(all.outcomes, changed);
  assert.equal(ms.length, 8);
  assert.deepEqual(ms.filter((m) => m.status === 'error').map((m) => [m.id, m.replacement]), [
    ['crates/a/src/lib.rs:6:10:BinaryOperator:>=', 'replace < with >= in clamp'],
    ['crates/a/src/lib.rs:6:10:BinaryOperator:!=', 'replace < with != in clamp'],
  ]);
  // A finished run adds nothing; a run that finished none leaves every listed mutant an error.
  assert.equal(withUnfinished(recorded, listed.slice(0, 6)).unfinished, 0);
  const none = withUnfinished({ outcomes: [{ scenario: 'Baseline', summary: 'Success' }] }, listed);
  assert.equal(none.unfinished, 8);
  assert.ok(parseOutcomes(none.outcomes, changed).every((m) => m.status === 'error'));
  // Two listed copies of one mutant need two outcomes.
  const twice = withUnfinished({ outcomes: [{ scenario: { Mutant: listed[0] as RawMutant }, summary: 'CaughtMutant' }] }, [listed[0] as RawMutant, listed[0] as RawMutant]);
  assert.equal(twice.unfinished, 1);
  assert.deepEqual(readListed(join(FIX, 'no-such-dir')), []);
});

test('mutate reports mutants a timed-out or stopped cargo-mutants never finished as errors', async () => {
  const root = copy(WS);
  const report = join(root, '..', `${NAMEOF(root)}-report.json`);
  const partial = join(root, '..', `${NAMEOF(root)}-partial.json`);
  const recorded = JSON.parse(readFileSync(join(FIX, 'outcomes-toy.json'), 'utf8')) as Outcomes;
  writeFileSync(partial, JSON.stringify({ outcomes: (recorded.outcomes ?? []).slice(0, 4) }));
  process.env.CW_FAKE_REPORT = report;
  process.env.CW_FAKE_OUTCOMES = partial;
  process.env.CW_FAKE_LISTED = join(FIX, 'mutants-toy.json');
  process.env.CW_FAKE_EXIT = '2';
  const fake = [process.execPath, join(FIX, 'fake-cargo-mutants.mjs')];
  const changed: ChangedLines = new Map([['crates/a/src/lib.rs', [6]]]);
  const logs: string[] = [];
  try {
    const stopped = await rustAdapter.mutate({ ...ctx(root, { mutate: fake }), log: (m) => logs.push(m) }, changed);
    assert.equal(stopped.mutants.length, 8);
    assert.equal(stopped.mutants.filter((m) => m.status === 'survived').length, 3);
    assert.equal(stopped.mutants.filter((m) => m.status === 'error').length, 5);
    assert.match(logs.join('\n'), /5 of the 8 mutants cargo-mutants listed have no outcome \(it stopped early, exit 2\); they count as errors/);

    process.env.CW_FAKE_HANG = '1';
    logs.length = 0;
    const late = await rustAdapter.mutate({ ...ctx(root, { mutate: fake }), timeoutMs: 1500, log: (m) => logs.push(m) }, changed);
    assert.equal(late.mutants.filter((m) => m.status === 'error').length, 5);
    assert.match(logs.join('\n'), /hit the 1500 ms limit[\s\S]*5 of the 8 mutants cargo-mutants listed have no outcome \(timed out\)/);
  } finally {
    for (const k of ['CW_FAKE_REPORT', 'CW_FAKE_OUTCOMES', 'CW_FAKE_LISTED', 'CW_FAKE_EXIT', 'CW_FAKE_HANG']) delete process.env[k];
    for (const f of [report, partial, root]) rmSync(f, { recursive: true, force: true });
  }
});

test('buildError spots code that never compiled, including doctests that only failed to compile', () => {
  const r = (stdout: string, stderr = '') => ({ code: 101, stdout, stderr, timedOut: false, ms: 1 });
  assert.equal(buildError(r('', 'error[E0425]: cannot find value `x`\nerror: could not compile `a` (lib test) due to 1 previous error')), true);
  assert.equal(buildError(r('', 'error: failed to run custom build command for `a v0.1.0 (/src/a)`')), true);
  const doc = (body: string) => `failures:\n\n---- src/lib.rs - add (line 3) stdout ----\n${body}\n\nfailures:\n    src/lib.rs - add (line 3)\n`;
  const noCompile = 'error[E0425]: cannot find function `add2` in crate `a`\nerror: aborting due to 1 previous error\n\nCouldn\'t compile the test.';
  assert.equal(buildError(r(doc(noCompile), 'error: doctest failed, to rerun pass `--doc`')), true);
  // A doctest that ran and failed is a catch, also beside one that didn't compile.
  const ran = 'Test executable failed (exit status: 101).\n\nstderr:\nthread \'main\' panicked at src/lib.rs:5:1:\nassertion failed';
  assert.equal(buildError(r(doc(ran))), false);
  assert.equal(buildError(r(`${doc(noCompile)}\n---- src/lib.rs - sub (line 9) stdout ----\n${ran}\n`)), false);
  assert.equal(buildError(r('---- tests::t stdout ----\nthread \'tests::t\' panicked\n', 'error: test failed, to rerun pass `--lib`')), false);
});

function NAMEOF(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

test('testGuide names the file, the crate, the frameworks and how to run it', () => {
  const guide = rustAdapter.testGuide(WS, ['crates/a/src/civil/time.rs', 'crates/b/src/main.rs', 'stray.rs']);
  assert.match(guide, /crates\/a\/tests\/civil_time_tests\.rs/);
  assert.match(guide, /use alpha::\.\.\.;/);
  assert.match(guide, /rstest/);
  assert.match(guide, /insta/);
  assert.match(guide, /autotests = false/);
  assert.match(guide, /runTestFiles/);
  assert.match(guide, /`cargo test -p beta(@[\d.]+)? --test beta_tests`/);
  assert.match(guide, /No Cargo package owns: stray\.rs/);
  assert.match(rustAdapter.testGuide(SINGLE, ['src/lib.rs']), /`cargo nextest run -p single@0\.1\.0 --test single_tests`/);
});

test('moduleSlug and agentRunCommand', () => {
  const a = pkg(WS, 'crates/a/src/lib.rs');
  assert.equal(moduleSlug(a, 'crates/a/src/civil/time.rs'), 'civil_time');
  assert.equal(moduleSlug(a, 'crates/a/src/civil/mod.rs'), 'civil');
  assert.equal(moduleSlug(a, 'crates/a/src/lib.rs'), 'alpha');
  const cmd = agentRunCommand(WS, 'crates/a/tests/x.rs');
  assert.ok(cmd.startsWith(`${process.execPath} --input-type=module -e '`));
  assert.ok(cmd.endsWith(" -- crates/a/tests/x.rs"));
});

test('detect needs a Cargo.toml with a package or workspace at the root', () => {
  assert.equal(rustAdapter.detect(WS), true);
  assert.equal(rustAdapter.detect(SINGLE), true);
  assert.equal(rustAdapter.detect(join(WS, 'crates/a/src')), false);
  assert.equal(rustAdapter.lang, 'rust');
  assert.equal(rustAdapter.owns('x.rs'), true);
  assert.equal(rustAdapter.isTestFile('tests/x.rs'), true);
});

test('tools lists cargo and cargo-mutants, plus nextest when the project uses it', async () => {
  const names = (await rustAdapter.tools(ctx(WS))).map((t) => t.name);
  assert.deepEqual(names, ['cargo', 'cargo-mutants']);
  const single = await rustAdapter.tools(ctx(SINGLE));
  assert.deepEqual(single.map((t) => t.name), ['cargo', 'cargo-mutants', 'cargo-nextest']);
  assert.ok(single.every((t) => t.install.length > 0 && typeof t.present === 'boolean'));
});

test('pkgSpec names the version, so -p stays unambiguous when the lock holds another copy of the crate', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cw-rs-spec-'));
  try {
    writeFileSync(join(dir, 'Cargo.toml'), '[workspace]\nmembers = ["m"]\n[workspace.package]\nversion = "2.3.4"\n');
    const inherit = { dir: 'm', manifest: parseManifest('[package]\nname = "m"\nversion.workspace = true\n') };
    assert.equal(pkgSpec(dir, inherit), 'm@2.3.4');
    const inline = { dir: 'm', manifest: parseManifest('[package]\nname = "m"\nversion = { workspace = true }\n') };
    assert.equal(pkgSpec(dir, inline), 'm@2.3.4');
    assert.equal(pkgSpec(dir, { dir: '', manifest: parseManifest('[package]\nname = "itertools"\nversion = "0.15.0"\n') }), 'itertools@0.15.0');
    assert.equal(pkgSpec(dir, { dir: '', manifest: parseManifest('[package]\nname = "bare"\n') }), 'bare');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('commandError picks out cargo refusing the command, not a failing or non-compiling test', () => {
  const r = (stderr: string, code = 101) => ({ code, stdout: '', stderr, timedOut: false, ms: 1 });
  assert.equal(commandError(r('error: specification `itertools` is ambiguous\nhelp: re-run')), 'error: specification `itertools` is ambiguous');
  assert.equal(commandError(r('error: no test target named `x` in default-run packages')), 'error: no test target named `x` in default-run packages');
  assert.equal(commandError(r('error[E0425]: cannot find value `x`\nerror: could not compile `a`')), undefined);
  assert.equal(commandError(r('test t ... FAILED\nerror: test failed, to rerun pass `--test t`')), undefined);
  assert.equal(commandError(r('error: specification `x` is ambiguous', 0)), undefined);
});
