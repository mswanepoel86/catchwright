import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildError,
  byModule,
  describeTests,
  filesPlan,
  goAdapter,
  goDuration,
  gremlinsCandidates,
  isGoSource,
  isGoTestFile,
  mapStatus,
  moduleDirOf,
  newTestName,
  modulePath,
  parseReport,
  pkgArg,
  runFilter,
  selectMutations,
  suitePlan,
  supportsNeededFlags,
  testNames,
  toMutants,
  workspaceDirs,
} from '../src/adapters/go.js';
import type { Found } from '../src/adapters/go.js';
import type { AdapterContext, ChangedLines } from '../src/types.js';

const FIX = fileURLToPath(new URL('../../test/fixtures/go/', import.meta.url));
const SINGLE = join(FIX, 'single');
const MONO = join(FIX, 'mono');
const fixture = (name: string): unknown => JSON.parse(readFileSync(join(FIX, name), 'utf8'));

function ctx(root: string, overrides: AdapterContext['overrides'] = {}): AdapterContext & { logs: string[] } {
  const logs: string[] = [];
  return { root, timeoutMs: 60_000, overrides, log: (m) => logs.push(m), logs };
}

const FAKE = { mutate: [process.execPath, join(FIX, 'fake-gremlins.mjs')] };

test('owns Go sources but not vendored code', () => {
  assert.equal(isGoSource('a/b.go'), true);
  assert.equal(isGoSource('a/b_test.go'), true);
  assert.equal(isGoSource('vendor/x/y.go'), false);
  assert.equal(isGoSource('a/vendor/y.go'), false);
  assert.equal(isGoSource('a/b.ts'), false);
  assert.equal(goAdapter.owns('main.go'), true);
});

test('test files are *_test.go and anything under testdata/', () => {
  assert.equal(isGoTestFile('pkg/x_test.go'), true);
  assert.equal(isGoTestFile('x_test.go'), true);
  assert.equal(isGoTestFile('pkg/testdata/fixture.go'), true);
  assert.equal(isGoTestFile('pkg/x.go'), false);
  assert.equal(isGoTestFile('pkg/contest.go'), false);
  assert.equal(goAdapter.isTestFile('a_test.go'), true);
});

test('detect needs go.mod or go.work at the root', () => {
  assert.equal(goAdapter.detect(SINGLE), true);
  assert.equal(goAdapter.detect(MONO), true);
  assert.equal(goAdapter.detect(join(MONO, 'tools')), false);
});

test('moduleDirOf finds the nearest go.mod', () => {
  assert.equal(moduleDirOf(SINGLE, 'sub/sub.go'), '');
  assert.equal(moduleDirOf(SINGLE, 'value_source.go'), '');
  assert.equal(moduleDirOf(MONO, 'svc/api/handler.go'), 'svc');
  assert.equal(moduleDirOf(MONO, 'lib/util.go'), 'lib');
  assert.equal(moduleDirOf(MONO, 'tools/gen.go'), undefined);
});

test('pkgArg is relative to the module', () => {
  assert.equal(pkgArg('', 'x.go'), '.');
  assert.equal(pkgArg('', 'a/b/x.go'), './a/b');
  assert.equal(pkgArg('svc', 'svc/api/h.go'), './api');
  assert.equal(pkgArg('svc', 'svc/h.go'), '.');
});

test('byModule groups files and reports orphans', () => {
  const { modules, orphans } = byModule(MONO, ['svc/api/handler.go', 'lib/util.go', 'lib/util_test.go', 'tools/gen.go']);
  assert.deepEqual([...modules], [
    ['svc', ['svc/api/handler.go']],
    ['lib', ['lib/util.go', 'lib/util_test.go']],
  ]);
  assert.deepEqual(orphans, ['tools/gen.go']);
});

test('workspaceDirs reads block and single use directives', () => {
  assert.deepEqual(workspaceDirs(readFileSync(join(MONO, 'go.work'), 'utf8')), ['./svc', './lib']);
  assert.deepEqual(workspaceDirs('go 1.22\nuse ./a\nuse (\n)\n'), ['./a']);
  assert.deepEqual(workspaceDirs('go 1.22\n'), []);
});

test('testNames lists top-level tests, examples and fuzz targets', () => {
  const src = readFileSync(join(SINGLE, 'sub', 'sub_test.go'), 'utf8');
  assert.deepEqual(testNames(src), ['TestAdd', 'Test_addZero', 'ExampleAdd', 'FuzzAdd']);
  assert.equal(testNames('package x\nfunc helper() {}\n'), undefined);
  assert.equal(testNames(readFileSync(join(SINGLE, 'sub', 'suite_test.go'), 'utf8')), undefined);
});

test('runFilter joins names, or runs whole packages when a file has none', () => {
  assert.deepEqual(runFilter(['func TestB(t *testing.T) {}', 'func TestA(t *testing.T) {}\nfunc TestB(t *testing.T) {}']), [
    '-run',
    '^(TestA|TestB)$',
  ]);
  assert.deepEqual(runFilter(['func TestA(t *testing.T) {}', 'package x']), []);
  assert.deepEqual(runFilter([undefined]), []);
});

test('suitePlan runs ./... or every workspace module', () => {
  assert.deepEqual(suitePlan(SINGLE), { cwd: SINGLE, pkgs: ['./...'] });
  assert.deepEqual(suitePlan(MONO), { cwd: MONO, pkgs: ['./svc/...', './lib/...'] });
});

test('filesPlan runs from the module, or from a workspace root across modules', () => {
  assert.deepEqual(filesPlan(SINGLE, ['sub/sub_test.go', 'sub/suite_test.go']), { cwd: SINGLE, pkgs: ['./sub'] });
  assert.deepEqual(filesPlan(MONO, ['svc/api/handler_test.go']), { cwd: join(MONO, 'svc'), pkgs: ['./api'] });
  assert.deepEqual(filesPlan(MONO, ['svc/api/handler_test.go', 'lib/util_test.go']), { cwd: MONO, pkgs: ['./svc/api', './lib'] });
  assert.throws(() => filesPlan(MONO, ['tools/gen_test.go']), /no go\.mod above tools\/gen_test\.go/);
});

test('filesPlan refuses modules it cannot run together', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'cw-go-test-'));
  try {
    for (const m of ['a', 'b']) {
      mkdirSync(join(tmp, m));
      writeFileSync(join(tmp, m, 'go.mod'), `module example.com/${m}\n`);
    }
    assert.throws(() => filesPlan(tmp, ['a/x_test.go', 'b/y_test.go']), /span 2 modules \(a, b\) and there is no go\.work/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('testCommand: full suite, chosen files, and user override', () => {
  const full = goAdapter.testCommand(ctx(SINGLE));
  assert.deepEqual(full.argv, ['go', 'test', '-count=1', './...']);
  assert.equal(full.cwd, SINGLE);
  assert.equal(full.timeoutMs, 60_000);

  const one = goAdapter.testCommand(ctx(MONO), ['lib/util_test.go']);
  assert.deepEqual(one.argv, ['go', 'test', '-count=1', '-run', '^(TestTwice)$', '.']);
  assert.equal(one.cwd, join(MONO, 'lib'));

  const suite = goAdapter.testCommand(ctx(SINGLE), ['sub/suite_test.go']);
  assert.deepEqual(suite.argv, ['go', 'test', '-count=1', './sub']);

  const over = goAdapter.testCommand(ctx(SINGLE, { test: ['gotestsum', '--'] }), ['sub/sub_test.go']);
  assert.deepEqual(over.argv, ['gotestsum', '--', '-run', '^(ExampleAdd|FuzzAdd|TestAdd|Test_addZero)$', './sub']);
});

test('parseReport makes files repository-relative', () => {
  const found = parseReport(fixture('gremlins-dry.json'), 'mod');
  assert.equal(found.length, 17);
  assert.ok(found.every((m) => m.file.startsWith('mod/')));
  assert.ok(found.some((m) => m.file === 'mod/scripts/build.go' && m.status === 'NOT COVERED'));
  assert.deepEqual(parseReport({ files: null }, ''), []);
  assert.deepEqual(parseReport(undefined, ''), []);
  assert.deepEqual(parseReport({ files: [{ file_name: 'a.go', mutations: null }] }, ''), []);
});

test('mapStatus covers every Gremlins status', () => {
  assert.equal(mapStatus('KILLED'), 'killed');
  assert.equal(mapStatus('LIVED'), 'survived');
  assert.equal(mapStatus('NOT COVERED'), 'no_coverage');
  assert.equal(mapStatus('TIMED OUT'), 'timeout');
  assert.equal(mapStatus('RUN TIMED OUT'), 'timeout');
  assert.equal(mapStatus('NOT VIABLE'), 'error');
  assert.equal(mapStatus('ERRORED'), 'error');
  assert.equal(mapStatus('FLAKY'), 'error');
  assert.equal(mapStatus('SKIPPED'), 'error');
  assert.equal(mapStatus('RUNNABLE'), 'error');
});

const CHANGED: ChangedLines = new Map([
  ['value_source.go', [199, 200, 207, 208, 228]],
  ['scripts/build.go', [52]],
  ['value_source_test.go', [1, 2, 3]],
]);

test('selectMutations keeps changed lines of non-test files', () => {
  const sel = selectMutations(parseReport(fixture('gremlins-dry.json'), ''), CHANGED);
  assert.deepEqual(
    sel.map((m) => `${m.file}:${m.line}:${m.type}`),
    [
      'scripts/build.go:52:CONDITIONALS_NEGATION',
      'value_source.go:200:CONDITIONALS_NEGATION',
      'value_source.go:200:INVERT_LOGICAL',
      'value_source.go:200:CONDITIONALS_NEGATION',
      'value_source.go:207:CONDITIONALS_NEGATION',
      'value_source.go:207:CONDITIONALS_BOUNDARY',
      'value_source.go:208:ARITHMETIC_BASE',
      'value_source.go:228:ARITHMETIC_BASE',
    ],
  );
  const testOnly: Found = { id: 't', file: 'value_source_test.go', line: 1, column: 1, type: 'X', status: 'RUNNABLE' };
  assert.deepEqual(selectMutations([testOnly], CHANGED), []);
});

test('toMutants takes verdicts from the run and positions for ids', () => {
  const sel = selectMutations(parseReport(fixture('gremlins-dry.json'), ''), CHANGED);
  const mutants = toMutants(sel, parseReport(fixture('gremlins-run.json'), ''));
  const byId = new Map(mutants.map((m) => [m.id, m]));
  assert.equal(mutants.length, 8);
  assert.equal(byId.get('scripts/build.go:52:68:CONDITIONALS_NEGATION')?.status, 'no_coverage');
  const lived = byId.get('value_source.go:200:16:INVERT_LOGICAL');
  assert.equal(lived?.status, 'survived');
  assert.equal(lived?.replacement, 'if name == "" && len(sections) == 0 {');
  assert.equal(lived?.mutator, 'INVERT_LOGICAL');
  assert.equal(lived?.line, 200);
  assert.equal(mutants.filter((m) => m.status === 'killed').length, 6);
});

test('toMutants splits exact ties by Gremlins index and errors on missing verdicts', () => {
  const a: Found = { id: 'f.go:fn:ARITHMETIC_BASE#1', file: 'f.go', line: 3, column: 5, type: 'ARITHMETIC_BASE', status: 'RUNNABLE' };
  const b: Found = { ...a, id: 'f.go:fn:ARITHMETIC_BASE#2' };
  const c: Found = { ...a, id: 'f.go:fn:ARITHMETIC_BASE#3', column: 9, status: 'NOT VIABLE' };
  const ran: Found[] = [{ ...a, status: 'KILLED', mutated: '  x := a - b  ' }];
  const out = toMutants([a, b, c], ran);
  assert.deepEqual(
    out.map((m) => [m.id, m.status, m.replacement]),
    [
      ['f.go:3:5:ARITHMETIC_BASE#1', 'killed', 'x := a - b'],
      ['f.go:3:5:ARITHMETIC_BASE#2', 'error', undefined],
      ['f.go:3:9:ARITHMETIC_BASE', 'error', undefined],
    ],
  );
  assert.equal('replacement' in (out[1] ?? {}), false);
});

test('goDuration is Go syntax with a floor of 1ms', () => {
  assert.equal(goDuration(2345.4), '2345ms');
  assert.equal(goDuration(0), '1ms');
});

test('gremlinsCandidates follows GOBIN then each GOPATH bin', () => {
  const sep = process.platform === 'win32' ? ';' : ':';
  assert.deepEqual(gremlinsCandidates(`\n/home/u/go${sep}/opt/go\n`, 'gremlins'), [
    join('/home/u/go', 'bin', 'gremlins'),
    join('/opt/go', 'bin', 'gremlins'),
  ]);
  assert.deepEqual(gremlinsCandidates('/gobin\n/home/u/go\n', 'gremlins'), [
    join('/gobin', 'gremlins'),
    join('/home/u/go', 'bin', 'gremlins'),
  ]);
  assert.deepEqual(gremlinsCandidates('', 'gremlins'), []);
});

test('supportsNeededFlags spots Gremlins builds that are too old', () => {
  const help = '--dry-run --coverage-profile string --coverage-elapsed string --mutant string';
  assert.equal(supportsNeededFlags(help), true);
  assert.equal(supportsNeededFlags('--dry-run --diff string'), false);
});

test('describeTests and newTestName read the existing tests', () => {
  const api = [readFileSync(join(MONO, 'svc/api/handler_test.go'), 'utf8')];
  assert.deepEqual(describeTests(api), { frameworks: ['testify require/assert'], external: true, tables: true });
  assert.deepEqual(describeTests([readFileSync(join(MONO, 'lib/util_test.go'), 'utf8')]), { frameworks: [], external: false, tables: false });
  assert.deepEqual(describeTests([]), { frameworks: [], external: false, tables: false });
  assert.equal(newTestName(MONO, 'svc/api/handler.go'), 'svc/api/handler_cw2_test.go');
  assert.equal(newTestName(MONO, 'lib/util.go'), 'lib/util_cw_test.go');
  assert.equal(newTestName(SINGLE, 'value_source.go'), 'value_source_cw_test.go');
});

test('testGuide names the file, package, style and run command', () => {
  const g = goAdapter.testGuide(MONO, ['svc/api/handler.go']);
  assert.match(g, /svc\/api\/handler_cw2_test\.go` with `package api`/);
  assert.match(g, /from `svc` with/);
  assert.match(g, /go test -count=1 -run '\^\(TestYourName\)\$' \.\/api/);
  assert.match(g, /testify require\/assert/);
  assert.match(g, /black-box/);
  assert.match(g, /table-driven/);
  assert.match(g, /never edit existing files/);
  const plain = goAdapter.testGuide(MONO, ['lib/util.go']);
  assert.match(plain, /only the standard library/);
  assert.doesNotMatch(plain, /black-box/);
  assert.match(goAdapter.testGuide(MONO, ['tools/gen.go']), /run it from `\.`/);
});

test('mutate runs a dry run, then only the covered mutants on changed lines', async () => {
  const log = join(mkdtempSync(join(tmpdir(), 'cw-go-test-')), 'args.jsonl');
  process.env.CW_FAKE_LOG = log;
  try {
    const c = ctx(SINGLE, FAKE);
    const run = await goAdapter.mutate(c, CHANGED);
    assert.equal(run.tool, 'gremlins');
    assert.equal(run.mutants.length, 8);
    assert.equal(run.mutants.filter((m) => m.status === 'killed').length, 6);
    assert.equal(run.mutants.filter((m) => m.status === 'survived').length, 1);
    assert.equal(run.mutants.filter((m) => m.status === 'no_coverage').length, 1);
    const calls = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { cwd: string; args: string[] });
    assert.equal(calls.length, 2);
    const [dry, real] = calls;
    assert.ok(dry?.args.includes('--dry-run'));
    assert.deepEqual(dry?.args.slice(0, 1), ['unleash']);
    assert.ok(dry?.args.includes('.') && dry.args.includes('./scripts'));
    const ids = real?.args[real.args.indexOf('--mutant') + 1]?.split(',') ?? [];
    assert.equal(ids.length, 7);
    assert.ok(!ids.some((id) => id.startsWith('scripts/')));
    assert.match(c.logs.join('\n'), /8 mutants on changed lines in \., 7 covered/);
  } finally {
    delete process.env.CW_FAKE_LOG;
    rmSync(join(log, '..'), { recursive: true, force: true });
  }
});

test('mutate skips files outside any module and reports a Gremlins failure', async () => {
  const c = ctx(MONO, FAKE);
  const none = await goAdapter.mutate(c, new Map([['tools/gen.go', [3]]]));
  assert.deepEqual(none.mutants, []);
  assert.match(c.logs.join('\n'), /no go\.mod above: tools\/gen\.go/);

  process.env.CW_FAKE_MODE = 'fail';
  try {
    await assert.rejects(goAdapter.mutate(ctx(SINGLE, FAKE), CHANGED), /gremlins wrote no report \(exit 1\)[\s\S]*failed to gather coverage/);
  } finally {
    delete process.env.CW_FAKE_MODE;
  }
});

test('a dry run that times out is an error, not an empty change; a real run that times out leaves errors', async () => {
  process.env.CW_FAKE_MODE = 'hang-dry';
  try {
    const c = { ...ctx(SINGLE, FAKE), timeoutMs: 1500 };
    await assert.rejects(goAdapter.mutate(c, CHANGED), /dry run timed out after 1500 ms[\s\S]*timeoutMinutes/);
    process.env.CW_FAKE_MODE = 'hang-run';
    const run = await goAdapter.mutate(c, CHANGED);
    // The 7 covered mutants never got a verdict; the uncovered one keeps its own.
    assert.equal(run.mutants.filter((m) => m.status === 'error').length, 7);
    assert.equal(run.mutants.filter((m) => m.status === 'no_coverage').length, 1);
    assert.match(c.logs.join('\n'), /gremlins timed out after 1500 ms; its mutants count as errors/);
  } finally {
    delete process.env.CW_FAKE_MODE;
  }
});

test('buildError spots code that did not build or load, and not a failing test', () => {
  const r = (stdout: string, stderr = '') => ({ stdout, stderr });
  assert.equal(buildError(r('FAIL\tgithub.com/x/y [build failed]')), true);
  assert.equal(buildError(r('FAIL\tgithub.com/x/y [setup failed]')), true);
  assert.equal(buildError(r('', '# github.com/x/y [github.com/x/y.test]\n./y_test.go:9:2: undefined: Foo\n')), true);
  // Go before 1.20 printed a load error with no FAIL mark.
  assert.equal(buildError(r('', 'y_test.go:4:2: no required module provides package github.com/z; to add it:\n')), true);
  assert.equal(buildError(r('', "can't load package: package ./y: found packages y (y.go) and z (z_test.go)\n")), true);
  assert.equal(buildError(r('', 'found packages y (y.go) and z (z_test.go) in /src/y\n')), true);
  assert.equal(buildError(r('', 'package github.com/x/y\n\timports github.com/x/y: import cycle not allowed in test\n')), true);
  // A failing test's own lines are indented and have no column.
  assert.equal(buildError(r('--- FAIL: TestX (0.00s)\n    y_test.go:12: got 1, want 2\nFAIL\nFAIL\tgithub.com/x/y\t0.1s')), false);
  assert.equal(buildError(r('--- FAIL: TestParse (0.00s)\n    parse_test.go:9: wrong error\n', 'go: downloading golang.org/x/text v0.3.0')), false);
});

test('tools checks go and the overriding mutation program', async () => {
  const checks = await goAdapter.tools(ctx(SINGLE, { mutate: [process.execPath] }));
  assert.deepEqual(
    checks.map((t) => t.name),
    ['go', 'gremlins'],
  );
  assert.equal(checks[1]?.present, true);
  assert.match(checks[1]?.install ?? '', /go install github\.com\/go-gremlins\/gremlins\/cmd\/gremlins@latest/);
});

test('a mutant in a subpackage keeps its module-relative path when Gremlins shortens the file name', () => {
  assert.equal(modulePath('middleware/compress.go:NewCompressor:CONDITIONALS_NEGATION#1', 'compress.go'), 'middleware/compress.go');
  assert.equal(modulePath('a.go:f:ARITHMETIC_BASE#1', 'a.go'), 'a.go');
  assert.equal(modulePath('other.go:f:X#1', 'a.go'), 'a.go');
  assert.equal(modulePath(undefined, 'a.go'), 'a.go');
  const found = parseReport({ files: [{ file_name: 'compress.go', mutations: [{ id: 'middleware/compress.go:F:CONDITIONALS_NEGATION#1', type: 'CONDITIONALS_NEGATION', status: 'RUNNABLE', line: 81, column: 4 }] }] }, '');
  assert.equal(found[0]?.file, 'middleware/compress.go');
});
