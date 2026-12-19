import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { packageDir, suggestTestPath, typescriptAdapter as adapter } from '../../src/adapters/typescript.js';

const made: string[] = [];
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** A throwaway project: path -> contents. */
function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'cw-ts-paths-'));
  made.push(root);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

/** The existence check the adapter itself uses: a repo-relative path joined onto the root. */
const onDisk =
  (root: string) =>
  (f: string): boolean =>
    existsSync(join(root, f));

/** An in-memory repo: only the listed files exist. */
const only =
  (...files: string[]) =>
  (f: string): boolean =>
    files.includes(f);

const PKG = '{"name":"x"}';

// --- packageDir ---

test('packageDir finds the workspace package that holds the source', () => {
  const exists = only('packages/a/package.json', 'packages/b/package.json');
  assert.equal(packageDir('packages/b/src/index.ts', exists), 'packages/b');
  assert.equal(packageDir('packages/a/index.ts', exists), 'packages/a');
  assert.equal(packageDir('packages/a/src/deep/nested/util.ts', exists), 'packages/a');
});

test('packageDir picks the nearest package when packages are nested', () => {
  const exists = only('apps/web/package.json', 'apps/web/plugins/seo/package.json');
  assert.equal(packageDir('apps/web/plugins/seo/src/meta.ts', exists), 'apps/web/plugins/seo');
  assert.equal(packageDir('apps/web/src/page.ts', exists), 'apps/web');
});

test('packageDir counts a package.json in the source folder itself', () => {
  assert.equal(packageDir('libs/core/index.ts', only('libs/core/package.json')), 'libs/core');
});

test('packageDir asks only about package.json files in folders above the source', () => {
  const asked: string[] = [];
  packageDir('packages/b/src/index.ts', (f) => {
    asked.push(f);
    return false;
  });
  assert.deepEqual(asked, ['packages/b/src/package.json', 'packages/b/package.json', 'packages/package.json']);
});

test('packageDir is undefined when no folder above the source has a package.json', () => {
  assert.equal(packageDir('src/lib/util.ts', only('package.json')), undefined);
  assert.equal(packageDir('src/lib/util.ts', () => false), undefined);
});

test('packageDir never counts the repo root, even though its package.json exists on disk', () => {
  const root = project({ 'package.json': PKG, 'index.ts': '' });
  assert.equal(packageDir('index.ts', onDisk(root)), undefined);
  assert.equal(packageDir('src/a.ts', onDisk(root)), undefined);
  // Whatever answers the check, a root-level source has no folder to look in.
  assert.equal(packageDir('index.ts', () => true), undefined);
});

// --- suggestTestPath in a workspace ---

test("suggestTestPath never sends index.ts to another package's index.test.ts", () => {
  const all = ['packages/a/src/index.test.ts', 'packages/b/src/util.spec.ts'];
  const exists = only('packages/a/package.json', 'packages/b/package.json', ...all);
  // Only packages/b's own tests count: no existing index test there, and its one test is a .spec.
  assert.deepEqual(suggestTestPath('packages/b/src/index.ts', all, exists), { path: 'packages/b/src/index.spec.ts' });
});

test("suggestTestPath uses the existing test in the source's own package, not a namesake elsewhere", () => {
  const all = ['packages/a/src/index.test.ts', 'packages/b/test/index.test.ts'];
  const exists = only('packages/a/package.json', 'packages/b/package.json', ...all);
  assert.deepEqual(suggestTestPath('packages/b/src/index.ts', all, exists), {
    path: 'packages/b/test/index.catchwright.test.ts',
    existing: 'packages/b/test/index.test.ts',
  });
});

test('suggestTestPath with no tests in the package falls back to a fresh .test file next to the source', () => {
  const all = ['packages/a/src/index.spec.ts', 'packages/a/src/other.spec.ts'];
  const exists = only('packages/a/package.json', 'packages/b/package.json', ...all);
  assert.deepEqual(suggestTestPath('packages/b/src/index.ts', all, exists), { path: 'packages/b/src/index.test.ts' });
});

test('suggestTestPath does not treat a package whose name only starts the same as the same package', () => {
  const all = ['packages/ab/src/index.spec.ts', 'packages/a/src/util.test.ts'];
  const exists = only('packages/a/package.json', 'packages/ab/package.json', ...all);
  assert.deepEqual(suggestTestPath('packages/a/src/index.ts', all, exists), { path: 'packages/a/src/index.test.ts' });
});

test('suggestTestPath outside any workspace package still looks at every test in the repo', () => {
  const all = ['packages/a/src/index.test.ts', 'src/util.spec.ts'];
  const exists = only('package.json', 'packages/a/package.json', ...all);
  assert.deepEqual(suggestTestPath('src/index.ts', all, exists), {
    path: 'packages/a/src/index.catchwright.test.ts',
    existing: 'packages/a/src/index.test.ts',
  });
});

test("a root-level source keeps the repo's tests even though the root package.json exists", () => {
  const root = project({ 'package.json': PKG, 'index.ts': '', 'index.test.ts': '' });
  assert.deepEqual(suggestTestPath('index.ts', ['index.test.ts'], onDisk(root)), {
    path: 'index.catchwright.test.ts',
    existing: 'index.test.ts',
  });
});

test("testGuide in a pnpm workspace points each source at its own package's test", () => {
  const root = project({
    'package.json': PKG,
    'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
    'packages/a/package.json': PKG,
    'packages/a/src/index.ts': '',
    'packages/a/src/index.test.ts': "import { a } from './index.js';\n",
    'packages/b/package.json': PKG,
    'packages/b/src/index.ts': '',
  });
  const guide = adapter.testGuide(root, ['packages/b/src/index.ts', 'packages/a/src/index.ts']);
  assert.match(guide, /^- packages\/b\/src\/index\.ts: packages\/b\/src\/index\.test\.ts$/m);
  assert.match(
    guide,
    /^- packages\/a\/src\/index\.ts: packages\/a\/src\/index\.catchwright\.test\.ts \(existing tests: packages\/a\/src\/index\.test\.ts, read it first\)$/m,
  );
});

test('testGuide for a root-level source in a project with a package.json reports its existing test', () => {
  const root = project({ 'package.json': PKG, 'index.js': '', 'index.test.js': "const x = require('./index.js');\n" });
  const guide = adapter.testGuide(root, ['index.js']);
  assert.match(guide, /^- index\.js: index\.catchwright\.test\.js \(existing tests: index\.test\.js, read it first\)$/m);
});
