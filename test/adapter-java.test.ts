import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LINE_FILTER_SOURCE,
  PIT_JUNIT5_VERSION,
  PIT_VERSION,
  describeSource,
  forgetJava,
  staleTestClasses,
  tidyJava,
  frameworkOf,
  groupByModule,
  isJavaTestFile,
  javaAdapter,
  javaBuildError,
  javaNoTestsRan,
  javaTestCommand,
  lineFilterEntries,
  mapPitStatus,
  mavenProgram,
  moduleDirs,
  moduleOf,
  ownsJava,
  packageOf,
  parsePitXml,
  pitArgs,
  pitSourceKey,
  pitTargets,
  platformVersion,
  selectTestArgs,
  shortMutator,
  splitClasspath,
  testClassName,
  testStyle,
  toMutants,
  toolsPom,
  topLevelTypes,
} from '../src/adapters/java.js';
import type { AdapterContext, ChangedLines } from '../src/types.js';

// Fixtures live in the source tree; tests run from dist/test.
const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test', 'fixtures', 'java');
const fixture = (name: string): string => readFileSync(join(FIXTURES, name), 'utf8');

/** A throwaway project tree: paths -> contents. */
function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'cw-java-test-'));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

function ctx(root: string, overrides: AdapterContext['overrides'] = {}): AdapterContext {
  return { root, timeoutMs: 1000, overrides, log: () => undefined };
}

const MULTI = {
  'pom.xml': '<project/>',
  'core/pom.xml': '<project/>',
  'core/src/main/java/com/acme/Calc.java': 'package com.acme;\npublic class Calc {}\nclass Helper {}\n',
  'core/src/test/java/com/acme/CalcTest.java': 'package com.acme;\nimport org.junit.jupiter.api.Test;\nimport static org.assertj.core.api.Assertions.assertThat;\nclass CalcTest {}\n',
  'web/pom.xml': '<project/>',
  'web/src/main/java/com/acme/web/Page.java': '/* package not.this; */\npackage com.acme.web;\nclass Page {}\n',
};

test('owns .java files only', () => {
  assert.equal(ownsJava('src/main/java/a/B.java'), true);
  assert.equal(ownsJava('src/main/kotlin/a/B.kt'), false);
  assert.equal(javaAdapter.owns('pom.xml'), false);
});

test('isTestFile follows Maven test roots, then surefire name patterns', () => {
  assert.equal(isJavaTestFile('src/test/java/a/FooTest.java'), true);
  assert.equal(isJavaTestFile('core/src/test/java/a/Helpers.java'), true);
  assert.equal(isJavaTestFile('src/test/java11/a/Foo.java'), true);
  assert.equal(isJavaTestFile('src/it/java/a/FooIT.java'), true);
  assert.equal(isJavaTestFile('src/integrationTest/java/a/Foo.java'), true);
  assert.equal(isJavaTestFile('src/main/java/a/TestUtils.java'), false);
  assert.equal(isJavaTestFile('src/main/java/a/Foo.java'), false);
  assert.equal(isJavaTestFile('lib/a/FooTest.java'), true);
  assert.equal(isJavaTestFile('lib/a/TestFoo.java'), true);
  assert.equal(isJavaTestFile('lib/a/FooTests.java'), true);
  assert.equal(isJavaTestFile('lib/a/FooTestCase.java'), true);
  assert.equal(isJavaTestFile('test/a/Fixture.java'), true);
  assert.equal(isJavaTestFile('lib/a/Foo.java'), false);
  assert.equal(isJavaTestFile('src/test/resources/a.json'), false);
});

test('moduleOf finds the nearest pom.xml, groupByModule groups by it', () => {
  const root = project(MULTI);
  try {
    assert.equal(moduleOf(root, 'core/src/main/java/com/acme/Calc.java'), 'core');
    assert.equal(moduleOf(root, 'web/src/main/java/com/acme/web/Page.java'), 'web');
    assert.equal(moduleOf(root, 'tools/Gen.java'), '.');
    const changed: ChangedLines = new Map([
      ['core/src/main/java/com/acme/Calc.java', [2]],
      ['web/src/main/java/com/acme/web/Page.java', [3]],
      ['core/src/main/java/com/acme/Other.java', [1]],
    ]);
    const groups = groupByModule(root, changed);
    assert.deepEqual([...groups.keys()], ['core', 'web']);
    assert.deepEqual([...(groups.get('core')?.keys() ?? [])], ['core/src/main/java/com/acme/Calc.java', 'core/src/main/java/com/acme/Other.java']);
    assert.deepEqual(moduleDirs(root).map((d) => d.slice(root.length)).sort(), ['', '/core', '/web']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('packageOf ignores comments; topLevelTypes lists secondary types', () => {
  assert.equal(packageOf('// package x;\n/* package y; */\npackage com.acme.math ;\n'), 'com.acme.math');
  assert.equal(packageOf('public class Main {}'), '');
  assert.deepEqual(topLevelTypes('package a;\npublic final class Calc {\n  class Inner {}\n}\nenum Mode {}\nrecord P(int x) {}\n', 'src/main/java/a/Calc.java'), ['Calc', 'Mode', 'P']);
});

test('describeSource finds the source root from the package', () => {
  const s = describeSource('core/src/main/java/com/acme/Calc.java', MULTI['core/src/main/java/com/acme/Calc.java']);
  assert.deepEqual(s, { file: 'core/src/main/java/com/acme/Calc.java', pkg: 'com.acme', types: ['Calc', 'Helper'], sourceRoot: 'core/src/main/java' });
  assert.equal(describeSource('Main.java', 'class Main {}').sourceRoot, '');
  assert.equal(describeSource('odd/place/Calc.java', 'package com.acme;').sourceRoot, 'odd/place');
});

test('pitTargets mutates each type and its nested classes, and runs every test in the module', () => {
  const sources = [describeSource('src/main/java/com/acme/Calc.java', 'package com.acme;\nclass Calc {}\n'), describeSource('Main.java', 'class Main {}')];
  assert.deepEqual(pitTargets(sources), {
    classes: ['Main', 'Main$*', 'com.acme.Calc', 'com.acme.Calc$*'],
    tests: ['*'],
  });
  assert.deepEqual(pitTargets([]), { classes: [], tests: [] });
  const changed: ChangedLines = new Map([
    ['src/main/java/com/acme/Calc.java', [3, 4]],
    ['Main.java', [1]],
  ]);
  assert.deepEqual(lineFilterEntries(sources, changed), ['com/acme/Calc.java:3', 'com/acme/Calc.java:4', 'Main.java:1']);
});

test('testClassName uses the fully qualified name under a test root', () => {
  assert.equal(testClassName('proto/src/test/java/com/google/gson/protobuf/functional/ProtosTest.java'), 'com.google.gson.protobuf.functional.ProtosTest');
  assert.equal(testClassName('src/test/java11/org/x/YTest.java'), 'org.x.YTest');
  assert.equal(testClassName('tests/FooTest.java'), 'FooTest');
});

test('testCommand: full suite, selected files across modules, user override', () => {
  const root = project(MULTI);
  try {
    const full = javaTestCommand(ctx(root));
    assert.equal(full.argv[0], 'mvn');
    assert.equal(full.argv.at(-1), 'test');
    assert.ok(full.argv.includes('-Denforcer.skip=true'));
    assert.equal(full.cwd, root);
    assert.equal(full.timeoutMs, 1000);

    const some = javaAdapter.testCommand(ctx(root), ['core/src/test/java/com/acme/CalcTest.java', 'web/src/test/java/com/acme/web/PageTest.java']);
    const i = some.argv.indexOf('-pl');
    assert.deepEqual(some.argv.slice(i, i + 3), ['-pl', 'core,web', '-am']);
    assert.ok(some.argv.includes('-Dtest=com.acme.CalcTest,com.acme.web.PageTest'));
    assert.ok(some.argv.includes('-Dsurefire.failIfNoSpecifiedTests=false'));

    const own = javaTestCommand(ctx(root, { test: ['./mvnw', 'verify'] }), ['core/src/test/java/com/acme/CalcTest.java']);
    assert.deepEqual(own.argv.slice(0, 2), ['./mvnw', 'verify']);
    assert.ok(own.argv.includes('-Dtest=com.acme.CalcTest'));
    assert.deepEqual(javaTestCommand(ctx(root, { test: ['make', 'test'] })).argv, ['make', 'test']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('selectTestArgs leaves out -pl for the root module; the wrapper wins over mvn', () => {
  const root = project({ 'pom.xml': '<project/>', mvnw: '#!/bin/sh\n', 'mvnw.cmd': '' });
  try {
    // A single-module project needs no leniency: surefire itself fails when the class isn't there.
    assert.deepEqual(selectTestArgs(root, ['src/test/java/a/BTest.java']), ['-Dtest=a.BTest']);
    assert.equal(mavenProgram(root), join(root, process.platform === 'win32' ? 'mvnw.cmd' : 'mvnw'));
    assert.equal(javaTestCommand(ctx(root)).argv[0], mavenProgram(root));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('selectTestArgs lets the other modules of a reactor build run no test', () => {
  const root = project({ 'pom.xml': '<project><modules><module>core</module></modules></project>', 'core/pom.xml': '<project/>' });
  try {
    const lenient = ['-Dsurefire.failIfNoSpecifiedTests=false', '-DfailIfNoTests=false'];
    assert.deepEqual(selectTestArgs(root, ['src/test/java/a/BTest.java']), ['-Dtest=a.BTest', ...lenient]);
    assert.deepEqual(selectTestArgs(root, ['core/src/test/java/a/CTest.java']), ['-pl', 'core', '-am', '-Dtest=a.CTest', ...lenient]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/** Maven output around surefire's per-module results, as `mvn -B test` prints it. */
function mavenRun(...summaries: string[]): { code: number; stdout: string; stderr: string; timedOut: boolean; ms: number } {
  const blocks = summaries.map((s) => `[INFO] Results:\n[INFO] \n[INFO] ${s}\n[INFO] `);
  return { code: 0, stdout: `[INFO] Scanning for projects...\n${blocks.join('\n')}\n[INFO] BUILD SUCCESS\n`, stderr: '', timedOut: false, ms: 1 };
}

test('javaNoTestsRan says when surefire ran none of the selected tests, and only then', () => {
  const ran = mavenRun('Tests run: 3, Failures: 0, Errors: 0, Skipped: 0');
  ran.stdout = `[INFO] Tests run: 3, Failures: 0, Errors: 0, Skipped: 0, Time elapsed: 0.05 s -- in com.acme.CalcTest\n${ran.stdout}`;
  assert.equal(javaNoTestsRan(ran), undefined);
  // -am upstream modules run nothing; the selected module's tests count.
  assert.equal(javaNoTestsRan(mavenRun('Tests run: 0, Failures: 0, Errors: 0, Skipped: 0', 'Tests run: 2, Failures: 0, Errors: 0, Skipped: 0')), undefined);
  assert.match(javaNoTestsRan(mavenRun('Tests run: 0, Failures: 0, Errors: 0, Skipped: 0')) ?? '', /ran none of the selected tests \(Tests run: 0, Skipped: 0\)/);
  assert.match(javaNoTestsRan(mavenRun('Tests run: 2, Failures: 0, Errors: 0, Skipped: 2')) ?? '', /Tests run: 2, Skipped: 2/);
  assert.match(javaNoTestsRan(mavenRun()) ?? '', /ran no test from the selected classes/);
  const colour = (t: string): string => `\u001b[1;32m${t}\u001b[m`;
  assert.equal(javaNoTestsRan({ ...ran, stdout: `[INFO] ${colour('Tests run: 1, Failures: 0, Errors: 0, Skipped: 0')}\n[INFO] ${colour('BUILD SUCCESS')}` }), undefined);
  // Quiet output (a user's -q) says nothing either way.
  assert.equal(javaNoTestsRan({ code: 0, stdout: '', stderr: '', timedOut: false, ms: 1 }), undefined);
  assert.equal(javaAdapter.noTestsRan?.(mavenRun()), javaNoTestsRan(mavenRun()));
});

test('javaBuildError spots any compile goal failing, and not failing tests', () => {
  const r = (stdout: string) => ({ code: 1, stdout, stderr: '', timedOut: false, ms: 1 });
  assert.equal(javaBuildError(r('[ERROR] COMPILATION ERROR :')), true);
  assert.equal(javaBuildError(r('[ERROR] Failed to execute goal org.apache.maven.plugins:maven-compiler-plugin:3.13.0:testCompile (default-testCompile) on project x: Compilation failure')), true);
  assert.equal(javaBuildError(r('[ERROR] Failed to execute goal org.jetbrains.kotlin:kotlin-maven-plugin:1.9.24:test-compile (test-compile) on project x: Compilation error. See log for more details')), true);
  assert.equal(javaBuildError(r('[ERROR] Failed to execute goal org.apache.maven.plugins:maven-compiler-plugin:4.0.0-beta-1:compile (default-compile) on project x: Cannot compile')), true);
  assert.equal(javaBuildError(r('[ERROR] Tests run: 3, Failures: 1\n[ERROR] Failed to execute goal org.apache.maven.plugins:maven-surefire-plugin:3.2.5:test (default-test) on project x: There are test failures.')), false);
});

test('mapPitStatus maps every PIT status', () => {
  assert.equal(mapPitStatus('KILLED'), 'killed');
  assert.equal(mapPitStatus('SURVIVED'), 'survived');
  assert.equal(mapPitStatus('NO_COVERAGE'), 'no_coverage');
  assert.equal(mapPitStatus('TIMED_OUT'), 'timeout');
  for (const s of ['NON_VIABLE', 'MEMORY_ERROR', 'RUN_ERROR', 'NOT_STARTED', 'STARTED']) assert.equal(mapPitStatus(s), 'error');
});

test('parsePitXml reads a recorded PIT 1.31 report', () => {
  const pit = parsePitXml(fixture('gson-proto-mutations.xml'));
  assert.equal(pit.length, 5);
  assert.deepEqual(pit[0], {
    status: 'KILLED',
    sourceFile: 'ProtoTypeAdapter.java',
    mutatedClass: 'com.google.gson.protobuf.ProtoTypeAdapter',
    mutatedMethod: 'getCustSerializedName',
    methodDescription: '(Lcom/google/protobuf/Descriptors$FieldDescriptor;)Ljava/lang/String;',
    line: 361,
    mutator: 'org.pitest.mutationtest.engine.gregor.mutators.RemoveConditionalMutator_EQUAL_ELSE',
    indexes: '43',
    description: 'removed conditional - replaced equality check with false',
  });
});

test('toMutants maps classes to repo files with stable ids', () => {
  const file = 'proto/src/main/java/com/google/gson/protobuf/ProtoTypeAdapter.java';
  const pit = parsePitXml(fixture('gson-proto-mutations.xml'));
  const files = new Map([['com/google/gson/protobuf/ProtoTypeAdapter.java', file]]);
  const mutants = toMutants(pit, files);
  assert.equal(mutants.length, 5);
  assert.ok(mutants.every((m) => m.file === file && m.status === 'killed'));
  assert.deepEqual(mutants.map((m) => m.line), [202, 361, 361, 362, 364]);
  const first = mutants[0];
  assert.equal(first?.id, `${file}:202:setShouldUseJsonNameFieldOption@9:NullReturnValsMutator`);
  assert.equal(first?.mutator, 'NullReturnValsMutator');
  assert.match(first?.replacement ?? '', /replaced return value with null/);
  assert.deepEqual(toMutants(pit, files), mutants);
});

test('toMutants covers statuses, nested and default-package classes, entities, duplicates', () => {
  const files = new Map([
    ['com/acme/math/Calc.java', 'src/main/java/com/acme/math/Calc.java'],
    ['Main.java', 'src/main/java/Main.java'],
  ]);
  const mutants = toMutants(parsePitXml(fixture('statuses-mutations.xml')), files);
  const byLine = new Map(mutants.map((m) => [`${m.file}:${m.line}`, m]));
  assert.equal(mutants.length, 8);
  assert.equal(byLine.get('src/main/java/com/acme/math/Calc.java:10')?.status, 'survived');
  const nested = byLine.get('src/main/java/com/acme/math/Calc.java:22');
  assert.equal(nested?.status, 'no_coverage');
  assert.equal(nested?.replacement, 'replaced boolean return with true for com/acme/math/Calc$Inner::lambda$run$0 & a <b> "c"');
  assert.equal(byLine.get('src/main/java/com/acme/math/Calc.java:30')?.status, 'timeout');
  for (const l of [31, 40, 41]) assert.equal(byLine.get(`src/main/java/com/acme/math/Calc.java:${l}`)?.status, 'error');
  const main = mutants.filter((m) => m.file === 'src/main/java/Main.java').map((m) => m.id);
  assert.deepEqual(main, ['src/main/java/Main.java:3:main@3:VoidMethodCallMutator', 'src/main/java/Main.java:3:main@3:VoidMethodCallMutator#2']);
});

test('pitSourceKey and shortMutator', () => {
  assert.equal(pitSourceKey('com.acme.Calc$Inner', 'Calc.java'), 'com/acme/Calc.java');
  assert.equal(pitSourceKey('Main', 'Main.java'), 'Main.java');
  assert.equal(shortMutator('org.pitest.mutationtest.engine.gregor.mutators.returns.NullReturnValsMutator'), 'NullReturnValsMutator');
  assert.equal(shortMutator('MathMutator'), 'MathMutator');
});

test('platformVersion and frameworkOf read recorded test classpaths', () => {
  const jsoup = splitClasspath(fixture('jsoup-test-cp.txt'), ':');
  assert.equal(platformVersion(jsoup), '1.14.4');
  assert.equal(frameworkOf(jsoup), 'junit5');
  const gson = splitClasspath(fixture('gson-proto-test-cp.txt'), ':');
  assert.ok(gson.length > 5);
  assert.ok(gson.every((e) => e.startsWith('/')));
  assert.equal(platformVersion(gson), undefined);
  assert.equal(frameworkOf(gson), 'junit4');
  assert.equal(frameworkOf(['/r/org/testng/testng/7.10.2/testng-7.10.2.jar']), 'testng');
  assert.equal(frameworkOf(['/r/x/y-1.jar']), 'unknown');
});

test('splitClasspath handles both path separators', () => {
  assert.deepEqual(splitClasspath('C:\\m2\\a.jar;C:\\m2\\b.jar\r\n', ';'), ['C:\\m2\\a.jar', 'C:\\m2\\b.jar']);
  assert.deepEqual(splitClasspath('/a.jar:/b.jar\n', ':'), ['/a.jar', '/b.jar']);
  assert.deepEqual(splitClasspath('', ':'), []);
});

test('toolsPom adds the JUnit 5 plugin and a matching launcher only when needed', () => {
  const junit4 = toolsPom(undefined, false);
  assert.match(junit4, new RegExp(`pitest-command-line</artifactId><version>${PIT_VERSION.replace(/\./g, '\\.')}<`));
  assert.doesNotMatch(junit4, /junit5|launcher/);
  const junit5 = toolsPom('1.14.4', false);
  assert.match(junit5, new RegExp(`pitest-junit5-plugin</artifactId><version>${PIT_JUNIT5_VERSION.replace(/\./g, '\\.')}<`));
  assert.match(junit5, /junit-platform-launcher<\/artifactId><version>1\.14\.4</);
  assert.doesNotMatch(toolsPom('1.14.4', true), /launcher/);
});

test('pitArgs passes the plan to PIT with XML output outside the repo', () => {
  const args = pitArgs({
    reportDir: '/tmp/r',
    targetClasses: ['a.B', 'a.B$*'],
    targetTests: ['a.*'],
    sourceDirs: ['/p/src/main/java'],
    classPathFile: '/tmp/cp.txt',
    mutableCodePaths: ['/p/target/classes'],
    threads: 2,
  });
  const flag = (f: string): string | undefined => args[args.indexOf(f) + 1];
  assert.equal(args[0], 'org.pitest.mutationtest.commandline.MutationCoverageReport');
  assert.equal(flag('--reportDir'), '/tmp/r');
  assert.equal(flag('--targetClasses'), 'a.B,a.B$*');
  assert.equal(flag('--targetTests'), 'a.*');
  assert.equal(flag('--outputFormats'), 'XML');
  assert.equal(flag('--threads'), '2');
  assert.ok(args.includes('--timestampedReports=false'));
  assert.ok(args.includes('--failWhenNoMutations=false'));
});

test('the line filter reads its lines from the environment and filters', () => {
  assert.match(LINE_FILTER_SOURCE, /CATCHWRIGHT_PIT_LINES/);
  assert.match(LINE_FILTER_SOURCE, /InterceptorType\.FILTER/);
  assert.match(LINE_FILTER_SOURCE, /implements MutationInterceptorFactory/);
});

test('testStyle names the libraries existing tests import', () => {
  assert.deepEqual(testStyle(['import org.junit.jupiter.api.Test;\nimport static org.assertj.core.api.Assertions.assertThat;']), [
    'JUnit 5 (Jupiter: org.junit.jupiter.api.Test, Assertions)',
    'AssertJ assertions (assertThat)',
  ]);
  assert.deepEqual(testStyle(['import org.junit.Test;\nimport static com.google.common.truth.Truth.assertThat;\nimport org.mockito.Mockito;']), [
    'JUnit 4 (org.junit.Test, org.junit.Assert)',
    'Google Truth assertions (assertThat)',
    'Mockito',
  ]);
  assert.deepEqual(testStyle(['import junit.framework.TestCase;', 'import org.testng.annotations.Test;\nimport org.hamcrest.Matchers;']), [
    'JUnit 3 (junit.framework.TestCase)',
    'TestNG (not supported for mutation in v0.1)',
    'Hamcrest matchers',
  ]);
  assert.deepEqual(testStyle([]), []);
});

test('testGuide names the new test file, the style and how to run it', () => {
  const root = project(MULTI);
  try {
    const guide = javaAdapter.testGuide(root, ['core/src/main/java/com/acme/Calc.java', 'web/src/main/java/com/acme/web/Page.java']);
    assert.match(guide, /core\/src\/test\/java\/com\/acme\/CalcChangesTest\.java \(CalcTest\.java exists/);
    assert.match(guide, /web\/src\/test\/java\/com\/acme\/web\/PageTest\.java, package com\.acme\.web/);
    assert.match(guide, /JUnit 5/);
    assert.match(guide, /AssertJ/);
    assert.match(guide, /-pl core,web -am -Dtest=/);
    assert.match(guide, /only/i);
    assert.match(guide, /must not end in IT: like surefire, the mutation run skips/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('testGuide for a root project without tests suggests a default', () => {
  const root = project({ 'pom.xml': '<project/>', 'src/main/java/Main.java': 'class Main {}' });
  try {
    const guide = javaAdapter.testGuide(root, ['src/main/java/Main.java']);
    assert.match(guide, /add src\/test\/java\/MainTest\.java, package \(default\)/);
    assert.match(guide, /No existing tests found/);
    assert.match(guide, /mvn -B test -Dtest=/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('detect needs a pom.xml; a Gradle build is named as found but not supported', async () => {
  const maven = project({ 'pom.xml': '<project/>' });
  const gradle = project({ 'build.gradle.kts': '' });
  try {
    assert.equal(javaAdapter.detect(maven), true);
    assert.equal(javaAdapter.detect(gradle), false);
    assert.match(javaAdapter.notDetected?.(gradle) ?? '', /Gradle build found; only Maven projects are supported in 0\.1/);
    assert.equal(javaAdapter.notDetected?.(maven), undefined);
    const mavenChecks = await javaAdapter.tools(ctx(maven));
    assert.deepEqual(mavenChecks.map((c) => c.name), ['mvn', 'java', 'javac']);
    assert.ok(mavenChecks.every((c) => c.install.length > 0));
  } finally {
    rmSync(maven, { recursive: true, force: true });
    rmSync(gradle, { recursive: true, force: true });
  }
});

test('mutate with nothing changed runs no tool and leaves the tree alone', async () => {
  const root = project({ 'pom.xml': '<project/>' });
  try {
    const run = await javaAdapter.mutate(ctx(root), new Map());
    assert.equal(run.tool, `pitest ${PIT_VERSION}`);
    assert.deepEqual(run.mutants, []);
    assert.equal(javaAdapter.mutationTool, 'pitest');
    assert.equal(javaAdapter.lang, 'java');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('mutate reports a failed Maven build and leaves the tree alone', async () => {
  const root = project({ 'pom.xml': 'not a pom', 'src/main/java/a/B.java': 'package a;\nclass B {}\n' });
  try {
    await assert.rejects(javaAdapter.mutate(ctx(root), new Map([['src/main/java/a/B.java', [2]]])), /java: maven build of \. failed|ENOENT|timed out/);
    assert.deepEqual(readdirSync(root).sort(), ['pom.xml', 'src']);
    // A changed file that is gone has nothing to mutate, so no build runs.
    const run = await javaAdapter.mutate(ctx(root), new Map([['src/main/java/a/Gone.java', [1]]]));
    assert.deepEqual(run.mutants, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

/**
 * Stand-ins for Maven and PIT, so the whole mutate pipeline runs on a machine without Java:
 * the wrapper writes the classpath file it is asked for and the build output; "java" copies a recorded report.
 */
const FAKE_MVNW = `#!/bin/sh
for a in "$@"; do case "$a" in -Dmdep.outputFile=*) out="\${a#-Dmdep.outputFile=}";; esac; done
printf '/m2/junit/junit/4.13.2/junit-4.13.2.jar:/m2/x/y.jar' > "$out"
mkdir -p target/classes/META-INF/versions/11 && touch .flattened-pom.xml
`;
const fakeJava = (report: string): string => `#!/bin/sh
[ "$1" = fail ] && { echo "PIT blew up" >&2; exit 3; }
[ -n "$CATCHWRIGHT_PIT_LINES" ] && [ -f "$CATCHWRIGHT_PIT_LINES" ] || exit 4
while [ $# -gt 0 ]; do [ "$1" = --reportDir ] && dir="$2"; shift; done
mkdir -p "$dir" && cp "${report}" "$dir/mutations.xml"
`;

test('mutate runs build, PIT and the report end to end with stand-in tools', { skip: process.platform === 'win32' }, async () => {
  const calc = 'src/main/java/com/acme/math/Calc.java';
  const root = project({ 'pom.xml': '<project/>', mvnw: FAKE_MVNW, [calc]: 'package com.acme.math;\nclass Calc {}\n', 'src/main/java/Main.java': 'class Main {}\n' });
  const bin = mkdtempSync(join(tmpdir(), 'cw-java-bin-'));
  try {
    chmodSync(join(root, 'mvnw'), 0o755);
    writeFileSync(join(bin, 'java'), fakeJava(join(FIXTURES, 'statuses-mutations.xml')), { mode: 0o755 });
    const changed: ChangedLines = new Map([
      [calc, [10, 22, 30, 31, 40]],
      ['src/main/java/Main.java', [3]],
    ]);
    const logs: string[] = [];
    const c = { ...ctx(root, { mutate: [join(bin, 'java')] }), timeoutMs: 60_000, log: (m: string) => logs.push(m) };
    const run = await javaAdapter.mutate(c, changed);
    assert.deepEqual(
      run.mutants.map((m) => `${m.line}:${m.status}`),
      ['10:survived', '22:no_coverage', '30:timeout', '31:error', '40:error', '3:killed', '3:killed'],
    );
    assert.ok(logs.some((l) => /PIT on 2 file\(s\) in module \./.test(l)));
    assert.deepEqual(readdirSync(root).sort(), ['mvnw', 'pom.xml', 'src']);

    const failing = { ...c, overrides: { mutate: ['/bin/sh', join(bin, 'java'), 'fail'] } };
    await assert.rejects(javaAdapter.mutate(failing, changed), /PIT failed on \. \(exit 3\)[\s\S]*PIT blew up/);
    const truncated = join(bin, 'truncated.xml');
    writeFileSync(truncated, '<mutations><mutation status="KILLED"><sourceFile>Main.java</sourceFile></mutation>');
    writeFileSync(join(bin, 'java-trunc'), fakeJava(truncated), { mode: 0o755 });
    await assert.rejects(javaAdapter.mutate({ ...c, overrides: { mutate: [join(bin, 'java-trunc')] } }, changed), /PIT failed on \./);
    assert.deepEqual(readdirSync(root).sort(), ['mvnw', 'pom.xml', 'src']);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(bin, { recursive: true, force: true });
  }
});

test('forgetJava deletes the classes compiled from removed test sources, and only those', () => {
  const root = mkdtempSync(join(tmpdir(), 'cw-forget-'));
  try {
    writeFileSync(join(root, 'pom.xml'), '<project/>');
    mkdirSync(join(root, 'core'), { recursive: true });
    writeFileSync(join(root, 'core', 'pom.xml'), '<project/>');
    const dir = join(root, 'core', 'target', 'test-classes', 'org', 'x');
    mkdirSync(dir, { recursive: true });
    for (const f of ['GoneTest.class', 'GoneTest$Inner.class', 'GoneTest$1.class', 'GoneTests.class', 'KeptTest.class']) writeFileSync(join(dir, f), '');
    forgetJava(root, ['core/src/test/java/org/x/GoneTest.java', 'core/src/main/java/org/x/Main.java', 'notes.txt']);
    assert.deepEqual(readdirSync(dir).sort(), ['GoneTests.class', 'KeptTest.class']);
    forgetJava(root, ['src/test/java/org/none/NoTest.java']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('tidyJava deletes test classes no test source declares any more, and keeps the rest', () => {
  const root = mkdtempSync(join(tmpdir(), 'cw-tidy-'));
  const put = (rel: string, text = ''): void => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  };
  try {
    put('pom.xml', '<project/>');
    put('src/main/java/org/x/Main.java', 'package org.x;\npublic class Main {}\n');
    put('src/test/java/org/x/KeptTest.java', 'package org.x;\npublic class KeptTest {}\nclass Helper {}\n');
    put('src/it/java/org/x/WireIT.java', 'package org.x;\nclass WireIT {}\n');
    put('target/generated-test-sources/test-annotations/org/x/Gen.java', 'package org.x;\nclass Gen {}\n');
    const out = 'target/test-classes/org/x/';
    for (const f of ['KeptTest.class', 'KeptTest$1.class', 'Helper.class', 'WireIT.class', 'Gen.class', 'GoneTest.class', 'GoneTest$Inner.class']) put(out + f);
    put('target/test-classes/fixture.txt', 'x');
    put('target/classes/org/x/Orphan.class');
    assert.deepEqual(staleTestClasses(root, '.').map((f) => f.slice(root.length + 1)).sort(), [`${out}GoneTest$Inner.class`, `${out}GoneTest.class`]);
    assert.equal(tidyJava(root, ['src/main/java/org/x/Main.java']).length, 2);
    assert.deepEqual(readdirSync(join(root, out)).sort(), ['Gen.class', 'Helper.class', 'KeptTest$1.class', 'KeptTest.class', 'WireIT.class']);
    assert.ok(readdirSync(join(root, 'target', 'classes', 'org', 'x')).includes('Orphan.class'));
    put(out + 'GoneTest.class');
    put('src/test/kotlin/org/x/KtTest.kt', 'package org.x\nclass KtTest\n');
    assert.deepEqual(staleTestClasses(root, '.'), [], 'Kotlin tests compile to the same place, so nothing is touched');
    assert.deepEqual(staleTestClasses(join(root, 'none'), '.'), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('javaNoTestsRan: surefire failing because -Dtest matched nothing is "no test ran", not a failing test', () => {
  const out = ['[ERROR] Failed to execute goal org.apache.maven.plugins:maven-surefire-plugin:3.2.5:test (default-test) on project x: No tests matching pattern "com.x.FooTest" were executed! (Set -Dsurefire.failIfNoSpecifiedTests=false to ignore this error.)'].join('\n');
  assert.match(javaNoTestsRan({ code: 1, stdout: out, stderr: '', timedOut: false, ms: 1 }) ?? '', /surefire ran no test: No tests matching pattern/);
  assert.equal(javaNoTestsRan({ code: 1, stdout: '[ERROR] Tests run: 2, Failures: 1, Errors: 0, Skipped: 0\nBUILD FAILURE', stderr: '', timedOut: false, ms: 1 }), undefined);
});
