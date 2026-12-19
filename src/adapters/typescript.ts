// JavaScript and TypeScript projects that test with vitest or jest, mutated with StrykerJS.
//
// Stryker runs in place (no sandbox copy). A sandbox elsewhere breaks module resolution for
// Yarn Plug'n'Play (.pnp.cjs points at the cache by relative path) and for workspaces whose
// node_modules sit above the package, and a sandbox inside the repo is an output dir we would
// have to clean anyway. In place, Stryker rewrites only the files it mutates and restores them;
// we keep our own copy of those files too, so a timeout kill can't leave the tree mutated.
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ranges } from '../diff.js';
import { exec, tailLines } from '../exec.js';
import { keep, onStop } from '../guard.js';
import type { Adapter, AdapterContext, ChangedLines, Cmd, ExecResult, Mutant, MutantStatus, MutationRun, ToolCheck } from '../types.js';
import { has, NAME, onChangedLines, readJson, readText, shellJoin, toolCheck, withOverride } from './util.js';

const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const TEST_NAME = /\.(?:test|spec|e2e-spec|test-d|spec-d|cy)\.(?:[cm]?[jt]s|[jt]sx)$/;
const TEST_DIR = /(?:^|\/)(?:__tests__|__mocks__|test|tests|e2e)\//;
// Runner configs and setup files: never worth mutating.
const TEST_SUPPORT = /^(?:(?:vitest|jest|stryker|playwright|cypress)(?:\.[\w-]+)?\.(?:config|setup|workspace)|vitest\.workspace|setupTests|jest\.setup|vitest\.setup)\.(?:[cm]?[jt]s|[jt]sx)$/;
const DECLARATION = /\.d\.[cm]?ts$/;

const VITEST_CONFIGS = ['ts', 'mts', 'cts', 'js', 'mjs', 'cjs'].map((e) => `vitest.config.${e}`);
const JEST_CONFIGS = ['js', 'ts', 'mjs', 'cjs', 'json'].map((e) => `jest.config.${e}`);
const STRYKER_CONFIGS = ['stryker.config', 'stryker.conf', '.stryker.config', '.stryker.conf'].flatMap((n) =>
  ['json', 'mjs', 'js', 'cjs'].map((e) => `${n}.${e}`),
);
// What Stryker, its vitest runner or Vite (bundling its config) leave at the repo root when
// killed mid-run.
const LEFTOVER = /^(?:\.stryker-tmp|reports|stryker\.log|stryker-setup-\d+\.js|.+\.timestamp-\d+-[0-9a-f]+\.[cm]?js)$/;
const SKIP_DIRS = new Set(['node_modules', '.git', '.yarn', 'dist', 'build', 'coverage', 'out', '.next', '.turbo', '.cache', '.stryker-tmp']);

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';
/** `node` is Node's own test runner (`node --test`). */
export type Runner = 'vitest' | 'jest' | 'node';

export interface PackageJson {
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  packageManager?: string;
  jest?: unknown;
  workspaces?: unknown;
}

export interface JsProject {
  pm: PackageManager;
  /** Yarn Plug'n'Play: no node_modules, packages resolve through .pnp.cjs. */
  pnp: boolean;
  runner: Runner | undefined;
  pkg: PackageJson;
  /** Jest on native ESM needs --experimental-vm-modules, and the project's test script says so. */
  vmModules: boolean;
}

export function owns(file: string): boolean {
  return SOURCE.test(file);
}

export function isTestFile(file: string): boolean {
  if (!owns(file)) return false;
  return TEST_NAME.test(file) || TEST_DIR.test(file) || TEST_SUPPORT.test(NAME.base(file));
}

export function packageManager(root: string, pkg: PackageJson): PackageManager {
  const declared = /^(npm|pnpm|yarn|bun)@/.exec(pkg.packageManager ?? '')?.[1];
  if (declared) return declared as PackageManager;
  if (has(root, 'pnpm-lock.yaml')) return 'pnpm';
  if (has(root, 'yarn.lock')) return 'yarn';
  if (has(root, 'bun.lockb', 'bun.lock')) return 'bun';
  return 'npm';
}

/** Yarn 2+ defaults to Plug'n'Play unless .yarnrc.yml picks another linker; Yarn 1 has no .yarnrc.yml. */
export function usesPnp(root: string): boolean {
  if (has(root, '.pnp.cjs', '.pnp.js')) return true;
  const rc = readText(join(root, '.yarnrc.yml'));
  if (rc === undefined) return false;
  const linker = /^nodeLinker:\s*["']?([\w-]+)/m.exec(rc)?.[1];
  return linker === undefined || linker === 'pnp';
}

export function testRunner(root: string, pkg: PackageJson): Runner | undefined {
  const script = pkg.scripts?.test ?? '';
  if (/\bvitest\b/.test(script)) return 'vitest';
  if (/\bjest\b/.test(script)) return 'jest';
  if (/\b(?:node|tsx)\b[^&|;]*\s--test\b/.test(script)) return 'node';
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  if ('vitest' in deps || has(root, ...VITEST_CONFIGS)) return 'vitest';
  if ('jest' in deps || pkg.jest !== undefined || has(root, ...JEST_CONFIGS)) return 'jest';
  return undefined;
}

export function readProject(root: string): JsProject | undefined {
  const pkg = readJson<PackageJson>(join(root, 'package.json'));
  if (!pkg) return undefined;
  const pm = packageManager(root, pkg);
  return {
    pm,
    pnp: pm === 'yarn' && usesPnp(root),
    runner: testRunner(root, pkg),
    pkg,
    vmModules: /--experimental-vm-modules/.test(pkg.scripts?.test ?? ''),
  };
}

/** How to run a binary the project installed. Bun installs node_modules, so npx finds its bins. */
export function runPrefix(pm: PackageManager): string[] {
  if (pm === 'pnpm') return ['pnpm', 'exec'];
  if (pm === 'yarn') return ['yarn'];
  return ['npx', '--no'];
}

/** The runner's own command, split so a user override can take the file arguments. */
export function runnerArgs(runner: Runner, files?: string[]): { base: string[]; extra: string[] } {
  if (runner === 'vitest') return { base: ['vitest', 'run'], extra: files ?? [] };
  return { base: ['jest', '--ci'], extra: files ? ['--runTestsByPath', ...files] : [] };
}

function testCommand(ctx: AdapterContext, files?: string[]): Cmd {
  const p = readProject(ctx.root);
  if (!p?.runner) return withOverride(ctx, 'test', ['npm', 'test', '--'], files ?? []);
  // Node's runner: the project's own test script for the suite, `node --test <files>` for files.
  // A project that compiles its tests first (tsc to dist/) sets `test` and `suite` in .catchwright.json.
  if (p.runner === 'node') return { ...withOverride(ctx, 'test', files ? ['node', '--test'] : ['npm', 'test'], files ?? []), env: { CI: '1' } };
  const scoped = ctx.overrides.test?.length ? undefined : workspaceCommand(ctx, p, files);
  if (scoped) return scoped;
  const { base, extra } = runnerArgs(p.runner, files);
  const cmd = withOverride(ctx, 'test', [...runPrefix(p.pm), ...base], extra);
  const env: Record<string, string> = { CI: '1' };
  if (p.vmModules) env.NODE_OPTIONS = '--experimental-vm-modules';
  return { ...cmd, env };
}

// ---- workspaces ----

/** A pnpm, npm, yarn or bun workspace root. */
export function isWorkspace(root: string, pkg: PackageJson): boolean {
  return has(root, 'pnpm-workspace.yaml') || pkg.workspaces !== undefined;
}

/** One workspace package a change touches, with the runner its own tests use. */
export interface PackageScope {
  dir: string;
  runner: Runner;
  vmModules: boolean;
}

/**
 * In a workspace, the packages that hold `files`, each with its own runner (the root's when the
 * package names none). Undefined when the repo is not a workspace or a file sits outside every
 * package: then everything runs from the root, as in a single-package repo.
 */
export function workspaceScope(root: string, files: string[] | undefined): PackageScope[] | undefined {
  const p = readProject(root);
  if (!p || !files || files.length === 0 || !isWorkspace(root, p.pkg)) return undefined;
  const exists = (f: string): boolean => existsSync(join(root, f));
  const dirs = new Set<string>();
  for (const f of files) {
    const dir = packageDir(f, exists);
    if (dir === undefined) return undefined;
    dirs.add(dir);
  }
  const out: PackageScope[] = [];
  for (const dir of [...dirs].sort()) {
    const own = readProject(join(root, dir));
    const runner = own?.runner ?? p.runner;
    if (!runner) return undefined;
    out.push({ dir, runner, vmModules: own?.vmModules ?? p.vmModules });
  }
  return out;
}

/** Files under `dir`, made relative to it. */
function within(dir: string, files: string[]): string[] {
  return files.map((f) => f.slice(dir.length + 1));
}

/**
 * The test command in a workspace: run in the touched package's own folder, with its own runner
 * config, so a package that needs services (an emulator, a database) is left out unless the
 * change touches it. Test files run in their package; the suite runs every touched package.
 * Packages with no tests pass. Undefined means: run from the root as usual.
 */
export function workspaceCommand(ctx: AdapterContext, p: JsProject, files?: string[]): Cmd | undefined {
  const scope = workspaceScope(ctx.root, files ?? ctx.changed);
  if (!scope || scope.length === 0 || scope.some((s) => s.runner === 'node')) return undefined;
  const env = (vm: boolean): Record<string, string> => (vm ? { CI: '1', NODE_OPTIONS: '--experimental-vm-modules' } : { CI: '1' });
  if (files) {
    if (scope.length !== 1) return undefined;
    const s = scope[0] as PackageScope;
    const { base, extra } = runnerArgs(s.runner, within(s.dir, files));
    return { argv: [...runPrefix(p.pm), ...base, ...extra], cwd: join(ctx.root, s.dir), timeoutMs: ctx.timeoutMs, env: env(s.vmModules) };
  }
  const runner = scope[0]?.runner as Runner;
  if (scope.some((s) => s.runner !== runner)) return undefined;
  const base = [...runnerArgs(runner).base, '--passWithNoTests'];
  const vm = scope.some((s) => s.vmModules);
  const at = (argv: string[], cwd: string): Cmd => ({ argv, cwd, timeoutMs: ctx.timeoutMs, env: env(vm) });
  if (scope.length === 1) return at([...runPrefix(p.pm), ...base], join(ctx.root, (scope[0] as PackageScope).dir));
  if (p.pm === 'pnpm') return at(['pnpm', ...scope.flatMap((s) => ['--filter', `./${s.dir}`]), 'exec', ...base], ctx.root);
  if (p.pm === 'npm') return at(['npm', 'exec', ...scope.map((s) => `--workspace=${s.dir}`), '--', ...base], ctx.root);
  return undefined;
}

// ---- Stryker configuration ----

export interface StrykerPlan {
  runner: Runner;
  /** For Node's runner: the shell command Stryker's command runner runs for every mutant. */
  command?: string;
  /** `file:start-end` ranges, Stryker's own way of limiting mutation to lines. */
  mutate: string[];
  files: string[];
  tmp: string;
  vmModules: boolean;
}

/**
 * Stryker only makes mutants that lie wholly inside a range, so a changed line inside a
 * multi-line object or call would get none. Each range is widened by `context` lines; the
 * results are then cut back to mutants that touch a changed line.
 */
export function mutatePatterns(targets: ChangedLines, context = 5): string[] {
  return [...targets].flatMap(([file, lines]) => ranges(lines).map(([a, b]) => `${file}:${Math.max(1, a - context)}-${b + context}`));
}

/**
 * Stryker's default disableTypeChecks glob covers all of src/, test/ and lib/, and in place
 * that would rewrite every one of those files. Limit it to the files we back up.
 */
export function typeCheckGlob(files: string[]): string | false {
  if (files.length === 0 || files.some((f) => /[{}[\]*?!,]/.test(f))) return false;
  return files.length === 1 ? (files[0] ?? false) : `{${files.join(',')}}`;
}

/** Plugins named explicitly: Stryker's '@stryker-mutator/*' glob finds nothing under Plug'n'Play. */
export function strykerPlugins(runner: string, checkers: unknown): string[] {
  const out = runner === 'command' ? [] : [`@stryker-mutator/${runner}-runner`];
  if (Array.isArray(checkers)) for (const c of checkers) if (typeof c === 'string') out.push(`@stryker-mutator/${c}-checker`);
  return out;
}

/** The project's own Stryker options, with ours on top for scope, output and in-place mode. */
export function strykerConfig(base: Record<string, unknown>, plan: StrykerPlan): Record<string, unknown> {
  const runner = typeof base.testRunner === 'string' ? base.testRunner : plan.runner === 'node' ? 'command' : plan.runner;
  // Stryker's command runner can't tell which test covers a mutant, so every mutant runs the whole command.
  const command = runner === 'command' ? { coverageAnalysis: 'off', commandRunner: { command: plan.command ?? 'npm test', ...(base.commandRunner as object | undefined) } } : {};
  const nodeArgs = plan.vmModules && base.testRunnerNodeArgs === undefined ? { testRunnerNodeArgs: ['--experimental-vm-modules'] } : {};
  return {
    ...base,
    ...nodeArgs,
    testRunner: runner,
    plugins: Array.isArray(base.plugins) ? base.plugins : strykerPlugins(runner, base.checkers),
    coverageAnalysis: base.coverageAnalysis ?? 'perTest',
    ...command,
    mutate: plan.mutate,
    inPlace: true,
    tempDirName: join(plan.tmp, 'stryker-tmp'),
    cleanTempDir: 'always',
    incremental: false,
    allowEmpty: true,
    reporters: ['json'],
    jsonReporter: { fileName: join(plan.tmp, 'mutation.json') },
    disableTypeChecks: typeCheckGlob(plan.files),
    fileLogLevel: 'off',
    logLevel: 'info',
  };
}

export async function loadStrykerConfig(root: string, log: (m: string) => void): Promise<Record<string, unknown>> {
  const name = STRYKER_CONFIGS.find((n) => existsSync(join(root, n)));
  if (!name) return {};
  const path = join(root, name);
  try {
    const loaded: unknown = name.endsWith('.json') ? readJson(path) : await importDefault(path);
    if (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) return loaded as Record<string, unknown>;
    log(`${name} does not export an options object; using Catchwright's defaults`);
  } catch (e) {
    log(`could not load ${name} (${String(e)}); using Catchwright's defaults`);
  }
  return {};
}

async function importDefault(path: string): Promise<unknown> {
  const mod = (await import(pathToFileURL(path).href)) as { default?: unknown };
  return mod.default ?? mod;
}

// ---- Stryker report ----

interface Position {
  line: number;
  column: number;
}

export interface StrykerMutantJson {
  mutatorName: string;
  replacement?: string;
  status: string;
  location: { start: Position; end: Position };
  static?: boolean;
}

export interface StrykerReport {
  files: Record<string, { mutants: StrykerMutantJson[] }>;
  projectRoot?: string;
  framework?: { name?: string; version?: string };
}

const STATUS: Record<string, MutantStatus> = {
  Killed: 'killed',
  Survived: 'survived',
  NoCoverage: 'no_coverage',
  Timeout: 'timeout',
  CompileError: 'error',
  RuntimeError: 'error',
  Pending: 'error',
};

function repoPath(file: string, root: string): string {
  const rel = isAbsolute(file) ? relative(root, file) : file;
  return rel.split(sep).join('/').replace(/\\/g, '/');
}

/**
 * Stryker's own mutant ids are positions in one run's list, so we build ours from where the
 * mutant is. Several mutants can share a start and a mutator (`a && b` -> `true` and `false`):
 * those get an ordinal, ordered by their end and replacement, which is fixed for a given source.
 */
export function parseStrykerReport(report: StrykerReport, root: string): Mutant[] {
  const groups = new Map<string, Array<{ m: StrykerMutantJson; file: string }>>();
  for (const [name, data] of Object.entries(report.files)) {
    const file = repoPath(name, report.projectRoot ?? root);
    for (const m of data.mutants) {
      if (m.status === 'Ignored') continue;
      const key = `${file}:${m.location.start.line}:${m.location.start.column}:${m.mutatorName}`;
      groups.set(key, [...(groups.get(key) ?? []), { m, file }]);
    }
  }
  const out: Mutant[] = [];
  for (const [key, group] of groups) {
    group.sort((a, b) => sortKey(a.m).localeCompare(sortKey(b.m)));
    group.forEach(({ m, file }, i) => out.push(toMutant(group.length > 1 ? `${key}:${i + 1}` : key, file, m)));
  }
  return out.sort((a, b) => a.id.localeCompare(b.id));
}

function sortKey(m: StrykerMutantJson): string {
  const pad = (n: number): string => String(n).padStart(8, '0');
  return `${pad(m.location.end.line)}:${pad(m.location.end.column)}:${m.replacement ?? ''}`;
}

function toMutant(id: string, file: string, m: StrykerMutantJson): Mutant {
  const mutant: Mutant = { id, file, line: m.location.start.line, mutator: m.mutatorName, status: STATUS[m.status] ?? 'error' };
  if (m.location.end.line > m.location.start.line) mutant.endLine = m.location.end.line;
  if (m.replacement !== undefined) mutant.replacement = m.replacement;
  if (m.static === true) mutant.atLoad = true;
  return mutant;
}

function toolName(report: StrykerReport | undefined): string {
  const v = report?.framework?.version;
  return v ? `StrykerJS ${v}` : 'StrykerJS';
}

// ---- mutate ----

/** Only real source: declaration files hold no code to mutate. */
export function mutateTargets(changed: ChangedLines): ChangedLines {
  return new Map([...changed].filter(([f, lines]) => owns(f) && !isTestFile(f) && !DECLARATION.test(f) && lines.length > 0));
}

/** Keeps the files Stryker rewrites and the repo root listing, to put both back afterwards. */
export function guardTree(root: string, files: string[]): { restore: () => void } {
  const kept = keep(root, files);
  const before = new Set(readdirSync(root));
  const leftovers = (): void => {
    for (const entry of readdirSync(root)) {
      if (!before.has(entry) && LEFTOVER.test(entry)) rmSync(join(root, entry), { recursive: true, force: true });
    }
  };
  const release = onStop(leftovers);
  return {
    restore(): void {
      kept.restore();
      leftovers();
      release();
    },
  };
}

async function mutate(ctx: AdapterContext, changed: ChangedLines): Promise<MutationRun> {
  const started = Date.now();
  const targets = mutateTargets(changed);
  const project = readProject(ctx.root);
  if (targets.size === 0) return { tool: 'StrykerJS', ms: 0, mutants: [] };
  if (!project?.runner) throw new Error("StrykerJS: no test runner found in package.json; Catchwright supports vitest, jest and Node's own runner (node --test)");
  const scope = ctx.overrides.mutate?.length ? undefined : workspaceScope(ctx.root, [...targets.keys()]);
  const parts: Array<{ dir: string; runner: Runner; vmModules: boolean }> = scope ?? [{ dir: '', runner: project.runner, vmModules: project.vmModules }];
  const mutants: Mutant[] = [];
  let tool = 'StrykerJS';
  for (const part of parts) {
    const mine = new Map([...targets].filter(([f]) => part.dir === '' || f.startsWith(`${part.dir}/`)));
    const report = await stryker(ctx, project.pm, part, mine);
    mutants.push(...onChangedLines(parseStrykerReport(report, ctx.root), mine));
    tool = toolName(report);
  }
  return { tool, ms: Date.now() - started, mutants };
}

/**
 * One StrykerJS run in place, from the repo root or from one workspace package's folder.
 * File names in the report are made repo-relative.
 */
async function stryker(ctx: AdapterContext, pm: PackageManager, part: { dir: string; runner: Runner; vmModules: boolean }, targets: ChangedLines): Promise<StrykerReport> {
  const cwd = part.dir === '' ? ctx.root : join(ctx.root, part.dir);
  const local = new Map([...targets].map(([f, lines]) => [part.dir === '' ? f : f.slice(part.dir.length + 1), lines]));
  const files = [...local.keys()];
  const tmp = mkdtempSync(join(tmpdir(), 'catchwright-stryker-'));
  const guards = [guardTree(ctx.root, [...targets.keys()]), ...(cwd === ctx.root ? [] : [guardTree(cwd, [])])];
  try {
    const suite = ctx.overrides.suite?.length ? ctx.overrides.suite : undefined;
    const plan = { runner: part.runner, mutate: mutatePatterns(local), files, tmp, vmModules: part.vmModules, ...(suite ? { command: shellJoin(suite) } : {}) };
    const from = STRYKER_CONFIGS.some((n) => existsSync(join(cwd, n))) ? cwd : ctx.root;
    const config = strykerConfig(await loadStrykerConfig(from, ctx.log), plan);
    const configPath = join(tmp, 'stryker.config.json');
    writeFileSync(configPath, JSON.stringify(config, null, 1));
    const cmd = { ...withOverride(ctx, 'mutate', [...runPrefix(pm), 'stryker', 'run'], [configPath]), cwd };
    const where = part.dir === '' ? '' : ` in ${part.dir}`;
    ctx.log(`StrykerJS on ${plan.mutate.length} line range(s) in ${files.length} file(s)${where}`);
    const r = await exec({ ...cmd, env: { CI: '1' } });
    const report = readJson<StrykerReport>(join(tmp, 'mutation.json'));
    if (!report) {
      const why = r.timedOut ? `timed out after ${ctx.timeoutMs} ms` : `exited with ${r.code} and wrote no report`;
      throw new Error(`StrykerJS${where} ${why}:\n${tailLines(r)}`);
    }
    return repoRelative(report, report.projectRoot ?? cwd);
  } finally {
    for (const g of guards) g.restore();
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Stryker names files relative to where it ran; make them absolute so they read back repo-relative. */
export function repoRelative(report: StrykerReport, ranIn: string): StrykerReport {
  const files = Object.fromEntries(Object.entries(report.files).map(([name, data]) => [isAbsolute(name) ? name : join(ranIn, name), data]));
  const { projectRoot: _drop, ...rest } = report;
  return { ...rest, files };
}

// ---- tools ----

export function addDevCommand(pm: PackageManager): string {
  return { npm: 'npm install --save-dev', pnpm: 'pnpm add -D', yarn: 'yarn add -D', bun: 'bun add -d' }[pm];
}

/** Installed where the project resolves it: Plug'n'Play's map, or node_modules here or above. */
export function installed(root: string, p: JsProject, name: string): boolean {
  if (p.pnp) return has(root, '.pnp.cjs', '.pnp.js');
  for (let dir = root; ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'node_modules', name, 'package.json'))) return true;
    if (dirname(dir) === dir) return false;
  }
}

function packageCheck(root: string, p: JsProject, name: string, add: string): ToolCheck {
  const declared = name in { ...p.pkg.dependencies, ...p.pkg.devDependencies };
  const present = declared && installed(root, p, name);
  return { name, present, install: declared ? `${p.pm} install` : `${addDevCommand(p.pm)} ${add}` };
}

async function tools(ctx: AdapterContext): Promise<ToolCheck[]> {
  const checks = [await toolCheck('node', 'node', 'Install Node.js 22 or newer from https://nodejs.org')];
  const p = readProject(ctx.root);
  if (!p) return [...checks, { name: 'package.json', present: false, install: 'Catchwright needs a package.json at the repository root' }];
  if (p.pm === 'pnpm' || p.pm === 'yarn') checks.push(await toolCheck(p.pm, p.pm, `corepack enable (or npm install -g ${p.pm})`));
  if (!p.runner) {
    const install = "Catchwright supports vitest, jest and Node's own runner (node --test); set one up as the test script in package.json";
    return [...checks, { name: 'a test runner', present: false, install }];
  }
  if (p.runner === 'node') return [...checks, packageCheck(ctx.root, p, '@stryker-mutator/core', '@stryker-mutator/core')];
  const plugin = `@stryker-mutator/${p.runner}-runner`;
  checks.push(packageCheck(ctx.root, p, p.runner, p.runner));
  checks.push(packageCheck(ctx.root, p, '@stryker-mutator/core', `@stryker-mutator/core ${plugin}`));
  checks.push(packageCheck(ctx.root, p, plugin, plugin));
  return checks;
}

// ---- test guide ----

/** Test files of the repo (bounded walk), repo-relative. */
export function listTestFiles(root: string, limit = 20_000): string[] {
  const out: string[] = [];
  const stack = [''];
  let seen = 0;
  while (stack.length > 0 && seen < limit) {
    const dir = stack.pop() ?? '';
    let entries;
    try {
      entries = readdirSync(join(root, dir), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      seen++;
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory() && !SKIP_DIRS.has(e.name)) stack.push(rel);
      else if (e.isFile() && isTestCode(rel)) out.push(rel);
    }
  }
  return out.sort();
}

/** A file of tests: named as one, or a script under a test folder, but not a mock or runner config. */
function isTestCode(rel: string): boolean {
  if (!isTestFile(rel) || TEST_SUPPORT.test(NAME.base(rel)) || DECLARATION.test(rel)) return false;
  return TEST_NAME.test(NAME.base(rel)) || !rel.includes('__mocks__/');
}

function stem(file: string): string {
  return NAME.base(file).replace(/\.(?:test|spec)\.[^.]+$/, '').replace(/\.[^.]+$/, '');
}

function extOf(file: string): string {
  return /\.[^./]+$/.exec(file)?.[0] ?? '.ts';
}

/** The nearest folder above `source`, below the repo root, with its own package.json: a workspace package. */
export function packageDir(source: string, exists: (f: string) => boolean): string | undefined {
  const parts = NAME.dir(source).split('/').filter((p) => p !== '');
  for (let i = parts.length; i > 0; i--) {
    const dir = parts.slice(0, i).join('/');
    if (exists(`${dir}/package.json`)) return dir;
  }
  return undefined;
}

/**
 * Where a test for `source` goes: next to its existing test, else by the majority layout. In a
 * workspace, only the source's own package counts, so `index.ts` is never sent to another
 * package's `index.test.ts`.
 */
export function suggestTestPath(source: string, all: string[], exists: (f: string) => boolean): { path: string; existing?: string } {
  const pkg = packageDir(source, exists);
  const tests = pkg === undefined ? all : all.filter((t) => t.startsWith(`${pkg}/`));
  const s = stem(source);
  const dir = NAME.dir(source);
  const existing = tests.find((t) => stem(t) === s && NAME.dir(t) === dir) ?? tests.find((t) => stem(t) === s);
  const suffix = (existing ?? '').includes('.spec.') || majoritySpec(tests) ? '.spec' : '.test';
  const ext = extOf(source);
  const testDir = existing ? NAME.dir(existing) : layoutDir(source, tests);
  const at = (tag: string): string => `${testDir ? `${testDir}/` : ''}${s}${tag}${suffix}${ext}`;
  let path = at('');
  for (let i = 1; exists(path); i++) path = at(i === 1 ? '.catchwright' : `.catchwright${i}`);
  return existing ? { path, existing } : { path };
}

function majoritySpec(tests: string[]): boolean {
  const spec = tests.filter((t) => t.includes('.spec.')).length;
  return spec > tests.length - spec;
}

function layoutDir(source: string, tests: string[]): string {
  const dir = NAME.dir(source);
  const count = (f: (t: string) => boolean): number => tests.filter(f).length;
  const nested = count((t) => t.includes('__tests__/'));
  const top = ['test', 'tests'].map((d) => ({ d, n: count((t) => t.startsWith(`${d}/`)) })).sort((a, b) => b.n - a.n)[0];
  const colocated = tests.length - nested - (top?.n ?? 0);
  if (nested > colocated && nested >= (top?.n ?? 0)) return nearestTestsDir(dir, tests);
  if (top && top.n > colocated) return [top.d, ...dir.split('/').filter((p) => p !== '' && p !== 'src')].join('/');
  return dir;
}

/** The closest __tests__ folder at or above `dir` that already holds tests, else one next to the source. */
function nearestTestsDir(dir: string, tests: string[]): string {
  const parts = dir === '' ? [] : dir.split('/');
  for (let i = parts.length; i >= 0; i--) {
    const at = [...parts.slice(0, i), '__tests__'].join('/');
    if (tests.some((t) => t.startsWith(`${at}/`))) return at;
  }
  return dir ? `${dir}/__tests__` : '__tests__';
}

function importLines(root: string, file: string): string[] {
  const text = readText(join(root, file)) ?? '';
  return text
    .split('\n')
    .filter((l) => /^\s*import\s|require\(/.test(l))
    .slice(0, 6);
}

function testGuide(root: string, sources: string[]): string {
  const p = readProject(root);
  const tests = listTestFiles(root);
  const ctx: AdapterContext = { root, timeoutMs: 0, overrides: {}, log: () => undefined };
  const runner = p?.runner ?? 'the project test runner';
  const how = p ? `${p.pm}${p.pnp ? " with Yarn Plug'n'Play" : ''}` : 'npm';
  const lines = [`JavaScript/TypeScript project; tests run with ${runner} (${how}).`, '', 'Add these new test files (never edit existing files):'];
  const picks = sources.map((s) => ({ s, ...suggestTestPath(s, tests, (f) => existsSync(join(root, f))) }));
  for (const { s, path, existing } of picks) lines.push(`- ${s}: ${path}${existing ? ` (existing tests: ${existing}, read it first)` : ''}`);
  const sample = picks.find((x) => x.existing)?.existing ?? tests[0];
  if (sample) lines.push('', `Match the existing style. ${sample} starts with:`, ...importLines(root, sample).map((l) => `  ${l}`));
  lines.push(
    '',
    'Import the code under test by relative path, as existing tests do. Keep tests deterministic: no network, no real clock or randomness.',
    'Keep the .test. or .spec. part of the file name, so the runner picks the file up.',
  );
  const first = picks[0];
  if (first) {
    const c = testCommand(ctx, [first.path]);
    const cd = c.cwd === root ? '' : `cd ${relative(root, c.cwd).split(sep).join('/')} && `;
    lines.push('', `Run one file: ${cd}${c.argv.join(' ')}`);
  }
  return lines.join('\n');
}

// ---- load failures ----

/** A test ran and failed: vitest's and jest's counts, mocha's "1 failing". */
const TEST_FAILED = [/^\s*Tests:?\s.*\b\d+ failed\b/m, /^\s*\d+ failing\b/m, /^\S* ?fail [1-9]\d*$/m];
/** A test file never loaded: it, or what it imports, didn't resolve, parse or compile. */
const LOAD_FAILED = [
  /Test suite failed to run/, // jest
  // vitest: a file that collected no test (a failed beforeAll leaves its tests skipped, not 0).
  /\(0 tests?\)/,
  /\bFailed to load\b|\bTransform failed\b/, // vitest: "Error: Failed to load url", a parse error
  /^\s*Tests\s+no tests\b/m, // vitest's summary when no file loaded
  /No test files found|No tests found/, // vitest, jest: nothing to run
  /\berror TS\d+:/, // tsc, when the test script type-checks first
];
/** A runner that printed no summary at all and died on its imports (mocha, node --test). */
const CRASHED = /\bSyntaxError\b|Cannot find module|ERR_MODULE_NOT_FOUND/;
const SUMMARY = /^\s*(?:Tests:?\s|Test Files\s|Test Suites:)|^\s*\d+ (?:passing|failing|pending)\b|^\S* ?(?:pass|fail|tests) \d+$/m;

/**
 * True when a failed run never got past loading the tests, so no test judged the code. A test
 * that ran and failed wins: that is a real catch, even when another file didn't load.
 */
export function buildError(r: ExecResult): boolean {
  if (r.code === 0 || r.timedOut) return false;
  // eslint-disable-next-line no-control-regex
  const text = `${r.stdout}\n${r.stderr}`.replace(/\u001b\[[\d;]*m/g, '');
  if (TEST_FAILED.some((re) => re.test(text))) return false;
  if (LOAD_FAILED.some((re) => re.test(text))) return true;
  return !SUMMARY.test(text) && CRASHED.test(text);
}

interface TsNode {
  kind: number;
  getChildren(sf?: TsNode): TsNode[];
  getText(sf?: TsNode): string;
}

interface Transpiler {
  transpileModule(text: string, o: { compilerOptions: Record<string, unknown>; fileName: string }): { outputText: string };
  createSourceFile(fileName: string, text: string, target: number, setParentNodes?: boolean): TsNode;
  ScriptTarget: { ESNext: number };
  ModuleKind: { ESNext: number };
  SyntaxKind: { EndOfFileToken: number; FirstJSDocNode: number; LastJSDocNode: number };
}

/**
 * The text of every token, in order. Layout between tokens is dropped; inside a token (a string,
 * template or regex literal) every space counts, since it is part of the value.
 */
export function tokens(ts: Transpiler, fileName: string, text: string): string[] {
  const { EndOfFileToken, FirstJSDocNode, LastJSDocNode } = ts.SyntaxKind;
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.ESNext, true);
  const out: string[] = [];
  const todo: TsNode[] = [sf];
  while (todo.length > 0) {
    const node = todo.pop() as TsNode;
    if (node.kind === EndOfFileToken || (node.kind >= FirstJSDocNode && node.kind <= LastJSDocNode)) continue;
    const kids = node.getChildren(sf);
    if (kids.length > 0) todo.push(...[...kids].reverse());
    else out.push(node.getText(sf));
  }
  return out.filter((t) => t !== '');
}

/**
 * True when both versions compile to the same JavaScript: a change to types or layout only,
 * which no test can see. Uses the TypeScript the project resolves; without one, nothing is
 * judged the same.
 */
export function sameRuntime(root: string, file: string, before: string, after: string): boolean {
  if (!/\.[cm]?tsx?$/.test(file)) return false;
  let ts: Transpiler;
  try {
    ts = createRequire(join(root, 'package.json'))('typescript') as Transpiler;
  } catch {
    return false;
  }
  const out = file.endsWith('x') ? 'out.jsx' : 'out.js';
  const js = (text: string): string[] =>
    tokens(
      ts,
      out,
      ts.transpileModule(text, {
        fileName: file,
        compilerOptions: { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext, removeComments: true, verbatimModuleSyntax: false },
      }).outputText,
    );
  try {
    const [a, b] = [js(before), js(after)];
    return a.length === b.length && a.every((t, i) => t === b[i]);
  } catch {
    return false;
  }
}

// ---- compiled test files ----

/** tsconfig.json's outDir and rootDir, when the project compiles to a folder; comments and trailing commas allowed. */
export function tsOutput(root: string): { outDir: string; rootDir?: string } | undefined {
  const text = readText(join(root, 'tsconfig.json'));
  if (!text) return undefined;
  try {
    const plain = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1');
    const o = (JSON.parse(plain) as { compilerOptions?: { outDir?: unknown; rootDir?: unknown } }).compilerOptions;
    if (typeof o?.outDir !== 'string' || o.outDir === '') return undefined;
    return { outDir: o.outDir, ...(typeof o.rootDir === 'string' ? { rootDir: o.rootDir } : {}) };
  } catch {
    return undefined;
  }
}

const TS_SOURCE = /\.(m|c)?tsx?$/;
const JS_OF: Record<string, string> = { '.ts': '.js', '.tsx': '.js', '.mts': '.mjs', '.cts': '.cjs' };

/** What tsc made from one TypeScript file: the .js, its map and its declaration, wherever they exist. */
export function compiledCopies(root: string, file: string): string[] {
  const out = tsOutput(root);
  const ext = TS_SOURCE.exec(file)?.[0];
  if (!out || !ext || file.endsWith('.d.ts')) return [];
  const rel = relative(out.rootDir ?? '.', file).split(sep).join('/');
  if (rel.startsWith('..')) return [];
  // Without rootDir, tsc uses the inputs' common folder, which may be one level down (src/, say).
  const rels = out.rootDir ? [rel] : [rel, rel.split('/').slice(1).join('/')].filter(Boolean);
  const js = JS_OF[ext] ?? '.js';
  return rels
    .flatMap((r) => {
      const base = join(root, out.outDir, r.slice(0, -ext.length));
      return [`${base}${js}`, `${base}${js}.map`, `${base}.d${js.replace('js', 'ts')}`];
    })
    .filter((f) => existsSync(f));
}

/**
 * Deletes what tsc compiled from test files taken out of the tree. A project that runs its
 * tests from the compiled folder (node --test 'dist/**\/*.test.js') would otherwise still run a
 * set-aside test, and its catches would count for the old tests.
 */
export function forgetTypescript(root: string, files: string[]): void {
  for (const f of files) if (isTestFile(f)) for (const c of compiledCopies(root, f)) rmSync(c, { force: true });
}

export const typescriptAdapter: Adapter = {
  lang: 'typescript',
  mutationTool: 'StrykerJS',
  owns,
  isTestFile,
  detect: (root) => readProject(root)?.runner !== undefined,
  testGuide,
  testCommand,
  mutate,
  tools,
  buildError,
  sameRuntime,
  forget: forgetTypescript,
};
