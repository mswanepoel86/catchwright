// Java adapter: Maven builds (single or multi-module), JUnit 4 or 5, PIT for mutation testing.
// Gradle is not supported in v0.1: detect() is false for a Gradle-only project and tools() says why.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { exec, tailLines } from '../exec.js';
import type { Adapter, AdapterContext, ChangedLines, Cmd, ExecResult, Mutant, MutantStatus, MutationRun, ToolCheck } from '../types.js';
import { NAME, has, onChangedLines, readText, toolCheck, withOverride } from './util.js';

export const PIT_VERSION = '1.31.0';
export const PIT_JUNIT5_VERSION = '1.2.3';

/** Directories that hold test sources in Maven's layout, and in the common extra source sets. */
const TEST_ROOT = /(^|\/)src\/(test|it|integration-?test|test-?integration)\/(java|kotlin|groovy)\d*\//i;
const MAIN_ROOT = /(^|\/)src\/main\//;
const TEST_NAME = /^(Test\w*|\w+Tests?|\w+TestCase|\w+IT)\.java$/;
/** Flags that skip checks unrelated to compiling and testing, so a build for mutation stays fast. */
const BUILD_SKIPS = [
  '-Denforcer.skip=true',
  '-Dmaven.javadoc.skip=true',
  '-Dcheckstyle.skip=true',
  '-Dspotless.check.skip=true',
  '-Dspotbugs.skip=true',
  '-Dpmd.skip=true',
  '-Dcpd.skip=true',
  '-Djacoco.skip=true',
  '-Danimal.sniffer.skip=true',
  '-Drevapi.skip=true',
  '-Djapicmp.skip=true',
  '-Dlicense.skip=true',
  '-Drat.skip=true',
];

export function ownsJava(file: string): boolean {
  return file.endsWith('.java');
}

/** Test roots decide first; outside Maven's layout the usual surefire name patterns do. */
export function isJavaTestFile(file: string): boolean {
  if (!ownsJava(file)) return false;
  if (TEST_ROOT.test(file)) return true;
  if (MAIN_ROOT.test(file)) return false;
  return TEST_NAME.test(NAME.base(file)) || /(^|\/)tests?\//.test(file);
}

/** The repo-relative directory of the Maven module that holds `file` ('.' for the root project). */
export function moduleOf(root: string, file: string): string {
  let dir = NAME.dir(file);
  while (dir !== '') {
    if (existsSync(join(root, dir, 'pom.xml'))) return dir;
    dir = NAME.dir(dir);
  }
  return '.';
}

/**
 * Deletes the classes Maven compiled from removed test sources. Surefire runs whatever is in
 * target/test-classes, so a dropped test would otherwise still run, and fail, in the full suite.
 */
export function forgetJava(root: string, files: string[]): void {
  for (const file of files) {
    const m = TEST_ROOT.exec(file);
    if (!m || !file.endsWith('.java')) continue;
    const rel = file.slice(m.index + m[0].length, -'.java'.length);
    const mod = moduleOf(root, file);
    const dir = join(root, mod, 'target', 'test-classes', NAME.dir(rel));
    const base = NAME.base(rel);
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) if (f === `${base}.class` || f.startsWith(`${base}$`)) rmSync(join(dir, f), { force: true });
  }
}

/** Every file under dir, as paths relative to it; an absent dir gives none. */
function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return (readdirSync(dir, { recursive: true }) as string[]).filter((f) => statSync(join(dir, f)).isFile()).map((f) => f.split('\\').join('/'));
}

/**
 * Classes in a module's target/test-classes that no test source declares any more: a test file
 * deleted or renamed since the last build. Maven never removes them (with incremental compilation
 * off it doesn't know they were made), and Surefire and PIT run them, so the existing tests would
 * be credited with what a test that is gone used to catch. Returns none when the module has test
 * sources in another JVM language, which compile to the same place.
 */
export function staleTestClasses(root: string, mod: string): string[] {
  const modDir = join(root, mod);
  const out = join(modDir, 'target', 'test-classes');
  if (!existsSync(out)) return [];
  const sources = filesUnder(join(modDir, 'src'))
    .filter((f) => !f.startsWith('main/'))
    .map((f) => join(modDir, 'src', f))
    .concat(filesUnder(join(modDir, 'target', 'generated-test-sources')).map((f) => join(modDir, 'target', 'generated-test-sources', f)));
  if (sources.some((f) => /\.(?:kt|kts|groovy|scala)$/.test(f))) return [];
  const declared = new Set<string>();
  for (const f of sources.filter((x) => x.endsWith('.java'))) {
    const text = readText(f) ?? '';
    const pkg = packageOf(text).split('.').filter(Boolean).join('/');
    for (const t of topLevelTypes(text, f)) declared.add(pkg ? `${pkg}/${t}` : t);
  }
  return filesUnder(out)
    .filter((f) => f.endsWith('.class'))
    .filter((f) => !declared.has(f.slice(0, -'.class'.length).replace(/\$.*$/, '')))
    .map((f) => join(out, f));
}

/** Deletes stale test classes (see staleTestClasses) in the modules of the changed files; returns what it deleted. */
export function tidyJava(root: string, files: string[]): string[] {
  const mods = [...new Set(files.map((f) => moduleOf(root, f)))];
  const gone = mods.flatMap((m) => staleTestClasses(root, m));
  for (const f of gone) rmSync(f, { force: true });
  return gone;
}

/** The `package` a Java source declares, '' for the default package. */
export function packageOf(source: string): string {
  const noComments = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  return /^\s*package\s+([\w.]+)\s*;/m.exec(noComments)?.[1] ?? '';
}

/** Top-level type names in a source file; PIT names classes, not files, so secondary types need listing too. */
export function topLevelTypes(source: string, file: string): string[] {
  const names = new Set([NAME.base(file).replace(/\.java$/, '')]);
  const decl = /^(?:(?:public|final|abstract|sealed|non-sealed|strictfp)\s+)*(?:class|interface|enum|record|@interface)\s+(\w+)/gm;
  for (const m of source.matchAll(decl)) if (m[1]) names.add(m[1]);
  return [...names];
}

/** A fully qualified test class from its path when it sits under a test root, else its simple name. */
export function testClassName(file: string): string {
  const simple = NAME.base(file).replace(/\.java$/, '');
  const m = /(?:^|\/)src\/[^/]+\/java\d*\/(.+)\.java$/.exec(file);
  return m?.[1] ? m[1].replace(/\//g, '.') : simple;
}

/** The Maven launcher: the project's wrapper when it has one, so the build uses the version the project pins. */
export function mavenProgram(root: string): string {
  const wrapper = process.platform === 'win32' ? 'mvnw.cmd' : 'mvnw';
  return existsSync(join(root, wrapper)) ? join(root, wrapper) : 'mvn';
}

/** True when the root pom lists modules, so a build from the root runs more than one. */
function hasModules(root: string): boolean {
  return /<modules>/.test(readText(join(root, 'pom.xml')) ?? '');
}

/**
 * Surefire arguments that run only the given test files, building the modules they live in.
 * Whether the selected tests really ran is read from the output afterwards (javaNoTestsRan).
 */
export function selectTestArgs(root: string, files: string[]): string[] {
  const mods = [...new Set(files.map((f) => moduleOf(root, f)))];
  const args: string[] = [];
  if (!mods.includes('.')) args.push('-pl', mods.join(','), '-am');
  args.push(`-Dtest=${files.map(testClassName).join(',')}`);
  // Other modules in the build (upstream ones -am adds, or the root's modules) have none of these
  // tests; that must not fail the run. A single-module project needs no such leniency.
  if (mods.length > 1 || !mods.includes('.') || hasModules(root)) args.push('-Dsurefire.failIfNoSpecifiedTests=false', '-DfailIfNoTests=false');
  return args;
}

/** Terminal colour codes, which a user's own Maven command may leave in. */
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');

/** Surefire's summary line for a module (a per-class line goes on with ", Time elapsed"). */
const SUREFIRE_SUMMARY = /Tests run: (\d+), Failures: \d+, Errors: \d+, Skipped: (\d+)\r?$/gm;

/**
 * Why a passing run of selected test files proves nothing: surefire ran none of their tests (no
 * class matched, the class held no test the runner found, or every test was skipped). Undefined
 * when tests ran, or when the output is too quiet to tell (no surefire summary, no BUILD SUCCESS).
 */
export function javaNoTestsRan(r: ExecResult): string | undefined {
  const out = `${r.stdout}\n${r.stderr}`.replace(ANSI, '');
  // Surefire fails the build itself when -Dtest matches nothing (single-module projects run without the lenient flags).
  const none = /No tests matching pattern[^\n]*|No tests were executed[^\n]*|No tests to run[^\n]*/.exec(out);
  if (none) return `surefire ran no test: ${none[0].trim()}`;
  const totals = [...out.matchAll(SUREFIRE_SUMMARY)];
  if (totals.length === 0 && !/BUILD SUCCESS/.test(out)) return undefined;
  const run = totals.reduce((n, m) => n + Number(m[1]), 0);
  const skipped = totals.reduce((n, m) => n + Number(m[2]), 0);
  if (run - skipped > 0) return undefined;
  return totals.length === 0
    ? 'surefire ran no test from the selected classes (no class matched, or the runner found no test in it)'
    : `surefire ran none of the selected tests (Tests run: ${run}, Skipped: ${skipped})`;
}

export function javaTestCommand(ctx: AdapterContext, files?: string[]): Cmd {
  // The same skips as the mutation build: an enforcer JDK range or a style check on new test files says nothing about the tests.
  const base = [mavenProgram(ctx.root), '-B', ...BUILD_SKIPS, 'test'];
  if (files === undefined) return withOverride(ctx, 'test', base);
  return withOverride(ctx, 'test', base, selectTestArgs(ctx.root, files));
}

const STATUS: Record<string, MutantStatus> = {
  KILLED: 'killed',
  SURVIVED: 'survived',
  NO_COVERAGE: 'no_coverage',
  TIMED_OUT: 'timeout',
};

/** PIT's statuses; memory errors, run errors and non-viable (does not verify) mutants are errors. */
export function mapPitStatus(status: string): MutantStatus {
  return STATUS[status] ?? 'error';
}

function decodeXml(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function element(block: string, tag: string): string {
  const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(block);
  return m?.[1] === undefined ? '' : decodeXml(m[1].trim());
}

/** One `<mutation>` of PIT's mutations.xml, with the fields Catchwright uses. */
export interface PitMutation {
  status: string;
  sourceFile: string;
  mutatedClass: string;
  mutatedMethod: string;
  methodDescription: string;
  line: number;
  mutator: string;
  indexes: string;
  description: string;
}

/** Reads PIT's XML report (outputFormats XML) without an XML library: its shape is flat and fixed. */
export function parsePitXml(xml: string): PitMutation[] {
  const out: PitMutation[] = [];
  for (const m of xml.matchAll(/<mutation\b([^>]*)>([\s\S]*?)<\/mutation>/g)) {
    const attrs = m[1] ?? '';
    const body = m[2] ?? '';
    const indexes = [...body.matchAll(/<index>(\d+)<\/index>/g)].map((i) => i[1]).join('/');
    out.push({
      status: /\bstatus=['"](\w+)['"]/.exec(attrs)?.[1] ?? 'UNKNOWN',
      sourceFile: element(body, 'sourceFile'),
      mutatedClass: element(body, 'mutatedClass'),
      mutatedMethod: element(body, 'mutatedMethod'),
      methodDescription: element(body, 'methodDescription'),
      line: Number(element(body, 'lineNumber')),
      mutator: element(body, 'mutator'),
      indexes,
      description: element(body, 'description'),
    });
  }
  return out;
}

/** `org.pitest...returns.NullReturnValsMutator` -> `NullReturnValsMutator`; suffixes like `_EQUAL_ELSE` stay. */
export function shortMutator(mutator: string): string {
  return mutator.slice(mutator.lastIndexOf('.') + 1);
}

/** `pkg/path/File.java` as PIT reports a mutant's place: the class's package plus its source file name. */
export function pitSourceKey(mutatedClass: string, sourceFile: string): string {
  const dot = mutatedClass.lastIndexOf('.');
  const pkg = dot < 0 ? '' : mutatedClass.slice(0, dot).replace(/\./g, '/');
  return pkg === '' ? sourceFile : `${pkg}/${sourceFile}`;
}

/**
 * Turns PIT's mutations into Catchwright's, keeping those in the given files. `files` maps
 * `pkg/path/File.java` to the repo-relative path. The id holds the method and bytecode index,
 * because two mutants of one mutator can share a line (lambdas, chained calls).
 */
export function toMutants(pit: PitMutation[], files: Map<string, string>): Mutant[] {
  const seen = new Map<string, number>();
  const out: Mutant[] = [];
  for (const p of pit) {
    const file = files.get(pitSourceKey(p.mutatedClass, p.sourceFile));
    if (file === undefined || !Number.isFinite(p.line)) continue;
    const mutator = shortMutator(p.mutator);
    let id = `${file}:${p.line}:${p.mutatedMethod}@${p.indexes}:${mutator}`;
    const n = (seen.get(id) ?? 0) + 1;
    seen.set(id, n);
    if (n > 1) id += `#${n}`;
    const m: Mutant = { id, file, line: p.line, mutator, status: mapPitStatus(p.status) };
    if (p.description) m.replacement = p.description;
    out.push(m);
  }
  return out.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.id.localeCompare(b.id));
}

/** The JUnit Platform version on a test classpath, so PIT gets a launcher that matches it. */
export function platformVersion(classpath: string[]): string | undefined {
  for (const entry of classpath) {
    const m = /junit-platform-(?:commons|engine)-(\d[^/\\]*?)\.jar$/.exec(entry);
    if (m?.[1]) return m[1];
  }
  return undefined;
}

export type TestFramework = 'junit5' | 'junit4' | 'testng' | 'unknown';

/** Which runner PIT needs for this classpath. JUnit 4 is built into PIT; JUnit 5 needs its plugin. */
export function frameworkOf(classpath: string[]): TestFramework {
  if (platformVersion(classpath)) return 'junit5';
  if (classpath.some((e) => /[/\\]junit-4[^/\\]*\.jar$/.test(e))) return 'junit4';
  if (classpath.some((e) => /[/\\]testng-[^/\\]*\.jar$/.test(e))) return 'testng';
  return 'unknown';
}

/** A throwaway pom whose only job is to make Maven resolve PIT and its runner plugin. */
export function toolsPom(platform: string | undefined, launcherOnClasspath: boolean): string {
  const dep = (g: string, a: string, v: string): string =>
    `<dependency><groupId>${g}</groupId><artifactId>${a}</artifactId><version>${v}</version></dependency>`;
  const deps = [dep('org.pitest', 'pitest-command-line', PIT_VERSION)];
  if (platform) {
    deps.push(dep('org.pitest', 'pitest-junit5-plugin', PIT_JUNIT5_VERSION));
    // The plugin ships no launcher since 1.2.0; it must match the project's platform version.
    if (!launcherOnClasspath) deps.push(dep('org.junit.platform', 'junit-platform-launcher', platform));
  }
  return `<project xmlns="http://maven.apache.org/POM/4.0.0">
  <modelVersion>4.0.0</modelVersion>
  <groupId>catchwright.local</groupId><artifactId>pit-tools</artifactId><version>1</version>
  <dependencies>${deps.join('')}</dependencies>
</project>
`;
}

/** PIT's command line for one module, with every path outside the repo. */
export interface PitPlan {
  reportDir: string;
  targetClasses: string[];
  targetTests: string[];
  sourceDirs: string[];
  classPathFile: string;
  mutableCodePaths: string[];
  threads: number;
}

export function pitArgs(plan: PitPlan): string[] {
  return [
    'org.pitest.mutationtest.commandline.MutationCoverageReport',
    '--reportDir', plan.reportDir,
    '--targetClasses', plan.targetClasses.join(','),
    '--targetTests', plan.targetTests.join(','),
    '--sourceDirs', plan.sourceDirs.join(','),
    '--classPathFile', plan.classPathFile,
    '--mutableCodePaths', plan.mutableCodePaths.join(','),
    // STRONGER adds the "condition always true" removals: without them, reverting a guard a
    // fix added (the bug coming back) is never planted, and such fixes read as fully tested.
    '--mutators', 'STRONGER',
    '--outputFormats', 'XML',
    '--timestampedReports=false',
    '--threads', String(plan.threads),
    // Failsafe's integration tests usually need a running system; surefire never runs them either.
    // The agent's guide says so, since a kept test named *IT could never catch a mutant here.
    '--excludedTestClasses', '*IT',
    '--failWhenNoMutations=false',
  ];
}

/** One changed source file as PIT sees it. */
export interface JavaSource {
  file: string;
  pkg: string;
  types: string[];
  /** The directory the package path starts in, repo-relative. */
  sourceRoot: string;
}

export function describeSource(file: string, text: string): JavaSource {
  const pkg = packageOf(text);
  const pkgPath = pkg.replace(/\./g, '/');
  const dir = NAME.dir(file);
  const sourceRoot = pkgPath && dir.endsWith(pkgPath) ? dir.slice(0, dir.length - pkgPath.length).replace(/\/$/, '') : dir;
  return { file, pkg, types: topLevelTypes(text, file), sourceRoot };
}

/**
 * Classes to mutate (each type and its nested classes) and tests to run: every test in
 * the module. Integration tests usually live in another package (org.acme.integration)
 * and reach the changed class through the public API, so the package alone misses them.
 * PIT's per-test coverage still runs only the tests that reach each mutant.
 */
export function pitTargets(sources: JavaSource[]): { classes: string[]; tests: string[] } {
  const classes = new Set<string>();
  for (const s of sources) {
    const prefix = s.pkg ? `${s.pkg}.` : '';
    for (const t of s.types) {
      classes.add(`${prefix}${t}`);
      classes.add(`${prefix}${t}$*`);
    }
  }
  return { classes: [...classes].sort(), tests: sources.length > 0 ? ['*'] : [] };
}

/** Lines for the line filter plugin: `pkg/path/File.java:line`, PIT's own way of naming a place. */
export function lineFilterEntries(sources: JavaSource[], changed: ChangedLines): string[] {
  const out: string[] = [];
  for (const s of sources) {
    const key = pitSourceKey(s.pkg ? `${s.pkg}.X` : 'X', NAME.base(s.file));
    for (const l of changed.get(s.file) ?? []) out.push(`${key}:${l}`);
  }
  return out;
}

/** Groups changed files by the Maven module that builds them. */
export function groupByModule(root: string, changed: ChangedLines): Map<string, ChangedLines> {
  const out = new Map<string, ChangedLines>();
  for (const [file, lines] of changed) {
    const mod = moduleOf(root, file);
    const group = out.get(mod) ?? new Map<string, number[]>();
    group.set(file, lines);
    out.set(mod, group);
  }
  return out;
}

/**
 * A PIT interceptor that drops mutants off the changed lines before any test runs. PIT has no
 * line-range option of its own (that is a commercial add-on), and mutating whole classes then
 * throwing most results away would cost minutes on large files.
 */
export const LINE_FILTER_SOURCE = `package catchwright;

import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.*;
import org.pitest.bytecode.analysis.ClassTree;
import org.pitest.mutationtest.build.*;
import org.pitest.mutationtest.engine.*;
import org.pitest.plugin.Feature;

public class LineFilterFactory implements MutationInterceptorFactory {
  public String description() { return "Catchwright: keep mutants on changed lines only"; }

  public Feature provides() {
    return Feature.named("CWLINES").withOnByDefault(true).withDescription(description());
  }

  public MutationInterceptor createInterceptor(InterceptorParameters params) {
    final Set<String> keep = load();
    return new MutationInterceptor() {
      public InterceptorType type() { return InterceptorType.FILTER; }
      public void begin(ClassTree c) {}
      public void end() {}
      public Collection<MutationDetails> intercept(Collection<MutationDetails> ms, Mutater m) {
        if (keep == null) return ms;
        List<MutationDetails> out = new ArrayList<>();
        for (MutationDetails d : ms) {
          String pkg = d.getClassName().getPackage().asInternalName();
          String key = (pkg.isEmpty() ? "" : pkg + "/") + d.getFilename() + ":" + d.getLineNumber();
          if (keep.contains(key)) out.add(d);
        }
        return out;
      }
    };
  }

  private static Set<String> load() {
    String f = System.getenv("CATCHWRIGHT_PIT_LINES");
    if (f == null || f.isEmpty()) return null;
    try {
      Set<String> s = new HashSet<>();
      for (String l : Files.readAllLines(Paths.get(f))) if (!l.trim().isEmpty()) s.add(l.trim());
      return s;
    } catch (Exception e) {
      throw new RuntimeException(e);
    }
  }
}
`;

function pathSep(): string {
  return process.platform === 'win32' ? ';' : ':';
}

/** Entries of a classpath file written by dependency:build-classpath (platform path separator). */
export function splitClasspath(text: string, sep = pathSep()): string[] {
  return text
    .split(new RegExp(`[\\r\\n${sep}]+`))
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

async function run(ctx: AdapterContext, cmd: Cmd, what: string): Promise<ExecResult> {
  const r = await exec({ ...cmd, timeoutMs: ctx.timeoutMs });
  if (r.timedOut) throw new Error(`java: ${what} timed out after ${ctx.timeoutMs} ms`);
  if (r.code !== 0) throw new Error(`java: ${what} failed (exit ${r.code})\n${tailLines(r)}`);
  return r;
}

/** Compiles main and test classes of `mod` (and what it depends on) and writes its test classpath. */
async function buildModule(ctx: AdapterContext, mod: string, cpFile: string): Promise<string[]> {
  const argv = [mavenProgram(ctx.root), '-B', '-q', ...BUILD_SKIPS];
  if (mod !== '.') argv.push('-pl', mod, '-am');
  // With -am every module writes cpFile in reactor order; the requested module is built last.
  argv.push('test-compile', 'dependency:build-classpath', `-Dmdep.outputFile=${cpFile}`, '-Dmdep.includeScope=test');
  await run(ctx, { argv, cwd: ctx.root }, `maven build of ${mod}`);
  return splitClasspath(readText(cpFile) ?? '');
}

/** Resolves PIT (and the JUnit 5 plugin when needed) through Maven, so it comes from the user's repositories. */
async function resolveTools(ctx: AdapterContext, work: string, projectCp: string[]): Promise<string[]> {
  const dir = join(work, 'tools');
  mkdirSync(dir, { recursive: true });
  const launcherOnCp = projectCp.some((e) => /junit-platform-launcher-[^/\\]*\.jar$/.test(e));
  writeFileSync(join(dir, 'pom.xml'), toolsPom(platformVersion(projectCp), launcherOnCp));
  const out = join(dir, 'cp.txt');
  const argv = [mavenProgram(ctx.root), '-B', '-q', '-f', join(dir, 'pom.xml'), 'dependency:build-classpath', `-Dmdep.outputFile=${out}`];
  await run(ctx, { argv, cwd: dir }, 'resolving PIT through Maven');
  return splitClasspath(readText(out) ?? '');
}

/** Compiles the line filter; without javac PIT still runs, only slower, and results are filtered afterwards. */
async function buildLineFilter(ctx: AdapterContext, work: string, toolCp: string[]): Promise<string | undefined> {
  const src = join(work, 'filter-src', 'catchwright');
  const out = join(work, 'filter');
  mkdirSync(src, { recursive: true });
  mkdirSync(join(out, 'META-INF', 'services'), { recursive: true });
  writeFileSync(join(src, 'LineFilterFactory.java'), LINE_FILTER_SOURCE);
  writeFileSync(join(out, 'META-INF', 'services', 'org.pitest.mutationtest.build.MutationInterceptorFactory'), 'catchwright.LineFilterFactory\n');
  try {
    const argv = ['javac', '-nowarn', '--release', '11', '-d', out, '-cp', toolCp.join(pathSep()), join(src, 'LineFilterFactory.java')];
    const r = await exec({ argv, cwd: work, timeoutMs: ctx.timeoutMs });
    if (r.code === 0 && !r.timedOut) return out;
    ctx.log(`java: line filter did not compile, mutating whole classes instead\n${tailLines(r, 10)}`);
  } catch (e) {
    ctx.log(`java: javac not available for the line filter (${String(e)})`);
  }
  return undefined;
}

/** Multi-release jars keep newer classes under META-INF/versions/N; surefire-style setups add them after the base classes. */
function versionOverlays(classes: string): string[] {
  const dir = join(classes, 'META-INF', 'versions');
  return safeList(dir)
    .filter((v) => /^\d+$/.test(v))
    .sort((a, b) => Number(a) - Number(b))
    .map((v) => join(dir, v));
}

function readSources(ctx: AdapterContext, changed: ChangedLines): JavaSource[] {
  const out: JavaSource[] = [];
  for (const file of changed.keys()) {
    const text = readText(join(ctx.root, file));
    if (text !== undefined) out.push(describeSource(file, text));
  }
  return out;
}

async function mutateModule(ctx: AdapterContext, mod: string, changed: ChangedLines, work: string): Promise<Mutant[]> {
  mkdirSync(work, { recursive: true });
  const sources = readSources(ctx, changed);
  if (sources.length === 0) return [];
  const projectCp = await buildModule(ctx, mod, join(work, 'project-cp.txt'));
  const framework = frameworkOf(projectCp);
  if (framework === 'testng') throw new Error(`java: ${mod} uses TestNG, which Catchwright v0.1 does not support (JUnit 4 and 5 only)`);
  const modDir = join(ctx.root, mod);
  const classes = join(modDir, 'target', 'classes');
  if (!existsSync(classes)) throw new Error(`java: no compiled classes in ${classes}; a custom build directory is not supported in v0.1`);
  const overlays = versionOverlays(classes);
  const cpFile = join(work, 'pit-cp.txt');
  writeFileSync(cpFile, [join(modDir, 'target', 'test-classes'), classes, ...projectCp, ...overlays].join('\n') + '\n');
  const toolCp = await resolveTools(ctx, work, projectCp);
  const filter = await buildLineFilter(ctx, work, toolCp);
  const linesFile = join(work, 'lines.txt');
  writeFileSync(linesFile, lineFilterEntries(sources, changed).join('\n') + '\n');
  const targets = pitTargets(sources);
  const plan: PitPlan = {
    reportDir: join(work, 'report'),
    targetClasses: targets.classes,
    targetTests: targets.tests,
    sourceDirs: [...new Set(sources.map((s) => join(ctx.root, s.sourceRoot)))],
    classPathFile: cpFile,
    mutableCodePaths: [classes, ...overlays],
    threads: Math.max(1, Math.min(4, availableParallelism() - 1)),
  };
  const cp = filter ? [...toolCp, filter] : toolCp;
  const cmd = withOverride(ctx, 'mutate', ['java'], ['-cp', cp.join(pathSep()), ...pitArgs(plan)]);
  // Minions run with the module as working directory, as surefire runs its tests.
  const r = await exec({ ...cmd, cwd: modDir, env: { CATCHWRIGHT_PIT_LINES: linesFile }, timeoutMs: ctx.timeoutMs });
  const xml = readText(join(plan.reportDir, 'mutations.xml'));
  if (r.timedOut) throw new Error(`java: PIT timed out after ${ctx.timeoutMs} ms on ${mod}`);
  if (r.code !== 0 || xml === undefined || !/<\/mutations>|<mutations\b[^>]*\/>/.test(xml)) {
    throw new Error(`java: PIT failed on ${mod} (exit ${r.code})\n${tailLines(r)}`);
  }
  const keys = new Map(sources.map((s) => [pitSourceKey(s.pkg ? `${s.pkg}.X` : 'X', NAME.base(s.file)), s.file]));
  return toMutants(parsePitXml(xml), keys);
}

/** Directories that hold a pom.xml, so build output Maven adds next to them can be found and removed. */
export function moduleDirs(root: string, depth = 6): string[] {
  const out: string[] = [];
  const walk = (dir: string, left: number): void => {
    if (existsSync(join(dir, 'pom.xml'))) out.push(dir);
    if (left === 0) return;
    for (const name of safeList(dir)) {
      if (name.startsWith('.') || name === 'target' || name === 'node_modules' || name === 'src') continue;
      const p = join(dir, name);
      if (isDir(p)) walk(p, left - 1);
    }
  };
  walk(root, depth);
  return out;
}

function safeList(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** What each module directory holds now, to remove only what the build adds (target/, flattened poms). */
function snapshot(root: string): Map<string, Set<string>> {
  return new Map(moduleDirs(root).map((d) => [d, new Set(safeList(d))]));
}

function removeAdded(before: Map<string, Set<string>>): void {
  for (const [dir, names] of before) {
    for (const name of safeList(dir)) if (!names.has(name)) rmSync(join(dir, name), { recursive: true, force: true });
  }
}

async function javaMutate(ctx: AdapterContext, changed: ChangedLines): Promise<MutationRun> {
  const started = Date.now();
  const work = mkdtempSync(join(tmpdir(), 'catchwright-pit-'));
  const before = snapshot(ctx.root);
  const mutants: Mutant[] = [];
  try {
    let i = 0;
    for (const [mod, lines] of groupByModule(ctx.root, changed)) {
      ctx.log(`java: PIT on ${lines.size} file(s) in module ${mod}`);
      mutants.push(...(await mutateModule(ctx, mod, lines, join(work, String(i++)))));
    }
  } finally {
    removeAdded(before);
    rmSync(work, { recursive: true, force: true });
  }
  return { tool: `pitest ${PIT_VERSION}`, ms: Date.now() - started, mutants: onChangedLines(mutants, changed) };
}

/** Up to `limit` test sources under a module, to see which libraries the project's tests use. */
function sampleTests(modDir: string, limit = 40): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const name of safeList(dir)) {
      if (out.length >= limit) return;
      const p = join(dir, name);
      if (name.endsWith('.java')) out.push(readText(p) ?? '');
      else if (isDir(p)) walk(p);
    }
  };
  for (const root of safeList(join(modDir, 'src')).filter((n) => /test/i.test(n))) walk(join(modDir, 'src', root));
  return out;
}

/** The test runner and assertion libraries the existing tests import, most specific first. */
export function testStyle(tests: string[]): string[] {
  const all = tests.join('\n');
  const found: string[] = [];
  const add = (re: RegExp, label: string): void => {
    if (re.test(all)) found.push(label);
  };
  add(/import\s+(static\s+)?org\.junit\.jupiter/, 'JUnit 5 (Jupiter: org.junit.jupiter.api.Test, Assertions)');
  add(/import\s+(static\s+)?org\.junit\.(Test|Assert|Before|After|runner)\b/, 'JUnit 4 (org.junit.Test, org.junit.Assert)');
  add(/import\s+junit\.framework\./, 'JUnit 3 (junit.framework.TestCase)');
  add(/import\s+(static\s+)?org\.testng\./, 'TestNG (not supported for mutation in v0.1)');
  add(/import\s+(static\s+)?org\.assertj\./, 'AssertJ assertions (assertThat)');
  add(/import\s+(static\s+)?com\.google\.common\.truth\./, 'Google Truth assertions (assertThat)');
  add(/import\s+(static\s+)?org\.hamcrest\./, 'Hamcrest matchers');
  add(/import\s+(static\s+)?org\.mockito\./, 'Mockito');
  return found;
}

function guideFor(root: string, source: string): string {
  const mod = moduleOf(root, source);
  const text = readText(join(root, source)) ?? '';
  const s = describeSource(source, text);
  const cls = NAME.base(source).replace(/\.java$/, '');
  const testRoot = `${mod === '.' ? '' : `${mod}/`}src/test/java`;
  const dir = s.pkg ? `${testRoot}/${s.pkg.replace(/\./g, '/')}` : testRoot;
  const taken = existsSync(join(root, dir, `${cls}Test.java`));
  const name = taken ? `${cls}ChangesTest.java` : `${cls}Test.java`;
  const note = taken ? ` (${cls}Test.java exists; leave it alone)` : '';
  return `- ${source}: add ${dir}/${name}${note}, package ${s.pkg || '(default)'}.`;
}

function javaTestGuide(root: string, sources: string[]): string {
  const mods = [...new Set(sources.map((s) => moduleOf(root, s)))];
  const style = testStyle(mods.flatMap((m) => sampleTests(join(root, m))));
  const select = mods.includes('.') ? '' : ` -pl ${mods.join(',')} -am`;
  return [
    'Java project built with Maven. Add new test files only; never change existing files.',
    'Put each unit test class in the same package as the class it tests, under the module\'s src/test/java,',
    'so it can reach package-private members. Integration tests can go where the project keeps its own (often an integration package);',
    'the mutation run uses every test in the module, so either place counts.',
    'The class name must end in Test (surefire\'s default includes) and must not end in IT: like surefire, the mutation run skips',
    'classes ending in IT, so such a test can never catch a planted bug and is dropped.',
    ...sources.map((s) => guideFor(root, s)),
    style.length > 0 ? `Existing tests use: ${style.join('; ')}. Write new tests the same way.` : 'No existing tests found; use JUnit 5 if it is on the test classpath, else JUnit 4.',
    `Run one test class: ${mavenProgram(root) === 'mvn' ? 'mvn' : './mvnw'} -B test${select} -Dtest=<package.ClassNameTest> -Dsurefire.failIfNoSpecifiedTests=false`,
  ].join('\n');
}

/** A Gradle build with no pom.xml: found, but not supported in 0.1. */
export function javaNotDetected(root: string): string | undefined {
  if (has(root, 'pom.xml') || !has(root, 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts')) return undefined;
  return 'Gradle build found; only Maven projects are supported in 0.1, so Java files are skipped';
}

async function javaTools(ctx: AdapterContext): Promise<ToolCheck[]> {
  const checks: ToolCheck[] = [];
  if (mavenProgram(ctx.root) === 'mvn') checks.push(await toolCheck('mvn', 'mvn', 'Install Apache Maven 3.6+ (https://maven.apache.org/install.html) or add the Maven wrapper (mvn wrapper:wrapper)'));
  checks.push(await toolCheck('java', 'java', 'Install a JDK 11+ (e.g. Eclipse Temurin) and put its bin/ on PATH'));
  checks.push(await toolCheck('javac', 'javac', 'Install a full JDK, not a JRE; javac compiles the project and the PIT line filter'));
  return checks;
}

/**
 * Maven's mark for code that didn't compile: the compiler plugin's own words, or any plugin's
 * compile goal failing (Kotlin, Groovy and Scala plugins word their errors differently).
 */
export function javaBuildError(r: ExecResult): boolean {
  const out = `${r.stdout}\n${r.stderr}`;
  return /COMPILATION ERROR|Compilation failure/.test(out) || /Failed to execute goal \S+:(?:compile|testCompile|test-compile|compileTests) \(/.test(out);
}

export const javaAdapter: Adapter = {
  compilesFirst: true,
  lang: 'java',
  mutationTool: 'pitest',
  owns: ownsJava,
  isTestFile: isJavaTestFile,
  forget: forgetJava,
  tidy: tidyJava,
  notDetected: javaNotDetected,
  detect: (root) => has(root, 'pom.xml'),
  testGuide: javaTestGuide,
  testCommand: javaTestCommand,
  mutate: javaMutate,
  tools: javaTools,
  buildError: javaBuildError,
  noTestsRan: javaNoTestsRan,
};
