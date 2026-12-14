import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AdapterContext } from '../src/types.js';
import {
  cosmicRayArgv,
  crConfig,
  crStatus,
  crTestCommand,
  findPython,
  findTestFiles,
  importPath,
  inAnnotation,
  isPythonTestFile,
  isSrcLayout,
  mutantTestArgv,
  mutantTimeoutSecs,
  parseCosmicRayDump,
  parseSpans,
  parseWorkResult,
  pythonAdapter,
  pytestArgv,
  selectMutants,
  shlexJoin,
  suggestTestPath,
  testEnv,
  testStyle,
  venvDir,
  which,
} from '../src/adapters/python.js';

const FIX = fileURLToPath(new URL('../../test/fixtures/python/', import.meta.url));
const SRC = join(FIX, 'proj-src');
const FLAT = join(FIX, 'proj-flat');
const fixture = (name: string): string => readFileSync(join(FIX, name), 'utf8');
const POSIX = process.platform !== 'win32';

function ctx(root: string, extra: Partial<AdapterContext> = {}): AdapterContext & { logs: string[] } {
  const logs: string[] = [];
  return { root, timeoutMs: 60_000, overrides: {}, log: (m) => logs.push(m), logs, ...extra };
}

function tmp(): string {
  return mkdtempSync(join(tmpdir(), 'cw-py-test-'));
}

/** A project with a .venv whose python and cosmic-ray are shell scripts. */
function fakeVenv(root: string, python: string, cosmicRay = 'exit 0'): void {
  mkdirSync(join(root, '.venv', 'bin'), { recursive: true });
  writeFileSync(join(root, '.venv', 'pyvenv.cfg'), 'home = /usr/bin\n');
  for (const [name, body] of [['python', python], ['cosmic-ray', cosmicRay]] as const) {
    const p = join(root, '.venv', 'bin', name);
    writeFileSync(p, `#!/bin/sh\n${body}\n`);
    chmodSync(p, 0o755);
  }
}

test('isTestFile follows pytest conventions', () => {
  for (const f of ['tests/test_a.py', 'test_a.py', 'pkg/a_test.py', 'conftest.py', 'pkg/tests/helpers.py', 'test/util.py', 'app/tests.py']) {
    assert.equal(pythonAdapter.isTestFile(f), true, f);
  }
  for (const f of ['src/pkg/core.py', 'src/pkg/testing.py', 'src/pkg/contest.py', 'tests/data.json', 'src/latest/x.py']) {
    assert.equal(isPythonTestFile(f), false, f);
  }
  assert.equal(pythonAdapter.owns('src/a.py'), true);
  assert.equal(pythonAdapter.owns('tests/test_a.py'), true);
  assert.equal(pythonAdapter.owns('src/a.pyc'), false);
  assert.equal(pythonAdapter.owns('a.ts'), false);
});

test('importPath drops src/ and __init__', () => {
  assert.equal(importPath('src/pkg/sub/mod.py', true), 'pkg.sub.mod');
  assert.equal(importPath('src/pkg/__init__.py', true), 'pkg');
  assert.equal(importPath('mylib/calc.py', false), 'mylib.calc');
  assert.equal(importPath('src/x.py', false), 'src.x');
});

test('shlexJoin quotes what shlex.split would break', () => {
  assert.equal(shlexJoin(['python', '-m', 'pytest', 'a/b.py']), 'python -m pytest a/b.py');
  assert.equal(shlexJoin(['echo', 'a b', "it's"]), `echo 'a b' 'it'"'"'s'`);
  assert.equal(shlexJoin(['-k', 'not slow']), "-k 'not slow'");
});

test('crConfig is a cosmic-ray config for one module', () => {
  const t = crConfig('src/a "q".py', 'python -m pytest');
  assert.match(t, /^\[cosmic-ray\]$/m);
  assert.match(t, /^module-path = "src\/a \\"q\\"\.py"$/m);
  assert.match(t, /^test-command = "python -m pytest"$/m);
  assert.match(t, /^\[cosmic-ray\.distributor\]\nname = "local"$/m);
});

test('mutantTimeoutSecs: 10x baseline, at least 60s, capped by the limit', () => {
  assert.equal(mutantTimeoutSecs(1000, 600_000), 60);
  assert.equal(mutantTimeoutSecs(30_000, 600_000), 300);
  assert.equal(mutantTimeoutSecs(30_000, 120_000), 120);
  assert.equal(mutantTimeoutSecs(10, 500), 1);
});

test('parseCosmicRayDump reads a recorded session and leaves out skipped mutants', () => {
  const ms = parseCosmicRayDump(fixture('dump-exceptions.jsonl'));
  assert.equal(ms.length, 14);
  assert.equal(new Set(ms.map((m) => m.id)).size, ms.length);
  const counts: Record<string, number> = {};
  for (const m of ms) counts[m.status] = (counts[m.status] ?? 0) + 1;
  assert.deepEqual(counts, { killed: 6, survived: 8 });
  const add = ms.find((m) => m.id === 'src/click/exceptions.py:231:42:core/ReplaceBinaryOperator_BitOr_Add');
  assert.ok(add);
  assert.equal(add.line, 231);
  assert.equal(add.col, 42);
  assert.equal(add.status, 'survived');
  assert.equal(add.replacement, 'possibilities: cabc.Iterable[str] + None = None,');
  const not = ms.find((m) => m.id === 'src/click/exceptions.py:240:11:core/AddNot');
  assert.equal(not?.status, 'killed');
  assert.equal(not?.replacement, 'if not possibilities:');
});

test('parseCosmicRayDump: pending mutants are errors, ids are per spot, junk is skipped', () => {
  const row = (op: string, occ: number, res: unknown): string =>
    JSON.stringify([{ job_id: 'x', mutations: [{ module_path: './src\\a.py', operator_name: op, occurrence: occ, start_pos: [3, 4], end_pos: [3, 5] }] }, res]);
  const text = ['garbage', '{"not": "a row"}', '[broken', row('core/NumberReplacer', 7, null), row('core/NumberReplacer', 6, null), ''].join('\n');
  const ms = parseCosmicRayDump(text);
  assert.deepEqual(
    ms.map((m) => [m.id, m.file, m.status, m.occurrence]),
    [
      ['src/a.py:3:4:core/NumberReplacer', 'src/a.py', 'error', 6],
      ['src/a.py:3:4:core/NumberReplacer#1', 'src/a.py', 'error', 7],
    ],
  );
});

test('crStatus maps cosmic-ray outcomes', () => {
  const r = (worker: string, outcome: string | null, output: string | null = ''): Parameters<typeof crStatus>[0] => ({ worker_outcome: worker, test_outcome: outcome, output, diff: null });
  assert.equal(crStatus(null), 'error');
  assert.equal(crStatus(r('normal', 'killed')), 'killed');
  assert.equal(crStatus(r('normal', 'killed', 'timeout')), 'timeout');
  assert.equal(crStatus(r('normal', 'survived')), 'survived');
  assert.equal(crStatus(r('normal', 'incompetent')), 'error');
  assert.equal(crStatus(r('exception', 'incompetent')), 'error');
  assert.equal(crStatus(r('no-test', null)), 'error');
  assert.equal(crStatus(r('abnormal', null)), 'error');
});

test('parseWorkResult reads recorded mutate-and-test output', () => {
  const killed = parseWorkResult(fixture('mutate-and-test-killed.json'));
  assert.equal(crStatus(killed ?? null), 'killed');
  const survived = parseWorkResult(`some noise\n${fixture('mutate-and-test-survived.json')}`);
  assert.equal(crStatus(survived ?? null), 'survived');
  assert.equal(parseWorkResult(''), undefined);
  assert.equal(parseWorkResult('{nope'), undefined);
});

test('selectMutants keeps changed lines outside deferred annotations', () => {
  const all = parseCosmicRayDump(fixture('init-dump-exceptions.jsonl'));
  assert.equal(all.length, 8);
  const spans = parseSpans(fixture('spans-exceptions.json'));
  const changed = new Map([['src/click/exceptions.py', [231, 240]]]);
  const kept = selectMutants(all, changed, spans);
  assert.deepEqual(kept.map((m) => m.id), ['src/click/exceptions.py:240:11:core/AddNot']);
  assert.equal(selectMutants(all, changed, {}).length, 8);
  assert.equal(selectMutants(all, new Map([['src/click/exceptions.py', [240]]]), {}).length, 1);
});

test('inAnnotation is start-inclusive and end-exclusive', () => {
  const m = { id: '', file: 'a.py', line: 2, col: 5, occurrence: 0, mutator: 'x', status: 'error' as const };
  const at = (sl: number, sc: number, el: number, ec: number): boolean => inAnnotation(m, { 'a.py': [[sl, sc, el, ec]] });
  assert.equal(at(2, 5, 2, 9), true);
  assert.equal(at(2, 0, 2, 5), false);
  assert.equal(at(1, 9, 3, 0), true);
  assert.equal(at(2, 6, 2, 9), false);
  assert.equal(inAnnotation({ ...m, file: 'b.py' }, { 'a.py': [[1, 0, 9, 0]] }), false);
});

test('parseSpans tolerates bad output', () => {
  assert.deepEqual(parseSpans('not json'), {});
  assert.deepEqual(parseSpans('null'), {});
  assert.deepEqual(parseSpans('{"a.py": [[1, 2, 3, 4]]}\n'), { 'a.py': [[1, 2, 3, 4]] });
});

test('findPython prefers the project .venv, then falls back to PATH', { skip: !POSIX }, () => {
  const root = tmp();
  try {
    if (!process.env.VIRTUAL_ENV) {
      assert.equal(venvDir(root), undefined);
      assert.equal(findPython(root), 'python3');
    }
    fakeVenv(root, 'exit 0');
    assert.equal(venvDir(root), join(root, '.venv'));
    assert.equal(findPython(root), join(root, '.venv', 'bin', 'python'));
    assert.deepEqual(cosmicRayArgv(root), [join(root, '.venv', 'bin', 'cosmic-ray')]);
    assert.deepEqual(cosmicRayArgv(root, ['uv', 'run', 'cosmic-ray']), ['uv', 'run', 'cosmic-ray']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('cosmicRayArgv and which search PATH', { skip: !POSIX }, () => {
  const dir = tmp();
  try {
    writeFileSync(join(dir, 'cosmic-ray'), '#!/bin/sh\n');
    const path = ['', join(dir, 'missing'), dir].join(delimiter);
    assert.equal(which('cosmic-ray', path), join(dir, 'cosmic-ray'));
    assert.equal(which('nope-not-here', path), undefined);
    assert.deepEqual(cosmicRayArgv(FLAT, undefined, path), [join(dir, 'cosmic-ray')]);
    assert.deepEqual(cosmicRayArgv(FLAT, undefined, join(dir, 'missing')), ['cosmic-ray']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('src layout puts src/ on PYTHONPATH; flat layout does not', () => {
  assert.equal(isSrcLayout(SRC), true);
  assert.equal(isSrcLayout(FLAT), false);
  assert.deepEqual(testEnv(SRC, undefined), { PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: join(SRC, 'src') });
  assert.deepEqual(testEnv(SRC, '/x'), { PYTHONDONTWRITEBYTECODE: '1', PYTHONPATH: `${join(SRC, 'src')}${delimiter}/x` });
  assert.deepEqual(testEnv(FLAT, '/x'), { PYTHONDONTWRITEBYTECODE: '1' });
});

test('testCommand runs pytest without its cache, for all tests or given files', () => {
  const py = findPython(SRC);
  const all = pythonAdapter.testCommand(ctx(SRC));
  assert.deepEqual(all.argv, [py, '-m', 'pytest', '-q', '-p', 'no:cacheprovider']);
  assert.equal(all.cwd, SRC);
  assert.equal(all.timeoutMs, 60_000);
  assert.equal(all.env?.PYTHONPATH?.split(delimiter)[0], join(SRC, 'src'));
  const some = pythonAdapter.testCommand(ctx(SRC), ['tests/test_new.py']);
  assert.deepEqual(some.argv, [...pytestArgv(py), 'tests/test_new.py']);
  const o = pythonAdapter.testCommand(ctx(FLAT, { overrides: { test: ['tox', '-e', 'py'] } }), ['test/test_x.py']);
  assert.deepEqual(o.argv, ['tox', '-e', 'py', 'test/test_x.py']);
  assert.deepEqual(o.env, { PYTHONDONTWRITEBYTECODE: '1' });
});

test('per-mutant command stops at the first failure and carries PYTHONPATH itself', () => {
  const argv = mutantTestArgv(ctx(FLAT));
  assert.deepEqual(argv.slice(1), ['-m', 'pytest', '-q', '-p', 'no:cacheprovider', '-x', '--tb=no', '-p', 'no:randomly']);
  assert.deepEqual(mutantTestArgv(ctx(FLAT, { overrides: { test: ['make', 'test'] } })), ['make', 'test']);
  assert.equal(crTestCommand(['py', '-m', 'pytest'], { PYTHONPATH: '/r/src' }, false), 'env PYTHONPATH=/r/src py -m pytest');
  assert.equal(crTestCommand(['py', '-m', 'pytest'], { PYTHONPATH: '/r/src' }, true), 'py -m pytest');
  assert.equal(crTestCommand(['py', '-k', 'not slow'], {}, false), "py -k 'not slow'");
});

test('detect needs Python project files', () => {
  assert.equal(pythonAdapter.detect(SRC), true);
  assert.equal(pythonAdapter.detect(FLAT), true);
  const root = tmp();
  try {
    assert.equal(pythonAdapter.detect(root), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  assert.equal(pythonAdapter.lang, 'python');
  assert.equal(pythonAdapter.mutationTool, 'cosmic-ray');
});

test('findTestFiles and testStyle read the existing suite', () => {
  assert.deepEqual(findTestFiles(SRC), ['tests/sub/test_helpers.py', 'tests/test_core.py']);
  assert.deepEqual(findTestFiles(FLAT), ['test/test_calc.py']);
  assert.equal(testStyle([readFileSync(join(SRC, 'tests/test_core.py'), 'utf8')]), 'pytest');
  assert.equal(testStyle([readFileSync(join(FLAT, 'test/test_calc.py'), 'utf8')]), 'unittest');
  assert.equal(testStyle(['x = 1']), 'none');
  assert.equal(testStyle([]), 'none');
});

test('suggestTestPath avoids taken names and mirrors packages', () => {
  const src = findTestFiles(SRC);
  assert.equal(suggestTestPath('src/pkg/core.py', src, true), 'tests/test_core_<topic>.py');
  assert.equal(suggestTestPath('src/pkg/sub/util.py', src, true), 'tests/sub/test_util.py');
  assert.equal(suggestTestPath('src/pkg/__init__.py', src, true), 'tests/test_pkg.py');
  const flat = findTestFiles(FLAT);
  assert.equal(suggestTestPath('mylib/calc.py', flat, false), 'test/test_calc_<topic>.py');
  assert.equal(suggestTestPath('mylib/__init__.py', flat, false), 'test/test_mylib.py');
  assert.equal(suggestTestPath('top.py', [], false), 'tests/test_top.py');
  assert.equal(suggestTestPath('top.py', ['top_test.py'], false), 'test_top_<topic>.py');
});

test('testGuide names placement, style, imports and how to run one file', () => {
  const g = pythonAdapter.testGuide(SRC, ['src/pkg/core.py', 'src/pkg/sub/util.py']);
  assert.match(g, /pytest: plain `def test_/);
  assert.match(g, /src\/pkg\/core\.py: `import pkg\.core`, new tests in tests\/test_core_<topic>\.py/);
  assert.match(g, /src\/pkg\/sub\/util\.py: `import pkg\.sub\.util`, new tests in tests\/sub\/test_util\.py/);
  assert.match(g, /without the src\/ prefix/);
  assert.match(g, /PYTHONPATH=src .* -m pytest -q -p no:cacheprovider <test file>/);
  assert.match(g, /Only add new test files/);
  const f = pythonAdapter.testGuide(FLAT, ['mylib/calc.py']);
  assert.match(f, /unittest\.TestCase/);
  assert.doesNotMatch(f, /PYTHONPATH/);
  const root = tmp();
  try {
    assert.match(pythonAdapter.testGuide(root, ['a.py']), /No existing tests[\s\S]*create tests\//);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('testGuide shows the .venv python by its project path', { skip: !POSIX }, () => {
  const root = tmp();
  try {
    fakeVenv(root, 'exit 0');
    assert.match(pythonAdapter.testGuide(root, ['a.py']), /: \.venv\/bin\/python -m pytest/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('tools reports what is missing, with install hints', async () => {
  const c = ctx(FLAT, { overrides: { mutate: ['/nonexistent/cosmic-ray'] } });
  const t = await pythonAdapter.tools(c);
  assert.deepEqual(t.map((x) => x.name.split(' ')[0]), ['python', 'pytest', 'cosmic-ray']);
  const cr = t.find((x) => x.name === 'cosmic-ray');
  assert.equal(cr?.present, false);
  assert.match(cr?.install ?? '', /pipx install cosmic-ray/);
  for (const x of t) assert.ok(x.install.length > 0);
});

test('mutate with nothing changed runs nothing', async () => {
  const run = await pythonAdapter.mutate(ctx(FLAT), new Map([['mylib/calc.py', []], ['gone.py', [1]]]));
  assert.deepEqual(run, { tool: 'cosmic-ray', ms: 0, mutants: [] });
});

/**
 * A project whose .venv holds stand-ins: python passes the suite and prints recorded
 * annotation spans; cosmic-ray replays a recorded dump and mutate-and-test results.
 */
function fakeProject(spans: string, mutateAndTest: string): { root: string; file: string; original: string } {
  const root = tmp();
  mkdirSync(join(root, 'src', 'click'), { recursive: true });
  const file = join(root, 'src', 'click', 'exceptions.py');
  const original = Array.from({ length: 270 }, (_, i) => `x${i} = ${i}`).join('\n');
  writeFileSync(file, original);
  writeFileSync(join(root, 'pyproject.toml'), '[project]\nname = "click"\n');
  writeFileSync(join(root, 'spans.json'), spans);
  const python = 'case "$1" in -I) cat spans.json ;; esac; exit 0';
  const cosmicRay = [
    'case "$1" in',
    '  --version) echo "cosmic-ray, version 8.9.0" ;;',
    '  init) : > "$3" ;;',
    `  dump) cat '${join(FIX, 'init-dump-exceptions.jsonl')}' ;;`,
    `  mutate-and-test) ${mutateAndTest} ;;`,
    'esac',
  ].join('\n');
  fakeVenv(root, python, cosmicRay);
  return { root, file, original };
}

test('mutate runs each selected mutant once and restores the source', { skip: !POSIX }, async () => {
  const killed = join(FIX, 'mutate-and-test-killed.json');
  const { root, file, original } = fakeProject(fixture('spans-exceptions.json'), `echo MUTATED >> "$2"; echo "$3 $5" >> calls.log; cat '${killed}'`);
  try {
    const c = ctx(root);
    const run = await pythonAdapter.mutate(c, new Map([['src/click/exceptions.py', [231, 240]]]));
    assert.equal(run.tool, 'cosmic-ray 8.9.0');
    assert.deepEqual(
      run.mutants.map((m) => [m.id, m.status]),
      [['src/click/exceptions.py:240:11:core/AddNot', 'killed']],
    );
    assert.equal(readFileSync(file, 'utf8'), original);
    const calls = readFileSync(join(root, 'calls.log'), 'utf8').trim();
    assert.match(calls, /^core\/AddNot env PYTHONPATH=\S+src \S+python -m pytest -q -p no:cacheprovider -x --tb=no -p no:randomly$/);
    assert.ok(c.logs.some((l) => l.includes('1 mutants on changed lines')));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('mutate: a hung mutant is a timeout, a broken one an error', { skip: !POSIX }, async () => {
  const survived = join(FIX, 'mutate-and-test-survived.json');
  const behave = `case "$3" in *BitOr_Add) echo MUTATED >> "$2"; sleep 30 ;; *BitOr_Mul) exit 3 ;; *) cat '${survived}' ;; esac`;
  const { root, file, original } = fakeProject('{}', behave);
  try {
    const run = await pythonAdapter.mutate(ctx(root, { timeoutMs: 1500 }), new Map([['src/click/exceptions.py', [231]]]));
    const by = new Map(run.mutants.map((m) => [m.mutator, m.status]));
    assert.equal(run.mutants.length, 7);
    assert.equal(by.get('core/ReplaceBinaryOperator_BitOr_Add'), 'timeout');
    assert.equal(by.get('core/ReplaceBinaryOperator_BitOr_Mul'), 'error');
    assert.equal(by.get('core/ReplaceBinaryOperator_BitOr_Sub'), undefined);
    assert.equal(by.get('core/ReplaceBinaryOperator_BitOr_BitAnd'), 'survived');
    assert.equal(readFileSync(file, 'utf8'), original);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('mutate refuses to judge mutants when the clean suite fails', { skip: !POSIX }, async () => {
  const { root, file, original } = fakeProject('{}', 'exit 0');
  try {
    writeFileSync(join(root, '.venv', 'bin', 'python'), '#!/bin/sh\necho "1 failed"\nexit 1\n');
    await assert.rejects(pythonAdapter.mutate(ctx(root), new Map([['src/click/exceptions.py', [240]]])), /test suite fails before any mutation[\s\S]*1 failed/);
    assert.equal(readFileSync(file, 'utf8'), original);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
