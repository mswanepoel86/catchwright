import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  addDevCommand,
  buildError,
  compiledCopies,
  forgetTypescript,
  guardTree,
  installed,
  isTestFile,
  listTestFiles,
  loadStrykerConfig,
  mutatePatterns,
  mutateTargets,
  owns,
  packageDir,
  packageManager,
  parseStrykerReport,
  readProject,
  repoRelative,
  runnerArgs,
  runPrefix,
  sameRuntime,
  strykerConfig,
  strykerPlugins,
  suggestTestPath,
  testRunner,
  tsOutput,
  typeCheckGlob,
  typescriptAdapter as adapter,
  usesPnp,
  workspaceCommand,
  workspaceScope,
} from '../src/adapters/typescript.js';
import type { StrykerReport } from '../src/adapters/typescript.js';
import type { AdapterContext } from '../src/types.js';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test', 'fixtures', 'typescript');

const made: string[] = [];
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** A throwaway project: path -> contents. */
function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'cw-ts-test-'));
  made.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

function ctxFor(root: string, overrides: AdapterContext['overrides'] = {}, timeoutMs = 60_000): AdapterContext {
  return { root, timeoutMs, overrides, log: () => undefined };
}

const pkg = (o: object): string => JSON.stringify(o);

test('owns JavaScript and TypeScript sources of every flavour', () => {
  for (const f of ['src/a.ts', 'a.tsx', 'b.js', 'c.jsx', 'd.mjs', 'e.cjs', 'f.mts', 'g.cts', 'types.d.ts']) assert.equal(owns(f), true, f);
  for (const f of ['a.py', 'README.md', 'package.json', 'a.vue', 'tsconfig.json']) assert.equal(owns(f), false, f);
});

test('isTestFile follows the usual JS/TS test conventions', () => {
  const tests = [
    'src/a.test.ts',
    'src/a.spec.tsx',
    'src/a.test.mjs',
    'src/__tests__/a.ts',
    'test/helpers.js',
    'tests/unit/a.ts',
    'packages/x/test/a.js',
    'src/__mocks__/fs.ts',
    'app.e2e-spec.ts',
    'types.test-d.ts',
    'vitest.config.mts',
    'jest.config.js',
    'jest.setup.ts',
    'vitest.setup.ts',
    'src/setupTests.ts',
    'stryker.config.mjs',
    'vitest.workspace.ts',
  ];
  for (const f of tests) assert.equal(isTestFile(f), true, f);
  for (const f of ['src/a.ts', 'src/latest.ts', 'src/contest/a.ts', 'src/testing.ts', 'vite.config.ts', 'a.test.py', 'test/data.json']) {
    assert.equal(isTestFile(f), false, f);
  }
});

test('packageManager reads packageManager first, then lockfiles', () => {
  const root = project({ 'yarn.lock': '' });
  assert.equal(packageManager(root, { packageManager: 'pnpm@9.0.0' }), 'pnpm');
  assert.equal(packageManager(root, {}), 'yarn');
  assert.equal(packageManager(project({ 'pnpm-lock.yaml': '' }), {}), 'pnpm');
  assert.equal(packageManager(project({ 'bun.lockb': '' }), {}), 'bun');
  assert.equal(packageManager(project({ 'package-lock.json': '{}' }), {}), 'npm');
  assert.equal(packageManager(project({}), {}), 'npm');
});

test("usesPnp: Yarn 2+ defaults to Plug'n'Play unless nodeLinker says otherwise", () => {
  assert.equal(usesPnp(project({ '.pnp.cjs': '' })), true);
  assert.equal(usesPnp(project({ '.yarnrc.yml': 'yarnPath: .yarn/releases/yarn-4.cjs\n' })), true);
  assert.equal(usesPnp(project({ '.yarnrc.yml': 'nodeLinker: "pnp"\n' })), true);
  assert.equal(usesPnp(project({ '.yarnrc.yml': 'nodeLinker: node-modules\n' })), false);
  assert.equal(usesPnp(project({ '.yarnrc.yml': "nodeLinker: 'pnpm'\n" })), false);
  assert.equal(usesPnp(project({ '.yarnrc': 'x' })), false);
});

test('testRunner prefers the test script, then dependencies, then config files', () => {
  const empty = project({});
  assert.equal(testRunner(empty, { scripts: { test: 'vitest --coverage' }, devDependencies: { jest: '1' } }), 'vitest');
  assert.equal(testRunner(empty, { scripts: { test: 'NODE_OPTIONS=x jest --ci' } }), 'jest');
  assert.equal(testRunner(empty, { devDependencies: { vitest: '3' } }), 'vitest');
  assert.equal(testRunner(empty, { dependencies: { jest: '29' } }), 'jest');
  assert.equal(testRunner(empty, { jest: { testEnvironment: 'node' } }), 'jest');
  assert.equal(testRunner(project({ 'vitest.config.mts': '' }), {}), 'vitest');
  assert.equal(testRunner(project({ 'jest.config.ts': '' }), {}), 'jest');
  assert.equal(testRunner(empty, { scripts: { test: 'mocha' }, devDependencies: { mocha: '10' } }), undefined);
});

test('readProject and detect: vitest or jest with a package.json', () => {
  const pnp = project({ 'package.json': pkg({ scripts: { test: 'vitest' }, packageManager: 'yarn@4.12.0' }), '.yarnrc.yml': 'x: 1\n' });
  assert.deepEqual(readProject(pnp), { pm: 'yarn', pnp: true, runner: 'vitest', pkg: { scripts: { test: 'vitest' }, packageManager: 'yarn@4.12.0' }, vmModules: false });
  assert.equal(readProject(project({ 'package.json': pkg({ scripts: { test: 'node --experimental-vm-modules node_modules/.bin/jest' } }) }))?.vmModules, true);
  assert.equal(readProject(project({})), undefined);
  assert.equal(adapter.detect(pnp), true);
  assert.equal(adapter.detect(project({ 'package.json': pkg({ scripts: { test: 'mocha' } }) })), false);
  assert.equal(adapter.detect(project({ 'setup.py': '' })), false);
});

test('runPrefix runs the project-installed binary through its package manager', () => {
  assert.deepEqual(runPrefix('npm'), ['npx', '--no']);
  assert.deepEqual(runPrefix('bun'), ['npx', '--no']);
  assert.deepEqual(runPrefix('pnpm'), ['pnpm', 'exec']);
  assert.deepEqual(runPrefix('yarn'), ['yarn']);
  assert.deepEqual(runnerArgs('vitest', ['a.test.ts']), { base: ['vitest', 'run'], extra: ['a.test.ts'] });
  assert.deepEqual(runnerArgs('jest'), { base: ['jest', '--ci'], extra: [] });
  assert.deepEqual(runnerArgs('jest', ['a.test.js']), { base: ['jest', '--ci'], extra: ['--runTestsByPath', 'a.test.js'] });
});

test('testCommand: full suite, chosen files, ESM jest, and the user override', () => {
  const vitest = project({ 'package.json': pkg({ scripts: { test: 'vitest' } }), 'yarn.lock': '' });
  assert.deepEqual(adapter.testCommand(ctxFor(vitest)).argv, ['yarn', 'vitest', 'run']);
  const files = adapter.testCommand(ctxFor(vitest), ['src/a.test.ts']);
  assert.deepEqual(files.argv, ['yarn', 'vitest', 'run', 'src/a.test.ts']);
  assert.equal(files.cwd, vitest);
  assert.equal(files.timeoutMs, 60_000);
  assert.equal(files.env?.CI, '1');

  const jest = project({ 'package.json': pkg({ scripts: { test: 'node --experimental-vm-modules node_modules/.bin/jest' } }), 'pnpm-lock.yaml': '' });
  const j = adapter.testCommand(ctxFor(jest), ['src/a.test.js']);
  assert.deepEqual(j.argv, ['pnpm', 'exec', 'jest', '--ci', '--runTestsByPath', 'src/a.test.js']);
  assert.equal(j.env?.NODE_OPTIONS, '--experimental-vm-modules');

  assert.deepEqual(adapter.testCommand(ctxFor(vitest, { test: ['npm', 'run', 'unit', '--'] }), ['x.test.ts']).argv, ['npm', 'run', 'unit', '--', 'x.test.ts']);
  assert.deepEqual(adapter.testCommand(ctxFor(project({})), ['a.test.js']).argv, ['npm', 'test', '--', 'a.test.js']);
});

test('mutateTargets keeps non-test, non-declaration JS/TS sources', () => {
  const changed = new Map([
    ['src/a.ts', [1, 2]],
    ['src/a.test.ts', [3]],
    ['src/types.d.ts', [4]],
    ['README.md', [5]],
    ['src/empty.ts', []],
    ['lib/b.mjs', [7]],
  ]);
  assert.deepEqual([...mutateTargets(changed).keys()], ['src/a.ts', 'lib/b.mjs']);
});

test("mutatePatterns uses Stryker's file:start-end ranges", () => {
  const t = new Map([
    ['src/a.ts', [9, 3, 4, 5]],
    ['src/b.ts', [1]],
  ]);
  assert.deepEqual(mutatePatterns(t, 0), ['src/a.ts:3-5', 'src/a.ts:9-9', 'src/b.ts:1-1']);
  assert.deepEqual(mutatePatterns(t), ['src/a.ts:1-10', 'src/a.ts:4-14', 'src/b.ts:1-6']);
});

test('typeCheckGlob covers only the mutated files', () => {
  assert.equal(typeCheckGlob(['src/a.ts']), 'src/a.ts');
  assert.equal(typeCheckGlob(['src/a.ts', 'src/b.ts']), '{src/a.ts,src/b.ts}');
  assert.equal(typeCheckGlob(['src/[id].ts']), false);
  assert.equal(typeCheckGlob([]), false);
});

test('strykerPlugins names the runner and checker plugins explicitly', () => {
  assert.deepEqual(strykerPlugins('vitest', undefined), ['@stryker-mutator/vitest-runner']);
  assert.deepEqual(strykerPlugins('jest', ['typescript']), ['@stryker-mutator/jest-runner', '@stryker-mutator/typescript-checker']);
  assert.deepEqual(strykerPlugins('command', []), []);
});

test("strykerConfig keeps the project's options but forces scope, output and in-place mode", () => {
  const plan = { runner: 'vitest' as const, mutate: ['src/a.ts:1-2'], files: ['src/a.ts'], tmp: '/scratch', vmModules: false };
  const c = strykerConfig({}, plan);
  assert.equal(c.testRunner, 'vitest');
  assert.deepEqual(c.plugins, ['@stryker-mutator/vitest-runner']);
  assert.equal(c.coverageAnalysis, 'perTest');
  assert.deepEqual(c.mutate, ['src/a.ts:1-2']);
  assert.equal(c.inPlace, true);
  assert.equal(c.incremental, false);
  assert.deepEqual(c.reporters, ['json']);
  assert.deepEqual(c.jsonReporter, { fileName: join('/scratch', 'mutation.json') });
  assert.equal(c.tempDirName, join('/scratch', 'stryker-tmp'));
  assert.equal(c.disableTypeChecks, 'src/a.ts');
  assert.equal(c.testRunnerNodeArgs, undefined);

  const base = { testRunner: 'jest', plugins: ['./my-plugin.js'], coverageAnalysis: 'all', mutate: ['src/**'], reporters: ['dashboard'], jest: { projectType: 'custom' }, inPlace: false };
  const merged = strykerConfig(base, { ...plan, vmModules: true });
  assert.equal(merged.testRunner, 'jest');
  assert.deepEqual(merged.plugins, ['./my-plugin.js']);
  assert.equal(merged.coverageAnalysis, 'all');
  assert.deepEqual(merged.jest, { projectType: 'custom' });
  assert.deepEqual(merged.mutate, ['src/a.ts:1-2']);
  assert.deepEqual(merged.reporters, ['json']);
  assert.equal(merged.inPlace, true);
  assert.deepEqual(merged.testRunnerNodeArgs, ['--experimental-vm-modules']);
});

test('loadStrykerConfig reads JSON and module configs, and falls back on a broken one', async () => {
  assert.deepEqual(await loadStrykerConfig(project({}), () => undefined), {});
  assert.deepEqual(await loadStrykerConfig(project({ 'stryker.config.json': pkg({ testRunner: 'jest' }) }), () => undefined), { testRunner: 'jest' });
  const mjs = project({ 'stryker.config.mjs': 'export default { concurrency: 2 };\n' });
  assert.deepEqual(await loadStrykerConfig(mjs, () => undefined), { concurrency: 2 });
  const logs: string[] = [];
  assert.deepEqual(await loadStrykerConfig(project({ '.stryker.conf.mjs': 'throw new Error("boom");\n' }), (m) => logs.push(m)), {});
  assert.match(logs[0] ?? '', /could not load \.stryker\.conf\.mjs/);
  assert.deepEqual(await loadStrykerConfig(project({ 'stryker.conf.json': '[1]' }), (m) => logs.push(m)), {});
  assert.match(logs[1] ?? '', /does not export an options object/);
});

test('parseStrykerReport reads a recorded es-toolkit run (vitest, Yarn PnP)', () => {
  const report = JSON.parse(readFileSync(join(FIXTURES, 'stryker-es-toolkit-1893.json'), 'utf8')) as StrykerReport;
  const mutants = parseStrykerReport(report, '/elsewhere');
  assert.equal(mutants.length, 42);
  const count = (s: string): number => mutants.filter((m) => m.status === s).length;
  assert.deepEqual([count('killed'), count('survived'), count('no_coverage')], [38, 2, 2]);
  assert.equal(new Set(mutants.map((m) => m.id)).size, 42);
  const at41 = mutants.filter((m) => m.file === 'src/compat/math/maxBy.ts' && m.line === 41 && m.mutator === 'ConditionalExpression');
  assert.deepEqual(
    at41.map((m) => [m.id, m.replacement, m.status]),
    [
      ['src/compat/math/maxBy.ts:41:7:ConditionalExpression:1', 'false', 'survived'],
      ['src/compat/math/maxBy.ts:41:7:ConditionalExpression:2', 'true', 'killed'],
    ],
  );
  const block = mutants.find((m) => m.id === 'src/compat/math/maxBy.ts:41:27:BlockStatement');
  assert.deepEqual(block, { id: 'src/compat/math/maxBy.ts:41:27:BlockStatement', file: 'src/compat/math/maxBy.ts', line: 41, endLine: 43, mutator: 'BlockStatement', replacement: '{}', status: 'no_coverage' });
});

test("parseStrykerReport ids don't depend on the order Stryker lists mutants in", () => {
  const report = JSON.parse(readFileSync(join(FIXTURES, 'stryker-es-toolkit-1893.json'), 'utf8')) as StrykerReport;
  const reversed: StrykerReport = { ...report, files: Object.fromEntries(Object.entries(report.files).map(([f, d]) => [f, { mutants: [...d.mutants].reverse() }])) };
  const key = (r: StrykerReport): string[] => parseStrykerReport(r, '/x').map((m) => `${m.id}=${m.status}:${m.replacement ?? ''}`);
  assert.deepEqual(key(reversed), key(report));
});

test('parseStrykerReport maps every status and makes absolute paths repo-relative', () => {
  const loc = (line: number, column: number) => ({ start: { line, column }, end: { line, column: column + 3 } });
  const report: StrykerReport = {
    projectRoot: '/repo',
    files: {
      '/repo/src/a.ts': {
        mutants: [
          { mutatorName: 'A', status: 'Timeout', location: loc(1, 1) },
          { mutatorName: 'B', status: 'CompileError', location: loc(2, 1) },
          { mutatorName: 'C', status: 'RuntimeError', location: loc(3, 1) },
          { mutatorName: 'D', status: 'Ignored', location: loc(4, 1) },
          { mutatorName: 'E', status: 'Pending', location: loc(5, 1) },
          { mutatorName: 'F', status: 'SomethingNew', location: loc(6, 1) },
          { mutatorName: 'G', status: 'Survived', location: loc(7, 1), static: true },
        ],
      },
    },
  };
  const mutants = parseStrykerReport(report, '/ignored');
  assert.deepEqual(
    mutants.map((m) => [m.id, m.status, 'replacement' in m, m.atLoad === true]),
    [
      ['src/a.ts:1:1:A', 'timeout', false, false],
      ['src/a.ts:2:1:B', 'error', false, false],
      ['src/a.ts:3:1:C', 'error', false, false],
      ['src/a.ts:5:1:E', 'error', false, false],
      ['src/a.ts:6:1:F', 'error', false, false],
      ['src/a.ts:7:1:G', 'survived', false, true],
    ],
  );
  const noRoot = parseStrykerReport({ files: { '/r/lib/b.js': report.files['/repo/src/a.ts'] ?? { mutants: [] } } }, '/r');
  assert.equal(noRoot[0]?.file, 'lib/b.js');
});

test('guardTree puts rewritten files back and removes leftovers, keeping what was there', () => {
  const root = project({ 'src/a.ts': 'original\n', 'reports/keep.txt': 'mine' });
  const guard = guardTree(root, ['src/a.ts']);
  writeFileSync(join(root, 'src/a.ts'), 'mutated\n');
  for (const f of ['stryker-setup-0.js', 'stryker.log', 'vitest.config.mts.timestamp-1797260399279-98e354b82f4d7.mjs', 'notes.txt']) writeFileSync(join(root, f), '');
  mkdirSync(join(root, '.stryker-tmp'));
  guard.restore();
  assert.equal(readFileSync(join(root, 'src/a.ts'), 'utf8'), 'original\n');
  assert.deepEqual(readdirSync(root).sort(), ['notes.txt', 'reports', 'src']);
});

test('mutate runs Stryker on the changed lines and leaves the tree as it was', async () => {
  const root = project({ 'package.json': pkg({ scripts: { test: 'vitest' } }), 'src/a.ts': 'export const a = 1;\n', 'src/a.test.ts': '' });
  const ctx = ctxFor(root, { mutate: [process.execPath, join(FIXTURES, 'fake-stryker.mjs')] });
  delete process.env.FAKE_STRYKER;
  const run = await adapter.mutate(ctx, new Map([['src/a.ts', [2, 3]], ['src/a.test.ts', [1]]]));
  assert.equal(run.tool, 'StrykerJS 0.0.0-fake');
  assert.deepEqual(
    run.mutants.map((m) => [m.id, m.status]),
    [
      ['src/a.ts:2:7:ConditionalExpression:1', 'survived'],
      ['src/a.ts:2:7:ConditionalExpression:2', 'killed'],
    ],
  );
  assert.equal(readFileSync(join(root, 'src/a.ts'), 'utf8'), 'export const a = 1;\n');
  assert.deepEqual(readdirSync(root).sort(), ['package.json', 'src']);
});

test('mutate reports a run without a report, and a timeout, and still restores the tree', async () => {
  const root = project({ 'package.json': pkg({ devDependencies: { jest: '29' } }), 'src/a.js': 'module.exports = 1;\n' });
  const fake = { mutate: [process.execPath, join(FIXTURES, 'fake-stryker.mjs')] };
  process.env.FAKE_STRYKER = 'noreport';
  await assert.rejects(adapter.mutate(ctxFor(root, fake), new Map([['src/a.js', [1]]])), /exited with 0 and wrote no report/);
  process.env.FAKE_STRYKER = 'hang';
  await assert.rejects(adapter.mutate(ctxFor(root, fake, 1500), new Map([['src/a.js', [1]]])), /timed out after 1500 ms/);
  delete process.env.FAKE_STRYKER;
  assert.equal(readFileSync(join(root, 'src/a.js'), 'utf8'), 'module.exports = 1;\n');
  assert.deepEqual(readdirSync(root).sort(), ['package.json', 'src']);
});

test('mutate does nothing without targets, and refuses a project with no runner it supports', async () => {
  const none = await adapter.mutate(ctxFor(project({})), new Map([['src/a.test.ts', [1]]]));
  assert.deepEqual(none, { tool: 'StrykerJS', ms: 0, mutants: [] });
  const mocha = project({ 'package.json': pkg({ scripts: { test: 'mocha' } }) });
  await assert.rejects(adapter.mutate(ctxFor(mocha), new Map([['src/a.js', [1]]])), /supports vitest, jest and Node's own runner/);
});

test('installed looks in node_modules here and above, or trusts the PnP map', () => {
  const root = project({ 'node_modules/vitest/package.json': '{}', 'packages/app/package.json': '{}' });
  const p = { pm: 'npm' as const, pnp: false, runner: 'vitest' as const, pkg: {}, vmModules: false };
  assert.equal(installed(join(root, 'packages', 'app'), p, 'vitest'), true);
  assert.equal(installed(root, p, '@stryker-mutator/core'), false);
  assert.equal(installed(project({ '.pnp.cjs': '' }), { ...p, pm: 'yarn', pnp: true }, 'anything'), true);
  assert.equal(addDevCommand('pnpm'), 'pnpm add -D');
});

test('tools lists Stryker and the runner plugin, with install hints for this package manager', async () => {
  const root = project({ 'package.json': pkg({ devDependencies: { vitest: '3', '@stryker-mutator/core': '10' } }), 'node_modules/vitest/package.json': '{}' });
  const checks = await adapter.tools(ctxFor(root));
  const by = new Map(checks.map((c) => [c.name, c]));
  assert.equal(by.get('node')?.present, true);
  assert.equal(by.get('vitest')?.present, true);
  assert.deepEqual(by.get('@stryker-mutator/core'), { name: '@stryker-mutator/core', present: false, install: 'npm install' });
  assert.deepEqual(by.get('@stryker-mutator/vitest-runner'), {
    name: '@stryker-mutator/vitest-runner',
    present: false,
    install: 'npm install --save-dev @stryker-mutator/vitest-runner',
  });

  const mocha = await adapter.tools(ctxFor(project({ 'package.json': pkg({ scripts: { test: 'mocha' } }), 'yarn.lock': '' })));
  assert.deepEqual(mocha.map((c) => c.name), ['node', 'yarn', 'a test runner']);
  assert.match(mocha[2]?.install ?? '', /vitest, jest and Node's own runner/);
  const nodeTest = await adapter.tools(ctxFor(project({ 'package.json': pkg({ scripts: { test: 'node --test' }, devDependencies: { '@stryker-mutator/core': '10' } }) })));
  assert.deepEqual(nodeTest.map((c) => c.name), ['node', '@stryker-mutator/core'], "Node's runner needs no runner plugin");
  const bare = await adapter.tools(ctxFor(project({})));
  assert.deepEqual(bare.map((c) => [c.name, c.present]), [['node', true], ['package.json', false]]);
});

test('suggestTestPath sits next to the existing test and never reuses a name', () => {
  const tests = ['src/math/maxBy.spec.ts', 'src/other.spec.ts'];
  const taken = new Set(['src/math/maxBy.catchwright.spec.ts']);
  assert.deepEqual(suggestTestPath('src/math/maxBy.ts', tests, (f) => tests.includes(f) || taken.has(f)), {
    path: 'src/math/maxBy.catchwright2.spec.ts',
    existing: 'src/math/maxBy.spec.ts',
  });
  assert.deepEqual(suggestTestPath('src/math/minBy.ts', tests, () => false), { path: 'src/math/minBy.spec.ts' });
});

test('suggestTestPath in a workspace keeps to the source package', () => {
  const tests = ['packages/shared/src/index.test.ts', 'packages/ai/src/retry.test.ts', 'apps/web/__tests__/a.test.ts'];
  const pkgs = new Set(['packages/shared/package.json', 'packages/ai/package.json', 'apps/web/package.json']);
  const exists = (f: string): boolean => pkgs.has(f);
  assert.deepEqual(suggestTestPath('packages/ai/src/index.ts', tests, exists), { path: 'packages/ai/src/index.test.ts' });
  assert.deepEqual(suggestTestPath('packages/shared/src/index.ts', tests, (f) => exists(f) || tests.includes(f)), {
    path: 'packages/shared/src/index.catchwright.test.ts',
    existing: 'packages/shared/src/index.test.ts',
  });
  assert.equal(suggestTestPath('apps/web/src/x.ts', tests, exists).path, 'apps/web/__tests__/x.test.ts');
  assert.equal(packageDir('top.ts', exists), undefined);
});

test('suggestTestPath follows the repo layout: __tests__, a top-level test dir, or colocated', () => {
  const nested = ['src/a/__tests__/x.test.js', 'src/b/__tests__/y.test.js', 'src/c.test.js'];
  assert.equal(suggestTestPath('src/d/z.jsx', nested, () => false).path, 'src/d/__tests__/z.test.jsx');
  const mirror = ['tests/a/x.test.ts', 'tests/b.test.ts', 'src/c.test.ts'];
  assert.equal(suggestTestPath('src/lib/util.ts', mirror, () => false).path, 'tests/lib/util.test.ts');
  assert.equal(suggestTestPath('index.mjs', [], () => false).path, 'index.test.mjs');
  // immer's layout: every test sits in one __tests__ folder at the root, with no .test. in the name.
  const rootDir = ['__tests__/base.js', '__tests__/patch.js', '__tests__/flow/flow.js'];
  assert.equal(suggestTestPath('src/core/immerClass.ts', rootDir, () => false).path, '__tests__/immerClass.test.ts');
  const local = ['src/core/__tests__/a.ts', '__tests__/b.js'];
  assert.equal(suggestTestPath('src/core/proxy.ts', local, () => false).path, 'src/core/__tests__/proxy.test.ts');
});

test('listTestFiles finds test files and skips dependencies and build output', () => {
  const root = project({ 'src/a.test.ts': '', 'src/a.ts': '', 'node_modules/x/b.test.js': '', 'dist/c.test.js': '', 'test/d.spec.mjs': '' });
  assert.deepEqual(listTestFiles(root), ['src/a.test.ts', 'test/d.spec.mjs']);
});

test('listTestFiles counts tests in __tests__ folders without .test. in the name, but not mocks or configs', () => {
  const root = project({
    '__tests__/base.js': '',
    '__tests__/data.json': '',
    '__tests__/types.d.ts': '',
    'src/__mocks__/fs.ts': '',
    'vitest.config.ts': '',
    'src/x.ts': '',
  });
  assert.deepEqual(listTestFiles(root), ['__tests__/base.js']);
});

test('testGuide names the new file, the existing style and how to run it', () => {
  const root = project({
    'package.json': pkg({ scripts: { test: 'vitest' } }),
    'pnpm-lock.yaml': '',
    'src/math/clamp.ts': 'export const clamp = 1;\n',
    'src/math/clamp.test.ts': "import { expect, it } from 'vitest';\nimport { clamp } from './clamp';\n\nit('x', () => expect(clamp).toBe(1));\n",
  });
  const guide = adapter.testGuide(root, ['src/math/clamp.ts']);
  assert.match(guide, /vitest \(pnpm\)/);
  assert.match(guide, /- src\/math\/clamp\.ts: src\/math\/clamp\.catchwright\.test\.ts \(existing tests: src\/math\/clamp\.test\.ts/);
  assert.match(guide, / {2}import \{ expect, it \} from 'vitest';/);
  assert.match(guide, /Run one file: pnpm exec vitest run src\/math\/clamp\.catchwright\.test\.ts/);
  rmSync(root, { recursive: true, force: true });
  assert.match(adapter.testGuide(project({}), ['a.js']), /the project test runner \(npm\)/);
});

test('adapter identity', () => {
  assert.equal(adapter.lang, 'typescript');
  assert.equal(adapter.mutationTool, 'StrykerJS');
});

/** A small pnpm workspace: two vitest packages and one that needs services to test. */
function workspace(pm = 'pnpm@10.0.0', extra: Record<string, string> = {}): string {
  return project({
    'package.json': pkg({ name: 'w', packageManager: pm, scripts: { test: 'pnpm -r test' }, devDependencies: { vitest: '5' }, ...(pm.startsWith('pnpm') ? {} : { workspaces: ['packages/*'] }) }),
    ...(pm.startsWith('pnpm') ? { 'pnpm-workspace.yaml': 'packages:\n  - packages/*\n' } : {}),
    'packages/ai/package.json': pkg({ name: 'ai', scripts: { test: 'vitest run' } }),
    'packages/web/package.json': pkg({ name: 'web', scripts: { test: 'vitest run' } }),
    'packages/api/package.json': pkg({ name: 'api', scripts: { test: 'emulators:exec "vitest run"' } }),
    'tools/x.ts': '',
    ...extra,
  });
}

test('workspaceScope: the touched packages, each with its runner; none outside a workspace', () => {
  const root = workspace();
  assert.deepEqual(workspaceScope(root, ['packages/web/src/a.ts', 'packages/ai/src/b.ts', 'packages/ai/src/c.ts']), [
    { dir: 'packages/ai', runner: 'vitest', vmModules: false },
    { dir: 'packages/web', runner: 'vitest', vmModules: false },
  ]);
  assert.equal(workspaceScope(root, ['tools/x.ts']), undefined, 'a file outside every package runs from the root');
  assert.equal(workspaceScope(root, []), undefined);
  assert.equal(workspaceScope(root, undefined), undefined);
  const single = project({ 'package.json': pkg({ scripts: { test: 'vitest run' } }), 'lib/package.json': pkg({}) });
  assert.equal(workspaceScope(single, ['lib/a.ts']), undefined, 'not a workspace');
});

test('workspaceCommand: the suite runs only touched packages, a file runs in its package', () => {
  const root = workspace();
  const p = readProject(root);
  assert.ok(p);
  const one = workspaceCommand({ ...ctxFor(root), changed: ['packages/ai/src/b.ts'] }, p);
  assert.deepEqual(one?.argv, ['pnpm', 'exec', 'vitest', 'run', '--passWithNoTests']);
  assert.equal(one?.cwd, join(root, 'packages/ai'));
  const two = workspaceCommand({ ...ctxFor(root), changed: ['packages/web/a.ts', 'packages/ai/b.ts'] }, p);
  assert.deepEqual(two?.argv, ['pnpm', '--filter', './packages/ai', '--filter', './packages/web', 'exec', 'vitest', 'run', '--passWithNoTests']);
  assert.equal(two?.cwd, root);
  const file = workspaceCommand(ctxFor(root), p, ['packages/ai/src/b.test.ts']);
  assert.deepEqual(file?.argv, ['pnpm', 'exec', 'vitest', 'run', 'src/b.test.ts']);
  assert.equal(file?.cwd, join(root, 'packages/ai'));
  assert.equal(workspaceCommand(ctxFor(root), p, ['packages/ai/a.test.ts', 'packages/web/b.test.ts']), undefined);
  assert.equal(workspaceCommand(ctxFor(root), p), undefined, 'no changed files known: run from the root');
  // the adapter itself, and an override that wins
  assert.equal(adapter.testCommand({ ...ctxFor(root), changed: ['packages/ai/b.ts'] }).cwd, join(root, 'packages/ai'));
  const own = adapter.testCommand({ ...ctxFor(root, { test: ['make', 'test'] }), changed: ['packages/ai/b.ts'] });
  assert.deepEqual([own.argv, own.cwd], [['make', 'test'], root]);
});

test('workspaceCommand: npm names workspaces, yarn with two packages falls back to the root', () => {
  const npmRoot = workspace('npm@10.0.0');
  const np = readProject(npmRoot);
  assert.ok(np);
  const two = workspaceCommand({ ...ctxFor(npmRoot), changed: ['packages/ai/a.ts', 'packages/web/b.ts'] }, np);
  assert.deepEqual(two?.argv, ['npm', 'exec', '--workspace=packages/ai', '--workspace=packages/web', '--', 'vitest', 'run', '--passWithNoTests']);
  const yarnRoot = workspace('yarn@4.0.0');
  const yp = readProject(yarnRoot);
  assert.ok(yp);
  assert.equal(workspaceCommand({ ...ctxFor(yarnRoot), changed: ['packages/ai/a.ts', 'packages/web/b.ts'] }, yp), undefined);
  assert.equal(workspaceCommand({ ...ctxFor(yarnRoot), changed: ['packages/ai/a.ts'] }, yp)?.cwd, join(yarnRoot, 'packages/ai'));
});

test('workspaceCommand: mixed runners fall back; jest on ESM keeps its node flag', () => {
  const root = workspace('pnpm@10.0.0', {
    'packages/old/package.json': pkg({ name: 'old', type: 'module', scripts: { test: 'node --experimental-vm-modules node_modules/.bin/jest' } }),
  });
  const p = readProject(root);
  assert.ok(p);
  assert.equal(workspaceCommand({ ...ctxFor(root), changed: ['packages/ai/a.ts', 'packages/old/b.ts'] }, p), undefined);
  const jest = workspaceCommand({ ...ctxFor(root), changed: ['packages/old/b.ts'] }, p);
  assert.deepEqual(jest?.argv, ['pnpm', 'exec', 'jest', '--ci', '--passWithNoTests']);
  assert.equal(jest?.env?.NODE_OPTIONS, '--experimental-vm-modules');
});

test('repoRelative: names Stryker gave relative to a package become absolute', () => {
  const report: StrykerReport = { projectRoot: '/r/packages/ai', files: { 'src/a.ts': { mutants: [] }, '/abs/b.ts': { mutants: [] } } };
  const out = repoRelative(report, '/r/packages/ai');
  assert.deepEqual(Object.keys(out.files), ['/r/packages/ai/src/a.ts', '/abs/b.ts']);
  assert.equal(out.projectRoot, undefined);
});

// ---- load failures and same-runtime checks ----

const run = (code: number, stdout: string, stderr = '') => ({ code, stdout, stderr, timedOut: false, ms: 1 });

// Recorded with vitest 5.0.3 (CI=1), ANSI colours kept where the runner printed them.
const VITEST_PARSE = [
  ' \u001b[31m❯\u001b[39m test/a.test.ts (0 test)',
  ' FAIL  test/a.test.ts [ test/a.test.ts ]',
  'Error: Transform failed with 1 error:',
  '[PARSE_ERROR] Expected `,` or `)` but found `{`',
  ' Test Files  1 failed (1)',
  '      Tests  no tests',
].join('\n');
const VITEST_MISSING = ' ❯ test/a.test.ts (0 test)\n FAIL  test/a.test.ts [ test/a.test.ts ]\nError: Cannot find module \'../src/m\' imported from /p/test/a.test.ts\n Test Files  1 failed | 1 passed (2)\n      Tests  1 passed (1)\n';
const VITEST_FAIL = ' ❯ test/a.test.ts (1 test | 1 failed) 7ms\n   × add 6ms\n FAIL  test/a.test.ts > add\nAssertionError: expected -1 to be 5\n Test Files  1 failed | 1 passed (2)\n      Tests  1 failed | 1 passed (2)\n';
// A beforeAll that throws on the code's answer: a real catch, its test is skipped.
const VITEST_HOOK = ' ❯ test/b.test.ts (1 test | 1 skipped) 3ms\n⎯⎯ Failed Suites 1 ⎯⎯\n FAIL  test/b.test.ts [ test/b.test.ts ]\nError: bad\n Test Files  1 failed | 1 passed (2)\n      Tests  1 passed | 1 skipped (2)\n';
const JEST_LOAD = " FAIL  test/a.test.ts\n  ● Test suite failed to run\n\n    Cannot find module '../src/m' from 'test/a.test.ts'\n\nTest Suites: 1 failed, 1 passed, 2 total\nTests:       1 passed, 1 total\n";
const JEST_FAIL = ' FAIL  test/a.test.ts\n  ● add\n\n    expect(received).toBe(expected)\n\nTest Suites: 1 failed, 1 total\nTests:       1 failed, 1 passed, 2 total\n';

test('buildError: a suite that never loaded is not a catch; a failing test is', () => {
  assert.equal(adapter.buildError?.(run(1, VITEST_PARSE)), true);
  assert.equal(buildError(run(1, VITEST_MISSING)), true);
  assert.equal(buildError(run(1, ' FAIL  a.test.ts\nError: Failed to load url ../src/m (resolved id: ../src/m)\n')), true);
  assert.equal(buildError(run(1, 'No test files found, exiting with code 1\n')), true);
  assert.equal(buildError(run(1, JEST_LOAD)), true);
  assert.equal(buildError(run(2, "src/m.ts(1,7): error TS2322: Type 'string' is not assignable to type 'number'.\n")), true);
  assert.equal(buildError(run(1, '', "/p/test/a.spec.js:3\n  it('x', () => {\n         ^\nSyntaxError: missing ) after argument list\n")), true, 'mocha died loading a file');
  assert.equal(buildError(run(1, VITEST_FAIL)), false);
  assert.equal(buildError(run(1, `${VITEST_MISSING}${VITEST_FAIL}`)), false, 'a failing test wins');
  assert.equal(buildError(run(1, VITEST_HOOK)), false);
  assert.equal(buildError(run(1, JEST_FAIL)), false);
  assert.equal(buildError(run(1, '  1 passing (4ms)\n  1 failing\n\n  1) x:\n     SyntaxError: Unexpected token } in JSON\n')), false, 'mocha: a test failed');
  assert.equal(buildError(run(1, 'Error: something else\n')), false);
  assert.equal(buildError(run(0, VITEST_PARSE)), false);
  assert.equal(buildError({ ...run(1, VITEST_PARSE), timedOut: true }), false);
});

test('sameRuntime compares tokens: layout and types are the same, spaces inside literals are not', () => {
  const root = process.cwd();
  const same = (a: string, b: string, file = 'a.ts'): boolean => sameRuntime(root, file, a, b);
  assert.equal(adapter.sameRuntime?.(root, 'a.ts', 'let a=1;', 'let a = 1;'), true);
  assert.equal(same('export const o = {a: 1, b: f(x,y)};', 'export const o = {\n  a: 1,\n  b: f(\n    x,\n    y\n  )\n};\n'), true, 'a pure reformat');
  assert.equal(same('export function f(x: number) { return x; }', 'export function f(x: number | string): unknown {\n  return x;\n}'), true);
  assert.equal(same('export const s = "a  b";', 'export const s = "a b";'), false, 'string literal');
  assert.equal(same('export const t = `a  ${x}  b`;', 'export const t = `a ${x} b`;'), false, 'template literal');
  assert.equal(same('export const u = `a  b`;', 'export const u = `a b`;'), false, 'template with no substitution');
  assert.equal(same('export const r = /a  b/;', 'export const r = /a b/;'), false, 'regex literal');
  assert.equal(same('export const r = /a b/g;', 'export const r = /a b/g ;'), true);
  assert.equal(same('export const t = `a  ${x}  b`;', 'export const t =\n  `a  ${x}  b`;\n'), true, 'the same template, moved');
  assert.equal(same('export const e = <b>a  b</b>;', 'export const e =\n  <b>a  b</b>;', 'a.tsx'), true);
  assert.equal(same('export const e = <b>a  b</b>;', 'export const e = <b>a b</b>;', 'a.tsx'), false, 'JSX text');
  assert.equal(same('export const x = 1;', 'export const x = 2;'), false);
});

test("buildError: node's own test runner reports a failure with ℹ lines, and that failure is a catch", () => {
  const failed = ['✖ parses the header (1.2ms)', '  SyntaxError: Unexpected token } in JSON at position 4', 'ℹ tests 3', 'ℹ pass 2', 'ℹ fail 1'].join('\n');
  assert.equal(buildError(run(1, failed)), false, 'a test that failed on a SyntaxError it caught is a real failure');
  const tap = ['not ok 1 - parses', '# tests 3', '# pass 2', '# fail 1'].join('\n');
  assert.equal(buildError(run(1, tap)), false);
  const crashed = ["node:internal/modules/esm/resolve:283", "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/x/src/gone.js'"].join('\n');
  assert.equal(buildError(run(1, crashed)), true, 'a run that died loading its imports is not');
});

test("Node's own test runner: detected from the test script, run with node --test, mutated through Stryker's command runner", () => {
  const empty = project({});
  assert.equal(testRunner(empty, { scripts: { test: 'node --test' } }), 'node');
  assert.equal(testRunner(empty, { scripts: { test: 'tsc -p . && node --experimental-test-coverage --test "dist/**/*.test.js"' } }), 'node');
  assert.equal(testRunner(empty, { scripts: { test: 'tsx --test src' } }), 'node');
  assert.equal(testRunner(empty, { scripts: { test: 'node scripts/run.js && vitest' } }), 'vitest', 'node without --test is not the runner');

  const root = project({ 'package.json': pkg({ scripts: { test: 'node --test' } }) });
  const ctx = ctxFor(root);
  assert.deepEqual(adapter.testCommand(ctx).argv, ['npm', 'test']);
  assert.deepEqual(adapter.testCommand(ctx, ['test/a.test.ts']).argv, ['node', '--test', 'test/a.test.ts']);

  const plan = { runner: 'node' as const, mutate: ['src/a.ts:1-9'], files: ['src/a.ts'], tmp: '/tmp/x', vmModules: false };
  const c = strykerConfig({}, plan);
  assert.equal(c.testRunner, 'command');
  assert.deepEqual(c.plugins, []);
  assert.equal(c.coverageAnalysis, 'off', 'the command runner cannot say which test covers a mutant');
  assert.deepEqual(c.commandRunner, { command: 'npm test' });
  assert.deepEqual(strykerConfig({}, { ...plan, command: "node --test 'dist/**/*.test.js'" }).commandRunner, { command: "node --test 'dist/**/*.test.js'" });
  const own = strykerConfig({ buildCommand: 'tsc -p .', commandRunner: { command: 'node --test dist' } }, { ...plan, command: 'npm test' });
  assert.deepEqual(own.commandRunner, { command: 'node --test dist' }, "the project's own Stryker config wins");
  assert.equal(own.buildCommand, 'tsc -p .');
});

test('tsOutput reads outDir and rootDir from tsconfig.json, comments and trailing commas allowed', () => {
  assert.equal(tsOutput(project({})), undefined);
  assert.equal(tsOutput(project({ 'tsconfig.json': '{ "compilerOptions": { "strict": true } }' })), undefined);
  assert.equal(tsOutput(project({ 'tsconfig.json': 'not json' })), undefined);
  const jsonc = '{\n  // build\n  "compilerOptions": { /* out */ "outDir": "dist", "rootDir": ".", },\n}\n';
  assert.deepEqual(tsOutput(project({ 'tsconfig.json': jsonc })), { outDir: 'dist', rootDir: '.' });
});

test('forget deletes what tsc compiled from a set-aside test, so a compiled-tests runner no longer runs it', () => {
  const root = project({
    'tsconfig.json': '{ "compilerOptions": { "outDir": "dist", "rootDir": "." } }',
    'dist/test/a.test.js': '',
    'dist/test/a.test.js.map': '',
    'dist/test/a.test.d.ts': '',
    'dist/test/b.test.js': '',
    'dist/src/a.js': '',
    'dist/test/c.test.mjs': '',
  });
  assert.deepEqual(compiledCopies(root, 'test/a.test.ts').map((f) => f.slice(root.length + 1)).sort(), ['dist/test/a.test.d.ts', 'dist/test/a.test.js', 'dist/test/a.test.js.map']);
  assert.deepEqual(compiledCopies(root, 'test/c.test.mts').map((f) => f.slice(root.length + 1)), ['dist/test/c.test.mjs']);
  assert.deepEqual(compiledCopies(root, 'test/a.test.js'), [], 'plain JavaScript is not compiled');
  assert.deepEqual(compiledCopies(root, '../elsewhere/a.test.ts'), []);
  forgetTypescript(root, ['test/a.test.ts', 'src/a.ts']);
  assert.equal(existsSync(join(root, 'dist/test/a.test.js')), false);
  assert.equal(existsSync(join(root, 'dist/test/a.test.d.ts')), false);
  assert.equal(existsSync(join(root, 'dist/test/b.test.js')), true, 'other tests stay');
  assert.equal(existsSync(join(root, 'dist/src/a.js')), true, 'only test files are forgotten');
  assert.ok(adapter.forget === forgetTypescript, 'the adapter forgets compiled copies');

  const noRootDir = project({ 'tsconfig.json': '{ "compilerOptions": { "outDir": "build" } }', 'build/a.test.js': '' });
  assert.deepEqual(compiledCopies(noRootDir, 'src/a.test.ts').map((f) => f.slice(noRootDir.length + 1)), ['build/a.test.js'], "tsc's common folder may be src/");
  assert.deepEqual(compiledCopies(project({}), 'test/a.test.ts'), [], 'no tsconfig, nothing compiled');
});
