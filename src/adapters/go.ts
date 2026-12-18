// Go modules, tested with `go test`, mutated with Gremlins.
//
// Gremlins' own --diff mode diffs against a git ref's merge-base, which need not match the
// changed lines we are given, so mutate() lists every mutant with a dry run, keeps the ones
// on changed lines, and runs only those by ID. Coverage is gathered here with
// `go test -coverprofile` on test-bearing packages and handed to Gremlins, because Gremlins'
// own coverage run covers every package and fails on toolchains without `covdata`
// (downloaded GOTOOLCHAIN builds lack it) as soon as one package has no tests.
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exec, onPath, tailLines } from '../exec.js';
import type { Adapter, AdapterContext, ChangedLines, Cmd, Mutant, MutantStatus, MutationRun, ToolCheck } from '../types.js';
import { has, NAME, onChangedLines, readJson, readText, toolCheck, withOverride } from './util.js';

const GREMLINS_INSTALL =
  'go install github.com/go-gremlins/gremlins/cmd/gremlins@latest (v0.9.0 or later: needs --coverage-profile and --mutant), with $(go env GOPATH)/bin on PATH';

// ---------- files ----------

export function isGoSource(file: string): boolean {
  // vendor/ is third-party code the PR author doesn't own; Go never builds testdata/.
  return file.endsWith('.go') && !/(^|\/)vendor\//.test(file);
}

export function isGoTestFile(file: string): boolean {
  return file.endsWith('_test.go') || /(^|\/)testdata\//.test(file);
}

function detect(root: string): boolean {
  return has(root, 'go.mod', 'go.work');
}

/** The repo-relative directory of the go.mod that owns `file` ('' for the root), or undefined. */
export function moduleDirOf(root: string, file: string): string | undefined {
  let dir = NAME.dir(file);
  for (;;) {
    if (existsSync(join(root, dir, 'go.mod'))) return dir;
    if (dir === '') return undefined;
    dir = NAME.dir(dir);
  }
}

/** `a/b/c.go` in module `a` -> `./b`; a file in the module's own directory -> `.`. */
export function pkgArg(modDir: string, file: string): string {
  const dir = NAME.dir(file);
  const rel = modDir === '' ? dir : dir.slice(modDir.length + 1);
  return rel === '' ? '.' : `./${rel}`;
}

/** Groups files by the module that owns them; files outside any module are reported apart. */
export function byModule(root: string, files: string[]): { modules: Map<string, string[]>; orphans: string[] } {
  const modules = new Map<string, string[]>();
  const orphans: string[] = [];
  for (const f of files) {
    const mod = moduleDirOf(root, f);
    if (mod === undefined) {
      orphans.push(f);
      continue;
    }
    modules.set(mod, [...(modules.get(mod) ?? []), f]);
  }
  return { modules, orphans };
}

/** The `use` directories of a go.work file. */
export function workspaceDirs(goWork: string): string[] {
  const text = goWork.replace(/\/\/.*$/gm, '');
  const dirs: string[] = [];
  for (const m of text.matchAll(/^\s*use\s*\(([^)]*)\)/gm)) dirs.push(...(m[1] ?? '').split(/\s+/));
  for (const m of text.matchAll(/^\s*use\s+([^\s(]+)/gm)) dirs.push(m[1] ?? '');
  return dirs.map((d) => d.replace(/^"|"$/g, '')).filter((d) => d !== '');
}

// ---------- running tests ----------

const TOP_LEVEL_TEST = /^func\s+((?:Test|Example|Fuzz)(?:[^a-z\W]\w*)?)\s*\(/gm;

/**
 * The top-level test functions a file declares, or undefined when its tests can only run
 * through another file's entry point (testify suite methods, Ginkgo specs, helpers only).
 */
export function testNames(source: string): string[] | undefined {
  const names = [...source.matchAll(TOP_LEVEL_TEST)].map((m) => m[1] ?? '');
  if (names.length === 0 || /^func\s+\([^)]*\)\s+Test\w*\s*\(/m.test(source)) return undefined;
  return names;
}

/** `-run` for the given files' tests, or [] when only whole packages will do. */
export function runFilter(sources: Array<string | undefined>): string[] {
  const names = new Set<string>();
  for (const s of sources) {
    const n = s === undefined ? undefined : testNames(s);
    if (!n) return [];
    n.forEach((x) => names.add(x));
  }
  return ['-run', `^(${[...names].sort().join('|')})$`];
}

/** Where to run `go test` and with which package patterns. */
export interface TestPlan {
  cwd: string;
  pkgs: string[];
}

/** The whole suite: the root module's packages, or every module a root go.work uses. */
export function suitePlan(root: string): TestPlan {
  const work = readText(join(root, 'go.work'));
  if (work !== undefined) {
    const dirs = workspaceDirs(work).map((d) => d.replace(/^\.\/?/, '').replace(/\/$/, ''));
    if (dirs.length > 0) return { cwd: root, pkgs: dirs.map((d) => (d === '' ? './...' : `./${d}/...`)) };
  }
  return { cwd: root, pkgs: ['./...'] };
}

/** The packages that hold the given test files, run from their module (or the workspace root). */
export function filesPlan(root: string, files: string[]): TestPlan {
  const { modules, orphans } = byModule(root, files);
  if (orphans.length > 0) throw new Error(`go: no go.mod above ${orphans.join(', ')}`);
  const mods = [...modules.keys()];
  if (mods.length === 1) {
    const mod = mods[0] ?? '';
    return { cwd: join(root, mod), pkgs: uniq(files.map((f) => pkgArg(mod, f))) };
  }
  if (!has(root, 'go.work')) {
    throw new Error(`go: test files span ${mods.length} modules (${mods.join(', ')}) and there is no go.work to run them together`);
  }
  return { cwd: root, pkgs: uniq(files.map((f) => pkgArg('', f))) };
}

function testCommand(ctx: AdapterContext, files?: string[]): Cmd {
  const base = ['go', 'test', '-count=1'];
  if (files === undefined) {
    const plan = suitePlan(ctx.root);
    return { ...withOverride(ctx, 'test', base, plan.pkgs), cwd: plan.cwd };
  }
  const plan = filesPlan(ctx.root, files);
  const run = runFilter(files.map((f) => readText(join(ctx.root, f))));
  return { ...withOverride(ctx, 'test', base, [...run, ...plan.pkgs]), cwd: plan.cwd };
}

function uniq(xs: string[]): string[] {
  return [...new Set(xs)];
}

// ---------- Gremlins report ----------

/** One mutation as Gremlins' JSON report (`-o`) lists it. */
export interface GremlinsMutation {
  id: string;
  type: string;
  status: string;
  line: number;
  column: number;
  mutated?: string;
}

interface GremlinsReport {
  files?: Array<{ file_name: string; mutations?: GremlinsMutation[] | null }> | null;
}

/** A Gremlins mutation, with its file made repository-relative. */
export interface Found extends GremlinsMutation {
  file: string;
}

/** Every mutation in a report; Gremlins names files relative to the module root. */
export function parseReport(report: unknown, modDir: string): Found[] {
  const files = (report as GremlinsReport | undefined)?.files ?? [];
  return files.flatMap((f) =>
    (f.mutations ?? []).map((m) => {
      const file = modulePath(m.id, f.file_name);
      return { ...m, file: modDir === '' ? file : `${modDir}/${file}` };
    }),
  );
}

/**
 * Gremlins names a file relative to the packages it was given (just "compress.go"
 * when it ran on ./middleware alone), but each mutation's id starts with the
 * module-relative path ("middleware/compress.go:..."). Prefer that.
 */
export function modulePath(id: string | undefined, fileName: string): string {
  const fromId = id?.slice(0, id.indexOf(':'));
  return fromId && (fromId === fileName || fromId.endsWith(`/${fileName}`)) ? fromId : fileName;
}

const STATUS: Record<string, MutantStatus> = {
  KILLED: 'killed',
  LIVED: 'survived',
  'NOT COVERED': 'no_coverage',
  'TIMED OUT': 'timeout',
  'RUN TIMED OUT': 'error',
  'NOT VIABLE': 'error',
  ERRORED: 'error',
};

/** FLAKY, SKIPPED and a RUNNABLE that never ran are not verdicts, so they count as errors. */
export function mapStatus(status: string): MutantStatus {
  return STATUS[status] ?? 'error';
}

/** Mutations on changed lines of non-test files. */
export function selectMutations(found: Found[], changed: ChangedLines): Found[] {
  return found.filter((m) => !isGoTestFile(m.file) && (changed.get(m.file)?.includes(m.line) ?? false));
}

/**
 * Turns the dry run's selection into mutants, taking each verdict from the real run.
 * Gremlins' own IDs number mutants within a function, so they shift when code above moves;
 * ours use the position instead, with Gremlins' index only to split an exact tie.
 */
export function toMutants(selected: Found[], ran: Found[]): Mutant[] {
  const verdict = new Map(ran.map((m) => [m.id, m]));
  const counts = new Map<string, number>();
  for (const m of selected) counts.set(key(m), (counts.get(key(m)) ?? 0) + 1);
  return selected.map((m) => {
    const r = verdict.get(m.id);
    const status = m.status === 'RUNNABLE' ? (r?.status ?? 'RUNNABLE') : m.status;
    const k = key(m);
    const id = (counts.get(k) ?? 0) > 1 ? `${k}#${m.id.slice(m.id.lastIndexOf('#') + 1)}` : k;
    const replacement = (r?.mutated ?? m.mutated)?.trim();
    return { id, file: m.file, line: m.line, mutator: m.type, status: mapStatus(status), ...(replacement ? { replacement } : {}) };
  });
}

function key(m: Found): string {
  return `${m.file}:${m.line}:${m.column}:${m.type}`;
}

// ---------- mutate ----------

/** Go's duration syntax, for --coverage-elapsed. */
export function goDuration(ms: number): string {
  return `${Math.max(1, Math.round(ms))}ms`;
}

async function mutate(ctx: AdapterContext, changed: ChangedLines): Promise<MutationRun> {
  const started = Date.now();
  const files = [...changed.keys()].filter((f) => isGoSource(f) && !isGoTestFile(f));
  const { modules, orphans } = byModule(ctx.root, files);
  if (orphans.length > 0) ctx.log(`go: skipped, no go.mod above: ${orphans.join(', ')}`);
  const program = await gremlinsProgram(ctx);
  const mutants: Mutant[] = [];
  for (const [mod, modFiles] of modules) {
    mutants.push(...(await mutateModule(ctx, program, mod, modFiles, changed)));
  }
  return { tool: 'gremlins', ms: Date.now() - started, mutants: onChangedLines(mutants, changed) };
}

async function mutateModule(ctx: AdapterContext, program: string, mod: string, files: string[], changed: ChangedLines): Promise<Mutant[]> {
  const cwd = join(ctx.root, mod);
  const pkgs = uniq(files.map((f) => pkgArg(mod, f)));
  const tmp = mkdtempSync(join(tmpdir(), 'cw-go-'));
  try {
    const cov = await coverage(ctx, cwd, pkgs, tmp);
    const base = ['unleash', '--coverage-profile', cov.profile, '--coverage-elapsed', goDuration(cov.ms)];
    const dry = await gremlins(ctx, program, cwd, [...base, '--dry-run', ...pkgs], join(tmp, 'dry.json'), true);
    const selected = selectMutations(parseReport(dry, mod), changed);
    const ids = selected.filter((m) => m.status === 'RUNNABLE').map((m) => m.id);
    ctx.log(`go: ${selected.length} mutants on changed lines in ${mod || '.'}, ${ids.length} covered`);
    const runArgs = [...base, '--mutant', ids.join(','), ...pkgs];
    const run = ids.length > 0 ? await gremlins(ctx, program, cwd, runArgs, join(tmp, 'run.json')) : undefined;
    return toMutants(selected, parseReport(run, mod));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Coverage of the packages that have tests; a package without tests stays uncovered. */
async function coverage(ctx: AdapterContext, cwd: string, pkgs: string[], tmp: string): Promise<{ profile: string; ms: number }> {
  const profile = join(tmp, 'cover.out');
  const tested = pkgs.filter((p) => hasTests(join(cwd, p)));
  if (tested.length === 0) {
    writeFileSync(profile, EMPTY_PROFILE);
    return { profile, ms: 1000 };
  }
  const r = await exec({ argv: ['go', 'test', '-count=1', `-coverprofile=${profile}`, ...tested], cwd, timeoutMs: ctx.timeoutMs });
  if (r.code !== 0 || r.timedOut) {
    throw new Error(`go: tests fail before mutation (${r.timedOut ? 'timed out' : `exit ${r.code}`}):\n${tailLines(r)}`);
  }
  if (!existsSync(profile)) writeFileSync(profile, EMPTY_PROFILE);
  return { profile, ms: r.ms };
}

const EMPTY_PROFILE = 'mode: set\n';

function hasTests(dir: string): boolean {
  try {
    return readdirSync(dir).some((n) => n.endsWith('_test.go'));
  } catch {
    return false;
  }
}

/**
 * Runs Gremlins and reads its report; a nonzero exit with a report is a verdict, not a failure.
 * A real run that times out leaves its mutants without a verdict, so they count as errors. A dry
 * run that times out lists no mutants at all, which would read as nothing to mutate, so it throws.
 */
async function gremlins(ctx: AdapterContext, program: string, cwd: string, args: string[], out: string, dry = false): Promise<unknown> {
  const cmd = { ...withOverride(ctx, 'mutate', [program], [...args, '-o', out]), cwd };
  const r = await exec(cmd);
  const report = readJson<unknown>(out);
  if (report !== undefined) return report;
  if (r.timedOut && dry) {
    throw new Error(`go: gremlins' dry run timed out after ${ctx.timeoutMs} ms in ${cwd}, so its mutants could not be listed; raise timeoutMinutes in .catchwright.json`);
  }
  if (r.timedOut) {
    ctx.log(`go: gremlins timed out after ${ctx.timeoutMs} ms; its mutants count as errors`);
    return undefined;
  }
  throw new Error(`go: gremlins wrote no report (exit ${r.code}):\n${tailLines(r)}`);
}

// ---------- tools ----------

/** Gremlins on PATH, else where `go install` puts it (GOBIN, then each GOPATH's bin). */
async function findGremlins(): Promise<string | undefined> {
  if (await onPath('gremlins')) return 'gremlins';
  const exe = process.platform === 'win32' ? 'gremlins.exe' : 'gremlins';
  try {
    const r = await exec({ argv: ['go', 'env', 'GOBIN', 'GOPATH'], cwd: process.cwd(), timeoutMs: 20_000 });
    return gremlinsCandidates(r.stdout, exe).find((p) => existsSync(p));
  } catch {
    return undefined;
  }
}

/** Paths `go install` may have used, from `go env GOBIN GOPATH` output. */
export function gremlinsCandidates(goEnv: string, exe: string): string[] {
  const [gobin = '', gopath = ''] = goEnv.split('\n').map((l) => l.trim());
  const sep = process.platform === 'win32' ? ';' : ':';
  const bins = [gobin, ...gopath.split(sep).filter((p) => p !== '').map((p) => join(p, 'bin'))];
  return bins.filter((b) => b !== '').map((b) => join(b, exe));
}

async function gremlinsProgram(ctx: AdapterContext): Promise<string> {
  if (ctx.overrides.mutate?.length) return ctx.overrides.mutate[0] ?? 'gremlins';
  const found = await findGremlins();
  if (!found) throw new Error(`go: gremlins not found; install with ${GREMLINS_INSTALL}`);
  return found;
}

/** The flags mutate() relies on are newer than many installed Gremlins builds. */
export function supportsNeededFlags(help: string): boolean {
  return ['--coverage-profile', '--coverage-elapsed', '--mutant', '--dry-run'].every((f) => help.includes(f));
}

async function tools(ctx: AdapterContext): Promise<ToolCheck[]> {
  const go = await toolCheck('go', 'go', 'install Go 1.21 or later from https://go.dev/dl/');
  if (ctx.overrides.mutate?.length) {
    const program = ctx.overrides.mutate[0] ?? 'gremlins';
    return [go, await toolCheck('gremlins', program, GREMLINS_INSTALL)];
  }
  const found = await findGremlins();
  let present = false;
  if (found) {
    const r = await exec({ argv: [found, 'unleash', '--help'], cwd: ctx.root, timeoutMs: 20_000 }).catch(() => undefined);
    present = r !== undefined && supportsNeededFlags(`${r.stdout}${r.stderr}`);
  }
  return [go, { name: 'gremlins', present, install: GREMLINS_INSTALL }];
}

// ---------- guide ----------

const FRAMEWORKS: Array<[RegExp, string]> = [
  [/"github\.com\/stretchr\/testify\/suite"/, 'testify suites (suite.Suite methods run by a top-level TestXxx)'],
  [/"github\.com\/stretchr\/testify\/(require|assert)"/, 'testify require/assert'],
  [/"github\.com\/onsi\/ginkgo/, 'Ginkgo specs with Gomega matchers'],
  [/"gotest\.tools\/v3\/assert"/, 'gotest.tools/v3 assert'],
  [/"github\.com\/frankban\/quicktest"/, 'quicktest'],
  [/"github\.com\/matryer\/is"/, 'matryer/is'],
  [/"github\.com\/google\/go-cmp\/cmp"/, 'go-cmp for comparing values'],
];

/** What the existing tests next to the sources use, for the agent to imitate. */
export function describeTests(testSources: string[]): { frameworks: string[]; external: boolean; tables: boolean } {
  const all = testSources.join('\n');
  const frameworks = FRAMEWORKS.filter(([re]) => re.test(all)).map(([, name]) => name);
  const pkgs = testSources.map((s) => /^package\s+(\w+)/m.exec(s)?.[1] ?? '');
  const external = pkgs.some((p) => p.endsWith('_test'));
  return { frameworks, external, tables: /\[\]struct\s*\{/.test(all) && /t\.Run\(/.test(all) };
}

/** A name for a new test file that doesn't exist yet. */
export function newTestName(root: string, source: string): string {
  const dir = NAME.dir(source);
  const stem = NAME.base(source).replace(/\.go$/, '');
  for (let i = 1; ; i++) {
    const name = `${stem}_cw${i === 1 ? '' : i}_test.go`;
    const path = dir === '' ? name : `${dir}/${name}`;
    if (!existsSync(join(root, path))) return path;
  }
}

function existingTests(root: string, dir: string): string[] {
  try {
    return readdirSync(join(root, dir))
      .filter((n) => n.endsWith('_test.go'))
      .map((n) => readText(join(root, dir, n)) ?? '');
  } catch {
    return [];
  }
}

function testGuide(root: string, sources: string[]): string {
  const lines = ['Go: tests are `*_test.go` files in the same directory as the code, run with `go test`.', ''];
  const dirs = uniq(sources.map((s) => NAME.dir(s)));
  const tests = dirs.flatMap((d) => existingTests(root, d));
  const style = describeTests(tests);
  for (const src of sources) {
    const pkg = /^package\s+(\w+)/m.exec(readText(join(root, src)) ?? '')?.[1] ?? '<the package>';
    const mod = moduleDirOf(root, src) ?? '';
    const file = newTestName(root, src);
    lines.push(`- ${src}: add \`${file}\` with \`package ${pkg}\`; run it from \`${mod || '.'}\` with`);
    lines.push(`  \`go test -count=1 -run '^(TestYourName)$' ${pkgArg(mod, src)}\``);
  }
  lines.push('', ...styleNotes(style), ...RULES);
  return lines.join('\n');
}

function styleNotes(style: { frameworks: string[]; external: boolean; tables: boolean }): string[] {
  const out = [
    style.frameworks.length > 0
      ? `Existing tests here use ${style.frameworks.join(', ')}; use the same.`
      : 'Existing tests here use only the standard library: `testing` with t.Errorf / t.Fatalf.',
  ];
  if (style.external) {
    out.push('Some are black-box (`package <name>_test`); prefer the source file\'s own package, which reaches the unexported code the PR changed.');
  }
  if (style.tables) out.push('They are table-driven (a []struct of cases with t.Run per case); follow that.');
  return out;
}

const RULES = [
  'Only add new `_test.go` files; never edit existing files.',
  'Every file in a package shares one namespace: give new tests and helpers names no other file in the package uses, or it will not compile.',
  'Put fixtures under `testdata/`. Keep tests deterministic: no network, sleeps, wall-clock time, or map-order assumptions.',
];

/**
 * go test's mark for a package that didn't compile or load; a block of compiler errors under its
 * `# package` header; or a load error, which Go before 1.20 printed with no mark at all.
 */
const GO_BUILD_FAILED = [
  /\[(?:build|setup) failed\]/,
  /^# \S+.*\n\S+\.go:\d+:\d+: /m,
  /^(?:\S+:\s)?(?:can't load package|no required module provides package|cannot find package|found packages \w+ \()/m,
  /: import cycle not allowed/,
];

/** True when go test never ran a test: the code didn't build or load. */
export function buildError(r: { stdout: string; stderr: string }): boolean {
  const out = `${r.stdout}\n${r.stderr}`;
  return GO_BUILD_FAILED.some((re) => re.test(out));
}

export const goAdapter: Adapter = {
  compilesFirst: true,
  lang: 'go',
  mutationTool: 'gremlins',
  owns: isGoSource,
  isTestFile: isGoTestFile,
  detect,
  testGuide,
  testCommand,
  mutate,
  tools,
  buildError,
};
