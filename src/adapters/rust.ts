// Rust: Cargo packages and workspaces, `cargo test` (or cargo-nextest when the project
// configures it), and cargo-mutants restricted to the changed lines with --in-diff.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ranges } from '../diff.js';
import { exec, tailLines } from '../exec.js';
import type { Adapter, AdapterContext, ChangedLines, Cmd, ExecResult, Mutant, MutantStatus, MutationRun, ToolCheck } from '../types.js';
import { NAME, has, onChangedLines, readJson, readText, toolCheck, withOverride } from './util.js';

const TOOL = 'cargo-mutants';
const NO_COLOR = { CARGO_TERM_COLOR: 'never' };

// ---------------------------------------------------------------------------
// Cargo.toml, read just far enough for what the adapter needs. Node has no TOML
// parser and `cargo metadata` is too slow to call for every path question.

export interface TestTarget {
  name: string;
  /** Relative to the package directory, with `/`. */
  path: string;
}

export interface Manifest {
  /** `[package] name`; absent for a virtual workspace root. */
  name?: string;
  /** `[package] version` when written out. */
  version?: string;
  /** `version.workspace = true`: the version is the workspace root's. */
  versionFromWorkspace?: boolean;
  /** `[workspace.package] version`, on a workspace root. */
  workspaceVersion?: string;
  libName?: string;
  libPath?: string;
  autotests: boolean;
  workspace: boolean;
  tests: TestTarget[];
  devDeps: string[];
  /** Dev-dependencies declared under `[target.<spec>.dev-dependencies]`: name -> spec. Only usable where the spec holds. */
  targetDevDeps: Record<string, string>;
}

const HEADER = /^\[\[?\s*([^\]]+?)\s*\]\]?$/;
const KEY = /^("[^"]*"|'[^']*'|[A-Za-z0-9_.-]+)\s*=\s*(.*)$/;
const DEV_DEPS = /(?:^|\.)dev[-_]dependencies(?:\.("[^"]*"|'[^']*'|[^.]+))?$/;
const TARGET = /^target\.("[^"]*"|'[^']*'|[^.]+)\./;

export function parseManifest(text: string): Manifest {
  const m: Manifest = { autotests: true, workspace: false, tests: [], devDeps: [], targetDevDeps: {} };
  const tests: Array<Partial<TestTarget>> = [];
  let table = '';
  for (const line of manifestLines(text)) {
    const h = HEADER.exec(line);
    if (h) {
      table = h[1] ?? '';
      if (line.startsWith('[[') && table === 'test') tests.push({});
      if (table === 'workspace' || table.startsWith('workspace.')) m.workspace = true;
      const dep = DEV_DEPS.exec(table)?.[1];
      if (dep) addDevDep(m, table, unquote(dep));
      continue;
    }
    const kv = KEY.exec(line);
    if (kv) applyKey(m, table, tests[tests.length - 1], unquote(kv[1] ?? ''), kv[2] ?? '');
  }
  m.tests = tests.flatMap((t) => normalizeTarget(t));
  m.targetDevDeps = Object.fromEntries(Object.entries(m.targetDevDeps).filter(([, spec]) => spec !== ''));
  return m;
}

function applyKey(m: Manifest, table: string, test: Partial<TestTarget> | undefined, key: string, raw: string): void {
  const str = stringValue(raw);
  if (table === 'package') applyPackageKey(m, key, raw, str);
  else if (table === 'workspace.package' && key === 'version' && str) m.workspaceVersion = str;
  else if (table === 'lib' && key === 'name' && str) m.libName = str;
  else if (table === 'lib' && key === 'path' && str) m.libPath = str;
  else if (table === 'test' && test && (key === 'name' || key === 'path') && str) test[key] = str;
  else if (/(?:^|\.)dev[-_]dependencies$/.test(table)) addDevDep(m, table, key.split('.')[0] ?? key);
}

function applyPackageKey(m: Manifest, key: string, raw: string, str: string | undefined): void {
  if (key === 'name' && str) m.name = str;
  else if (key === 'version' && str) m.version = str;
  else if (key === 'version.workspace' || (key === 'version' && /workspace\s*=\s*true/.test(raw))) m.versionFromWorkspace = true;
  else if (key === 'autotests') m.autotests = !raw.startsWith('false');
}

/** A dev-dependency that is also declared for every target ('' while parsing) is not target-only. */
function addDevDep(m: Manifest, table: string, name: string): void {
  m.devDeps.push(name);
  const target = TARGET.exec(table)?.[1];
  if (!target) m.targetDevDeps[name] = '';
  else if (m.targetDevDeps[name] !== '') m.targetDevDeps[name] = unquote(target);
}

function normalizeTarget(t: Partial<TestTarget>): TestTarget[] {
  const path = (t.path ?? (t.name ? `tests/${t.name}.rs` : '')).replace(/\\/g, '/').replace(/^\.\//, '');
  const name = t.name ?? stem(path);
  return path && name ? [{ name, path }] : [];
}

/** Lines without comments, skipping the inside of multi-line strings (a description could hold `[package]`). */
function manifestLines(text: string): string[] {
  const out: string[] = [];
  let closing: string | undefined;
  for (const raw of text.split(/\r?\n/)) {
    if (closing) {
      if (raw.includes(closing)) closing = undefined;
      continue;
    }
    const line = stripComment(raw).trim();
    for (const q of ['"""', "'''"]) {
      if (line.split(q).length === 2) closing = q;
    }
    if (line) out.push(line);
  }
  return out;
}

function stripComment(line: string): string {
  let quote: string | undefined;
  for (let i = 0; i < line.length; i++) {
    const ch = line.charAt(i);
    if (quote) {
      if (ch === '\\' && quote === '"') i++;
      else if (ch === quote) quote = undefined;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '#') return line.slice(0, i);
  }
  return line;
}

function stringValue(raw: string): string | undefined {
  const m = /^"((?:[^"\\]|\\.)*)"|^'([^']*)'/.exec(raw);
  if (!m) return undefined;
  return m[2] ?? (m[1] ?? '').replace(/\\(.)/g, '$1');
}

function unquote(s: string): string {
  return /^(["']).*\1$/.test(s) ? s.slice(1, -1) : s;
}

function stem(path: string): string {
  const base = NAME.base(path);
  return base.endsWith('.rs') ? base.slice(0, -3) : base;
}

// ---------------------------------------------------------------------------
// Packages

export interface Pkg {
  /** Repository-relative directory, '' for the root. */
  dir: string;
  manifest: Manifest;
}

function loadPkg(root: string, dir: string): Pkg | undefined {
  const text = readText(join(root, dir, 'Cargo.toml'));
  return text === undefined ? undefined : { dir, manifest: parseManifest(text) };
}

/** The package whose directory holds `file`: the nearest Cargo.toml with a [package]. */
export function findPackage(root: string, file: string): Pkg | undefined {
  let dir = NAME.dir(file);
  for (;;) {
    const pkg = loadPkg(root, dir);
    if (pkg?.manifest.name) return pkg;
    if (dir === '') return undefined;
    dir = NAME.dir(dir);
  }
}

const SKIP_DIRS = new Set(['target', 'node_modules', 'vendor']);

/** Every package under root, a few levels deep (workspaces keep members shallow). */
export function findPackages(root: string, dir = '', depth = 0): Pkg[] {
  const out: Pkg[] = [];
  const here = loadPkg(root, dir);
  if (here?.manifest.name) out.push(here);
  if (depth >= 4) return out;
  for (const sub of listDir(join(root, dir))) {
    if (sub.isDir && !sub.name.startsWith('.') && !SKIP_DIRS.has(sub.name)) {
      out.push(...findPackages(root, dir ? `${dir}/${sub.name}` : sub.name, depth + 1));
    }
  }
  return out;
}

function listDir(abs: string): Array<{ name: string; isDir: boolean }> {
  try {
    return readdirSync(abs, { withFileTypes: true }).map((d) => ({ name: d.name, isDir: d.isDirectory() }));
  } catch {
    return [];
  }
}

function inPkg(pkg: Pkg, file: string): string {
  return pkg.dir ? file.slice(pkg.dir.length + 1) : file;
}

function pkgPath(pkg: Pkg, rel: string): string {
  return pkg.dir ? `${pkg.dir}/${rel}` : rel;
}

/** The name tests use in `use <crate>::...`. */
export function crateIdent(m: Manifest): string {
  return (m.libName ?? m.name ?? '').replace(/-/g, '_');
}

function hasLib(root: string, pkg: Pkg): boolean {
  return pkg.manifest.libPath !== undefined || existsSync(join(root, pkg.dir, 'src/lib.rs'));
}

// ---------------------------------------------------------------------------
// Which files are Rust, which are tests, and which cargo target runs a test file

export function owns(file: string): boolean {
  return file.endsWith('.rs');
}

/** Integration tests (any `tests/` directory), and the usual names for out-of-line unit test modules. */
export function isTestFile(file: string): boolean {
  if (!owns(file)) return false;
  if (/(^|\/)tests\//.test(file)) return true;
  const base = NAME.base(file);
  return base === 'tests.rs' || base === 'test.rs' || /_tests?\.rs$/.test(base);
}

const TOP_TEST = /^tests\/([^/]+)\.rs$/;
const DIR_TEST = /^tests\/([^/]+)\/main\.rs$/;

/** The target name Catchwright gives an unregistered tests/ file, avoiding a declared name. */
export function registeredName(m: Manifest, base: string): string {
  return m.tests.some((t) => t.name === base) ? `${base}_cw` : base;
}

/** Cargo selection flags for one test file of a package. */
export function targetFlags(root: string, pkg: Pkg, rel: string): string[] {
  const declared = pkg.manifest.tests.find((t) => t.path === rel);
  if (declared) return ['--test', declared.name];
  const top = TOP_TEST.exec(rel) ?? DIR_TEST.exec(rel);
  if (top?.[1]) return ['--test', pkg.manifest.autotests ? top[1] : registeredName(pkg.manifest, top[1])];
  // A module of some test target: Cargo can't name it, so run them all.
  if (rel.startsWith('tests/')) return ['--tests'];
  return [hasLib(root, pkg) ? '--lib' : '--bins'];
}

/** `-p` and target flags that run exactly the given test files (a superset when cargo can't be more precise). */
export function selectionArgs(root: string, files: string[]): string[] {
  const pkgs: string[] = [];
  const flags: string[] = [];
  const seen = new Set<string>();
  const add = (list: string[], f: string[]): void => {
    const key = f.join(' ');
    if (seen.has(key)) return;
    seen.add(key);
    list.push(...f);
  };
  for (const file of files) {
    const pkg = findPackage(root, file);
    if (!pkg?.manifest.name) continue;
    add(pkgs, ['-p', pkgSpec(root, pkg)]);
    add(flags, targetFlags(root, pkg, inPkg(pkg, file)));
  }
  return [...pkgs, ...flags];
}

/**
 * `name@version`, so `-p` stays unambiguous when the lock file also holds a registry copy of
 * the same crate (itertools depends on an older itertools through criterion). Plain name when
 * the version can't be read.
 */
export function pkgSpec(root: string, pkg: Pkg): string {
  const m = pkg.manifest;
  const version = m.version ?? (m.versionFromWorkspace ? loadPkg(root, '')?.manifest.workspaceVersion : undefined);
  return version ? `${m.name ?? ''}@${version}` : (m.name ?? '');
}

function usesNextest(root: string): boolean {
  return has(root, '.config/nextest.toml');
}

function testBase(root: string): string[] {
  return usesNextest(root) ? ['cargo', 'nextest', 'run'] : ['cargo', 'test'];
}

// ---------------------------------------------------------------------------
// Temporary [[test]] registration for packages with `autotests = false`.
// Cargo then compiles only declared test targets, and the agent may not edit
// Cargo.toml, so new tests/ files are declared in a marked block appended to the
// manifest for the run and stripped afterwards. A lock serializes runs that
// touch the same repository; a run killed before it could clean up is healed by
// the next adapter call, which strips any leftover block.

export interface Registration {
  /** Repository-relative path of the Cargo.toml. */
  manifest: string;
  targets: TestTarget[];
}

export const REG_MARK = '\n# >>> catchwright: temporary test targets, removed after the run';
const REG_END = '# <<< catchwright\n';

export function registrationBlock(targets: TestTarget[]): string {
  const body = targets.map((t) => `[[test]]\nname = ${JSON.stringify(t.name)}\npath = ${JSON.stringify(t.path)}\n`);
  return `${REG_MARK}\n${body.join('')}${REG_END}`;
}

export function stripRegistration(text: string): string {
  const i = text.indexOf(REG_MARK);
  return i < 0 ? text : text.slice(0, i);
}

function needsRegistration(pkg: Pkg, rel: string): string | undefined {
  if (pkg.manifest.autotests || pkg.manifest.tests.some((t) => t.path === rel)) return undefined;
  return (TOP_TEST.exec(rel) ?? DIR_TEST.exec(rel))?.[1];
}

/** Registrations for test files the caller names. */
export function registrationsForFiles(root: string, files: string[]): Registration[] {
  const byManifest = new Map<string, TestTarget[]>();
  for (const file of files) {
    const pkg = findPackage(root, file);
    const rel = pkg ? inPkg(pkg, file) : '';
    const base = pkg ? needsRegistration(pkg, rel) : undefined;
    if (!pkg || !base) continue;
    const key = pkgPath(pkg, 'Cargo.toml');
    const list = byManifest.get(key) ?? [];
    if (!list.some((t) => t.path === rel)) list.push({ name: registeredName(pkg.manifest, base), path: rel });
    byManifest.set(key, list);
  }
  return [...byManifest].map(([manifest, targets]) => ({ manifest, targets }));
}

/**
 * Top-level tests/ files of an autotests=false package that no target compiles.
 * A file another test file pulls in with `mod name;` or a path is a helper, not a target.
 */
export function unregisteredTests(root: string, pkg: Pkg): string[] {
  if (pkg.manifest.autotests) return [];
  const testsDir = join(root, pkg.dir, 'tests');
  const sources = rustFilesUnder(testsDir, 'tests', 0);
  const texts = sources.map((rel) => ({ rel, text: readText(join(root, pkg.dir, rel)) ?? '' }));
  return sources.filter((rel) => {
    const base = needsRegistration(pkg, rel);
    if (!base) return false;
    const mention = new RegExp(`\\bmod\\s+${base}\\s*;|["/]${base}(?:\\.rs|/main\\.rs)"`);
    return !texts.some((t) => t.rel !== rel && mention.test(t.text));
  });
}

function rustFilesUnder(abs: string, rel: string, depth: number): string[] {
  if (depth > 6) return [];
  return listDir(abs).flatMap((e) => {
    if (e.isDir) return rustFilesUnder(join(abs, e.name), `${rel}/${e.name}`, depth + 1);
    return e.name.endsWith('.rs') ? [`${rel}/${e.name}`] : [];
  });
}

export function registrationsForPackages(root: string, pkgs: Pkg[]): Registration[] {
  return registrationsForFiles(
    root,
    pkgs.flatMap((p) => unregisteredTests(root, p).map((rel) => pkgPath(p, rel))),
  );
}

function lockDir(root: string): string {
  const id = createHash('sha1').update(resolve(root)).digest('hex').slice(0, 16);
  return join(tmpdir(), `catchwright-rust-${id}.lock`);
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** True while another live process holds the lock; clears a lock its dead owner left. */
function lockHeld(dir: string): boolean {
  if (!existsSync(dir)) return false;
  const pid = Number(readText(join(dir, 'pid')));
  const young = Date.now() - safeMtime(dir) < 5_000;
  if ((pid > 0 && pidAlive(pid)) || (!(pid > 0) && young)) return true;
  rmSync(dir, { recursive: true, force: true });
  return false;
}

function safeMtime(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

async function acquireLock(root: string, waitMs: number): Promise<void> {
  const dir = lockDir(root);
  const deadline = Date.now() + waitMs;
  for (;;) {
    if (!lockHeld(dir)) {
      try {
        mkdirSync(dir);
        writeFileSync(join(dir, 'pid'), String(process.pid));
        return;
      } catch {
        // Lost the race to another process; wait like everyone else.
      }
    }
    if (Date.now() > deadline) throw new Error(`rust: timed out waiting for ${dir}`);
    await new Promise((r) => setTimeout(r, 250));
  }
}

/** Strips blocks a killed run left behind, unless a live run is using them. */
export function healRegistrations(root: string): void {
  if (lockHeld(lockDir(root))) return;
  for (const pkg of findPackages(root)) {
    const path = join(root, pkg.dir, 'Cargo.toml');
    const text = readText(path);
    if (text !== undefined && text.includes(REG_MARK)) writeFileSync(path, stripRegistration(text));
  }
}

function applyRegistrations(root: string, regs: Registration[]): () => void {
  for (const reg of regs) {
    const path = join(root, reg.manifest);
    writeFileSync(path, stripRegistration(readText(path) ?? '') + registrationBlock(reg.targets));
  }
  // Stripping (rather than writing back a saved copy) keeps any edit made meanwhile.
  return () => {
    for (const reg of regs) {
      const path = join(root, reg.manifest);
      const text = readText(path);
      if (text !== undefined && text.includes(REG_MARK)) writeFileSync(path, stripRegistration(text));
    }
  };
}

/** Runs `fn` with the registrations in place, and always takes them out again. */
export async function withRegistrations<T>(root: string, regs: Registration[], waitMs: number, fn: () => Promise<T>): Promise<T> {
  if (regs.length === 0) return fn();
  await acquireLock(root, waitMs);
  const undo = applyRegistrations(root, regs);
  process.once('exit', undo);
  try {
    return await fn();
  } finally {
    undo();
    process.off('exit', undo);
    rmSync(lockDir(root), { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// The test command for autotests=false packages: a small Node process that
// registers, runs cargo, and unregisters, so the harness still gets one Cmd.

export interface WrapSpec {
  root: string;
  argv: string[];
  regs: Registration[];
  timeoutMs: number;
}

function nodeEval(code: string): string[] {
  return [process.execPath, '--input-type=module', '-e', code];
}

export function wrapperArgv(spec: WrapSpec): string[] {
  return nodeEval(
    `const m = await import(${JSON.stringify(import.meta.url)}); ` +
      `process.exitCode = await m.runWrapped(${JSON.stringify(spec)});`,
  );
}

export async function runWrapped(spec: WrapSpec): Promise<number> {
  return withRegistrations(spec.root, spec.regs, spec.timeoutMs, () => runInherited(spec.argv, spec.root, spec.timeoutMs));
}

/** For the agent: runs the given test files the way Catchwright will. Files are repository-relative. */
export async function runTestFiles(root: string, files: string[], timeoutMs = 30 * 60_000): Promise<number> {
  const argv = [...testBase(root), ...selectionArgs(root, files)];
  return runWrapped({ root, argv, regs: registrationsForFiles(root, files), timeoutMs });
}

/**
 * Runs cargo with our stdout/stderr. Stops it before the harness's own hard kill
 * would (that kill takes this process too, and the manifest would stay patched
 * until the next heal).
 */
function runInherited(argv: string[], cwd: string, timeoutMs: number): Promise<number> {
  const [program, ...args] = argv;
  if (!program) return Promise.resolve(1);
  return new Promise((done) => {
    const child = spawn(program, args, { cwd, stdio: 'inherit', env: { ...process.env, ...NO_COLOR } });
    let stopping = false;
    // Signalling our own group signals us too: act on the first one only.
    const stop = (): void => {
      if (stopping) return;
      stopping = true;
      stopGroup(child.pid);
    };
    const timer = setTimeout(stop, timeoutMs);
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
    const finish = (code: number): void => {
      clearTimeout(timer);
      // After a stop our own SIGTERM may still be on its way; keep ignoring it so the cleanup runs.
      if (!stopping) {
        process.off('SIGTERM', stop);
        process.off('SIGINT', stop);
      }
      done(code);
    };
    child.on('error', () => finish(127));
    child.on('close', (code, signal) => finish(code ?? (signal ? 124 : 1)));
  });
}

/** Stops cargo and the test binaries it started; this process ignores the signal it sends its own group. */
function stopGroup(childPid: number | undefined): void {
  try {
    process.kill(-process.pid, 'SIGTERM');
  } catch {
    if (childPid !== undefined) process.kill(childPid, 'SIGTERM');
  }
}

// ---------------------------------------------------------------------------
// cargo-mutants

/**
 * A unified diff whose added lines are exactly the changed lines, with their
 * current text (cargo-mutants checks the text against the tree). Built from
 * ChangedLines so the caller's notion of "changed" is the only one.
 */
export function synthDiff(changed: ChangedLines, read: (file: string) => string | undefined): string {
  const out: string[] = [];
  for (const file of [...changed.keys()].sort()) {
    const text = read(file);
    if (text === undefined) continue;
    const lines = text.split('\n').map((l) => l.replace(/\r$/, ''));
    if (text.endsWith('\n')) lines.pop();
    const hunks: string[] = [];
    let added = 0;
    for (const [a, b] of ranges(changed.get(file) ?? [])) {
      const end = Math.min(b, lines.length);
      if (a > end) continue;
      hunks.push(`@@ -${a - 1 - added},0 +${a},${end - a + 1} @@`, ...lines.slice(a - 1, end).map((l) => `+${l}`));
      added += end - a + 1;
    }
    if (hunks.length > 0) out.push(`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, ...hunks);
  }
  return out.length > 0 ? `${out.join('\n')}\n` : '';
}

export function mutantsArgs(diff: string, outDir: string, packages: string[], opts: { nextest: boolean; jobs: number }): string[] {
  const args = ['--in-diff', diff, '--output', outDir, '--no-shuffle', '--colors', 'never', '--jobs', String(opts.jobs)];
  for (const p of packages) args.push('--package', p);
  // Doctests count: they are often the tests that already guard a change, and leaving them out
  // would report bugs as missed that the project's own examples catch. nextest can't run them.
  return opts.nextest ? [...args, '--test-tool', 'nextest'] : args;
}

interface LineCol {
  line: number;
  column: number;
}

export interface RawMutant {
  /** cargo-mutants' own description, `file:line:col: replace - with + in Type::method`. */
  name?: string;
  file: string;
  span: { start: LineCol; end: LineCol };
  replacement?: string;
  genre?: string | Record<string, unknown>;
}

interface RawOutcome {
  scenario: string | { Mutant?: RawMutant };
  summary: string;
}

export interface Outcomes {
  outcomes?: RawOutcome[];
}

const STATUS: Record<string, MutantStatus> = {
  CaughtMutant: 'killed',
  MissedMutant: 'survived',
  Timeout: 'timeout',
  Unviable: 'error',
};

/** True when the unmutated tree passed its tests (an absent baseline counts as passed). */
export function baselinePassed(o: Outcomes): boolean {
  return (o.outcomes ?? []).every((x) => typeof x.scenario !== 'string' || x.summary === 'Success');
}

/**
 * cargo-mutants' outcomes as Mutants on changed lines. A mutant spans text (a
 * whole function body, say); its line is the first changed line it covers, so a
 * body replacement counts on the line the PR changed.
 */
export function parseOutcomes(o: Outcomes, changed: ChangedLines): Mutant[] {
  const counts = new Map<string, number>();
  const out: Mutant[] = [];
  for (const x of o.outcomes ?? []) {
    const m = typeof x.scenario === 'string' ? undefined : x.scenario.Mutant;
    if (!m) continue;
    const { start, end } = m.span;
    const mutator = typeof m.genre === 'string' ? m.genre : Object.keys(m.genre ?? {})[0] ?? 'mutation';
    const replacement = oneLine(m.replacement ?? '');
    let id = `${m.file}:${start.line}:${start.column}:${mutator}:${replacement}`;
    const n = (counts.get(id) ?? 0) + 1;
    counts.set(id, n);
    if (n > 1) id += `#${n}`;
    const lines = changed.get(m.file) ?? [];
    const line = lines.filter((l) => l >= start.line && l <= end.line).sort((a, b) => a - b)[0] ?? start.line;
    out.push({ id, file: m.file, line, mutator, replacement: describe(m) ?? replacement, status: STATUS[x.summary] ?? 'error' });
  }
  return onChangedLines(out, changed);
}

/** Every mutant cargo-mutants lists before it tests any (mutants.out/mutants.json), or [] when it wrote none. */
export function readListed(outDir: string): RawMutant[] {
  const listed = readJson<unknown>(join(outDir, 'mutants.out', 'mutants.json'));
  return Array.isArray(listed) ? (listed as RawMutant[]) : [];
}

function rawKey(m: RawMutant): string {
  const { start, end } = m.span;
  const genre = typeof m.genre === 'string' ? m.genre : Object.keys(m.genre ?? {}).join(',');
  return `${m.file}:${start.line}:${start.column}-${end.line}:${end.column}:${genre}:${m.replacement ?? ''}`;
}

/**
 * Adds the listed mutants that have no outcome (the run timed out or stopped before it got to
 * them) as outcomes without a verdict, so they count as errors instead of vanishing from the score.
 */
export function withUnfinished(o: Outcomes, listed: RawMutant[]): { outcomes: Outcomes; unfinished: number } {
  const done = new Map<string, number>();
  for (const x of o.outcomes ?? []) {
    const m = typeof x.scenario === 'string' ? undefined : x.scenario.Mutant;
    if (m) done.set(rawKey(m), (done.get(rawKey(m)) ?? 0) + 1);
  }
  const extra: RawOutcome[] = [];
  for (const m of listed) {
    const left = done.get(rawKey(m)) ?? 0;
    if (left > 0) done.set(rawKey(m), left - 1);
    else extra.push({ scenario: { Mutant: m }, summary: 'Unfinished' });
  }
  return { outcomes: { ...o, outcomes: [...(o.outcomes ?? []), ...extra] }, unfinished: extra.length };
}

function oneLine(s: string): string {
  return s.replace(/\s*\n\s*/g, ' ');
}

/**
 * What the mutant does, in cargo-mutants' words ("replace - with + in BytesMut::extend_from_within"):
 * the bare replacement ("+", "Ok(0)") names neither what it replaced nor the function.
 */
export function describe(m: RawMutant): string | undefined {
  const text = m.name?.replace(/^.*?:\d+:\d+:\s*/, '');
  return text ? oneLine(text) : undefined;
}

/** Removes Cargo.lock / mutants.out if this run created them, so the tree ends as it began. */
async function keepTreeClean<T>(root: string, fn: () => Promise<T>): Promise<T> {
  const watched = ['Cargo.lock', 'mutants.out', 'mutants.out.old'].filter((f) => !has(root, f));
  try {
    return await fn();
  } finally {
    for (const f of watched) rmSync(join(root, f), { recursive: true, force: true });
  }
}

function jobs(): number {
  return Math.max(1, Math.min(4, Math.floor(availableParallelism() / 2)));
}

function owningPackages(root: string, files: string[]): Pkg[] {
  const byDir = new Map<string, Pkg>();
  for (const f of files) {
    const pkg = findPackage(root, f);
    if (pkg) byDir.set(pkg.dir, pkg);
  }
  return [...byDir.values()];
}

function readOutcomes(outDir: string, r: ExecResult): Outcomes {
  const o = readJson<Outcomes>(join(outDir, 'mutants.out', 'outcomes.json'));
  // Exit 0 without outcomes: the diff touched no mutable code.
  if (!o && r.code === 0) return { outcomes: [] };
  if (!o) throw new Error(`cargo-mutants failed (exit ${r.code}${r.timedOut ? ', timed out' : ''}):\n${tailLines(r)}`);
  if (!baselinePassed(o)) throw new Error(`cargo-mutants: the tests fail on the unmutated tree:\n${tailLines(r)}`);
  if (r.code === 5 || r.code === 6) throw new Error(`cargo-mutants rejected the diff:\n${tailLines(r)}`);
  return o;
}

async function mutate(ctx: AdapterContext, changed: ChangedLines): Promise<MutationRun> {
  const started = Date.now();
  healRegistrations(ctx.root);
  const rs = new Map([...changed].filter(([f, lines]) => owns(f) && lines.length > 0));
  const pkgs = owningPackages(ctx.root, [...rs.keys()]);
  if (rs.size === 0 || pkgs.length === 0) return { tool: TOOL, ms: 0, mutants: [] };
  const work = mkdtempSync(join(tmpdir(), 'catchwright-rust-'));
  try {
    const diff = join(work, 'changed.diff');
    writeFileSync(diff, synthDiff(rs, (f) => readText(join(ctx.root, f))));
    const names = pkgs.flatMap((p) => (p.manifest.name ? [p.manifest.name] : []));
    const args = mutantsArgs(diff, work, names, { nextest: usesNextest(ctx.root), jobs: jobs() });
    // cargo-mutants builds each mutant in a copy of the tree under TMPDIR; keeping those
    // copies in our work dir means a run killed at the time limit leaves nothing behind.
    const cmd: Cmd = { ...withOverride(ctx, 'mutate', ['cargo', 'mutants'], args), env: { ...NO_COLOR, TMPDIR: work } };
    const regs = registrationsForPackages(ctx.root, pkgs);
    ctx.log(`rust: ${cmd.argv.join(' ')}`);
    const r = await keepTreeClean(ctx.root, () => withRegistrations(ctx.root, regs, ctx.timeoutMs, () => exec(cmd)));
    if (r.timedOut) ctx.log(`rust: cargo-mutants hit the ${ctx.timeoutMs} ms limit`);
    const listed = readListed(work);
    const { outcomes, unfinished } = withUnfinished(readOutcomes(work, r), listed);
    if (unfinished > 0) ctx.log(`rust: ${unfinished} of the ${listed.length} mutants cargo-mutants listed have no outcome (${r.timedOut ? 'timed out' : `it stopped early, exit ${r.code}`}); they count as errors`);
    const mutants = parseOutcomes(outcomes, rs);
    return { tool: TOOL, ms: Date.now() - started, mutants };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Test command

function innerTimeout(ms: number): number {
  return Math.max(1_000, ms - Math.min(15_000, Math.floor(ms / 10)));
}

function testCommand(ctx: AdapterContext, files?: string[], doctests = false): Cmd {
  healRegistrations(ctx.root);
  // Doctests are left out of the suite check: new test files can't break them, and they are slow.
  const base = files || doctests ? testBase(ctx.root) : [...testBase(ctx.root), ...(usesNextest(ctx.root) ? [] : ['--tests'])];
  const select = files ? selectionArgs(ctx.root, files) : [];
  const regs = files ? registrationsForFiles(ctx.root, files) : registrationsForPackages(ctx.root, findPackages(ctx.root));
  const cmd: Cmd = { ...withOverride(ctx, 'test', base, select), env: NO_COLOR };
  if (regs.length === 0) return cmd;
  return { ...cmd, argv: wrapperArgv({ root: ctx.root, argv: cmd.argv, regs, timeoutMs: innerTimeout(ctx.timeoutMs) }) };
}

// ---------------------------------------------------------------------------
// Guide for the agent

const FRAMEWORKS: Record<string, string> = {
  rstest: 'rstest (`#[rstest]` with `#[case]` for table-driven tests)',
  'test-case': 'test-case (`#[test_case(...)]`)',
  proptest: 'proptest (`proptest!` property tests)',
  quickcheck: 'quickcheck',
  insta: 'insta (snapshot assertions such as `insta::assert_debug_snapshot!`)',
  pretty_assertions: 'pretty_assertions (`use pretty_assertions::assert_eq;`)',
  'pretty-assertions': 'pretty_assertions (`use pretty_assertions::assert_eq;`)',
  tokio: 'tokio (`#[tokio::test]` for async tests)',
  'async-std': 'async-std (`#[async_std::test]`)',
  approx: 'approx (`assert_relative_eq!` for floats)',
  assert_matches: 'assert_matches',
  'assert_cmd': 'assert_cmd (for testing binaries)',
};

/** `crates/x/src/civil/time.rs` in package `crates/x` -> `civil_time`. */
export function moduleSlug(pkg: Pkg, file: string): string {
  const rel = inPkg(pkg, file).replace(/^src\//, '').replace(/\.rs$/, '');
  const parts = rel.split('/').filter((p) => p !== 'mod' && p !== 'lib' && p !== 'main');
  const slug = parts.join('_').replace(/[^A-Za-z0-9_]/g, '_');
  return slug || crateIdent(pkg.manifest) || 'crate';
}

function shellQuote(s: string): string {
  return /^[A-Za-z0-9_./=:-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

/** The command the agent runs for one file in an autotests=false package. */
export function agentRunCommand(root: string, file: string): string {
  const code =
    `const m = await import(${JSON.stringify(import.meta.url)}); ` +
    `process.exitCode = await m.runTestFiles(${JSON.stringify(resolve(root))}, process.argv.slice(1));`;
  return [...nodeEval(code), '--', file].map(shellQuote).join(' ');
}

function existingTests(root: string, pkg: Pkg): string[] {
  return rustFilesUnder(join(root, pkg.dir, 'tests'), 'tests', 0)
    .slice(0, 6)
    .map((rel) => pkgPath(pkg, rel));
}

function packageGuide(root: string, pkg: Pkg, sources: string[]): string {
  const name = pkg.manifest.name ?? '';
  const crate = crateIdent(pkg.manifest);
  const slug = moduleSlug(pkg, sources[0] ?? '');
  const file = pkgPath(pkg, `tests/${slug}_tests.rs`);
  const frameworks = [...new Set(pkg.manifest.devDeps.flatMap((d) => (FRAMEWORKS[d] ? [FRAMEWORKS[d]] : [])))];
  const existing = existingTests(root, pkg);
  const deps = [...new Set(pkg.manifest.devDeps)].map((d) => {
    const target = pkg.manifest.targetDevDeps[d];
    return target ? `${d} only where \`${target}\` holds` : d;
  });
  const lines = [
    `Package \`${name}\` (${pkg.dir || 'repository root'}), changed: ${sources.join(', ')}.`,
    `- New file: \`${file}\` (one file per changed module; if the name is taken, add a suffix). ` +
      'Put it directly in tests/, not in a subdirectory, and do not `mod` it from another file.',
    `- Import the code under test with \`use ${crate}::...;\`. Only public items are reachable; test private logic through the public functions that use it.`,
    `- Usable crates: \`${crate}\`, its dependencies, and its [dev-dependencies]` +
      (deps.length > 0 ? ` (${deps.join(', ')}).` : '.') +
      ' Do not add dependencies.',
    frameworks.length > 0
      ? `- The project already uses: ${frameworks.join('; ')}. Otherwise plain \`#[test]\` functions with \`assert_eq!\`/\`assert!\`.`
      : '- Use plain `#[test]` functions with `assert_eq!`, `assert_ne!`, `assert!` and `matches!`.',
    existing.length > 0 ? `- Existing integration tests to match in style: ${existing.join(', ')}.` : '- The package has no integration tests yet; unit tests sit in `#[cfg(test)] mod tests` blocks in src/.',
  ];
  return [...lines, ...runGuide(root, pkg, name, file)].join('\n');
}

function runGuide(root: string, pkg: Pkg, name: string, file: string): string[] {
  const testName = stem(file);
  if (pkg.manifest.autotests) {
    return [`- Run it from the repository root: \`${testBase(root).join(' ')} -p ${pkgSpec(root, pkg)} --test ${testName}\`.`];
  }
  return [
    '- This package sets `autotests = false`, so Cargo only compiles test targets listed in its Cargo.toml, and you must not edit Cargo.toml. ' +
      'Catchwright declares each new top-level tests/ file as a temporary `[[test]]` target while it runs the tests and mutation testing, then removes the entry. ' +
      'For the tests to run in the project itself later, a maintainer must add the `[[test]]` entry.',
    `- Run it from the repository root (plain \`cargo test --test ${testName}\` will not find it): ${agentRunCommand(root, file)}`,
  ];
}

function testGuide(root: string, sources: string[]): string {
  const groups = new Map<string, { pkg: Pkg; files: string[] }>();
  const orphans: string[] = [];
  for (const s of sources) {
    const pkg = findPackage(root, s);
    if (!pkg) orphans.push(s);
    else groups.set(pkg.dir, { pkg, files: [...(groups.get(pkg.dir)?.files ?? []), s] });
  }
  const intro = [
    'Rust project built with Cargo. You may only add new files, and unit tests in Rust live inside the source file ' +
      '(`#[cfg(test)] mod tests`), so write integration tests: new files in the tests/ directory of the package that owns the changed code. ' +
      'Each such file is its own test crate, compiled with the package\'s default features.',
  ];
  const body = [...groups.values()].map((g) => packageGuide(root, g.pkg, g.files));
  const tail = orphans.length > 0 ? [`No Cargo package owns: ${orphans.join(', ')}; Catchwright can't test or mutate those.`] : [];
  return [...intro, ...body, ...tail].join('\n\n');
}

// ---------------------------------------------------------------------------

function detect(root: string): boolean {
  const m = loadPkg(root, '')?.manifest;
  return m !== undefined && (m.name !== undefined || m.workspace);
}

async function tools(ctx: AdapterContext): Promise<ToolCheck[]> {
  const checks = [
    toolCheck('cargo', 'cargo', 'Install Rust with rustup: https://rustup.rs'),
    toolCheck('cargo-mutants', 'cargo-mutants', 'cargo install --locked cargo-mutants'),
  ];
  if (usesNextest(ctx.root)) checks.push(toolCheck('cargo-nextest', 'cargo-nextest', 'cargo install --locked cargo-nextest'));
  return Promise.all(checks);
}

/** cargo's own refusals, raised before anything compiles: a bad -p spec, a missing target, a bad flag. */
const CARGO_REFUSAL = /^error: (?:specification `[^`]*` is ambiguous|package ID specification `[^`]*` did not match|no test target named|unexpected argument|failed to parse manifest|could not find `Cargo\.toml`).*$/m;

/**
 * True when no test judged the code: rustc's own errors, a build script that failed, or doctests
 * that failed only because they didn't compile (each failure section says "Couldn't compile the
 * test."; a doctest or test that ran and failed has a section without it).
 */
export function buildError(r: ExecResult): boolean {
  const out = `${r.stderr}\n${r.stdout}`;
  if (/^error: (?:could not compile `|failed to run custom build command for `)/m.test(out)) return true;
  const noCompile = out.match(/^Couldn't compile the test\.\r?$/gm)?.length ?? 0;
  const failed = out.match(/^---- .+ stdout ----\r?$/gm)?.length ?? 0;
  return noCompile > 0 && noCompile === failed;
}

export function commandError(r: ExecResult): string | undefined {
  if (r.code === 0 && !r.timedOut) return undefined;
  return CARGO_REFUSAL.exec(`${r.stderr}\n${r.stdout}`)?.[0];
}

export const rustAdapter: Adapter = {
  lang: 'rust',
  mutationTool: TOOL,
  owns,
  isTestFile,
  detect,
  testGuide,
  testCommand,
  mutate,
  tools,
  commandError,
  buildError,
  // An undone change is judged by doctests too, as cargo-mutants judges a mutant.
  undoCommand: (ctx) => testCommand(ctx, undefined, true),
};
