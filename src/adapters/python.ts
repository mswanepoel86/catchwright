// Python: pytest runs the tests, cosmic-ray mutates the changed lines.
import { spawnSync } from 'node:child_process';
import type { Dirent } from 'node:fs';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { touches } from '../diff.js';
import { exec, tailLines } from '../exec.js';
import { keep } from '../guard.js';
import type { Adapter, AdapterContext, ChangedLines, Cmd, ExecResult, Mutant, MutantStatus, MutationRun, ToolCheck } from '../types.js';
import { has, NAME, onChangedLines, readText, withOverride } from './util.js';

const WIN = process.platform === 'win32';
const TEST_DIRS = new Set(['tests', 'test']);
const PROJECT_MARKERS = ['pyproject.toml', 'setup.py', 'setup.cfg', 'pytest.ini', 'tox.ini', 'requirements.txt', 'Pipfile', 'conftest.py'];
const SKIP_DIRS = new Set(['.git', '.venv', 'venv', 'node_modules', '__pycache__', '.tox', '.nox', 'build', 'dist', '.mypy_cache', '.pytest_cache', 'site-packages']);

// ---------- files ----------

export function isPythonTestFile(file: string): boolean {
  if (!file.endsWith('.py')) return false;
  const base = NAME.base(file);
  if (base === 'conftest.py' || base === 'tests.py' || /^test_.*\.py$/.test(base) || /^.+_test\.py$/.test(base)) return true;
  return NAME.dir(file).split('/').some((d) => TEST_DIRS.has(d));
}

/** `src/pkg/sub/mod.py` -> `pkg.sub.mod`; a package's `__init__.py` is the package itself. */
export function importPath(file: string, srcLayout: boolean): string {
  let p = file.replace(/\.py$/, '');
  if (srcLayout && p.startsWith('src/')) p = p.slice(4);
  p = p.replace(/\/__init__$/, '');
  return p.split('/').join('.');
}

// ---------- environment ----------

/** The project's virtualenv, so tests see the project's own dependencies. */
export function venvDir(root: string): string | undefined {
  for (const name of ['.venv', 'venv']) {
    if (existsSync(join(root, name, 'pyvenv.cfg'))) return join(root, name);
  }
  const active = process.env.VIRTUAL_ENV;
  return active && existsSync(join(active, 'pyvenv.cfg')) ? active : undefined;
}

function venvBin(venv: string, program: string): string {
  return WIN ? join(venv, 'Scripts', `${program}.exe`) : join(venv, 'bin', program);
}

export function findPython(root: string): string {
  const venv = venvDir(root);
  if (venv && existsSync(venvBin(venv, 'python'))) return venvBin(venv, 'python');
  return WIN ? 'python' : 'python3';
}

/** A `src/` layout: the package lives under src/, which must be importable without installing. */
export function isSrcLayout(root: string): boolean {
  const src = join(root, 'src');
  if (!isDir(src)) return false;
  return readdirSync(src).some((n) => n.endsWith('.py') || (isDir(join(src, n)) && !n.endsWith('.egg-info') && n !== '__pycache__'));
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * PYTHONPATH=src makes tests import the working tree even when the package is also
 * installed non-editable (mutants in src/ would otherwise never be seen). No bytecode,
 * so runs leave no __pycache__ in the tree.
 */
export function testEnv(root: string, existing = process.env.PYTHONPATH): Record<string, string> {
  const env: Record<string, string> = { PYTHONDONTWRITEBYTECODE: '1' };
  if (isSrcLayout(root)) env.PYTHONPATH = existing ? `${join(root, 'src')}${delimiter}${existing}` : join(root, 'src');
  return env;
}

/** The cache plugin would write .pytest_cache into the tree. */
export function pytestArgv(python: string, extra: string[] = []): string[] {
  return [python, '-m', 'pytest', '-q', '-p', 'no:cacheprovider', ...extra];
}

// ---------- cosmic-ray ----------

export function which(program: string, pathEnv = process.env.PATH ?? ''): string | undefined {
  const name = WIN ? `${program}.exe` : program;
  for (const dir of pathEnv.split(delimiter)) {
    if (dir && existsSync(join(dir, name))) return join(dir, name);
  }
  return undefined;
}

/**
 * The cosmic-ray launcher: the mutate override (e.g. ["uv", "run", "cosmic-ray"]), the
 * project's .venv, then PATH (pipx and pip --user put it there). cosmic-ray needn't share
 * the project's environment: it edits source text and runs the tests as a subprocess.
 */
export function cosmicRayArgv(root: string, override?: string[], pathEnv?: string): string[] {
  if (override && override.length > 0) return [...override];
  const venv = venvDir(root);
  const local = venv ? venvBin(venv, 'cosmic-ray') : undefined;
  const found = local && existsSync(local) ? local : which('cosmic-ray', pathEnv);
  return [found ?? 'cosmic-ray'];
}

/** Quotes for Python's shlex.split, which is how cosmic-ray splits its test command. */
export function shlexJoin(argv: string[]): string {
  return argv.map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'"'"'`)}'`)).join(' ');
}

/** Only `init` reads this; mutants are then run one by one with `mutate-and-test`. */
export function crConfig(file: string, testCommand: string): string {
  return [
    '[cosmic-ray]',
    `module-path = ${JSON.stringify(file)}`,
    'timeout = 60',
    'excluded-modules = []',
    `test-command = ${JSON.stringify(testCommand)}`,
    '',
    '[cosmic-ray.distributor]',
    'name = "local"',
    '',
  ].join('\n');
}

/** Ten times the clean run, at least a minute, never past the per-invocation limit. */
export function mutantTimeoutSecs(baselineMs: number, limitMs: number): number {
  const want = Math.max(60, Math.ceil((10 * baselineMs) / 1000));
  return Math.max(1, Math.min(want, Math.floor(limitMs / 1000)));
}

interface DumpMutation {
  module_path: string;
  operator_name: string;
  occurrence: number;
  start_pos: [number, number];
}

export interface DumpResult {
  worker_outcome: string;
  test_outcome: string | null;
  output: string | null;
  diff: string | null;
}

/** A mutant with the column cosmic-ray reported, for the annotation filter. */
export interface CrMutant extends Mutant {
  col: number;
  occurrence: number;
}

/** cosmic-ray counts any failed run as killed; one that never loaded the tests judged nothing. */
export function crStatus(r: DumpResult | null): MutantStatus {
  if (!r || r.worker_outcome !== 'normal') return 'error';
  if (r.test_outcome === 'survived') return 'survived';
  if (r.test_outcome !== 'killed') return 'error';
  if (r.output === 'timeout') return 'timeout';
  return notLoaded(r.output ?? '') ? 'error' : 'killed';
}

/** A test ran and failed: pytest's count, a test's setup error (`file.py::test`), unittest's failures. */
const TEST_FAILED = /\b\d+ failed\b|^ERROR \S*::|^FAILED \(.*\bfailures=/m;
/** Collection broke: a module or conftest.py didn't import, or a file didn't parse. */
const COLLECTION_ERROR = [
  /\b\d+ errors? during collection\b/,
  /^_* ?ERROR collecting /m,
  /ImportError while (?:importing test module|loading conftest)/,
  /Failed to import test module/,
  // The short summary names a file, not a test (`file.py::test`), when collecting it failed.
  /^ERROR (?:[^\s:]|:(?!:))+(?: - .*)?$/m,
];
/** A pytest summary line ("1 failed, 2 passed in 0.1s", "no tests ran in 0.1s"). */
const PYTEST_SUMMARY = /\bin \d+(?:\.\d+)?s\b/;
const RAN = /\b\d+ (?:passed|failed|xfailed|xpassed)\b/;

/**
 * True when a failed run never got to judge the code: the tests failed to collect, or none
 * ran. A test that ran and failed wins, so a failed assert or a broken fixture stays a catch.
 */
export function notLoaded(output: string): boolean {
  if (TEST_FAILED.test(output)) return false;
  if (COLLECTION_ERROR.some((re) => re.test(output))) return true;
  if (/^Ran 0 tests\b/m.test(output)) return true;
  const summary = output.split('\n').reverse().find((l) => PYTEST_SUMMARY.test(l) && /\b(?:passed|failed|errors?|skipped|deselected|no tests ran)\b/.test(l));
  return summary !== undefined && !RAN.test(summary);
}

/** pytest exits 5 when it collected no tests; otherwise the output says whether collection broke. */
export function buildError(r: ExecResult): boolean {
  if (r.code === 0 || r.timedOut) return false;
  return r.code === 5 || notLoaded(`${r.stdout}\n${r.stderr}`);
}

function replacementOf(diff: string | null): string | undefined {
  const line = diff?.split('\n').find((l) => l.startsWith('+') && !l.startsWith('+++'));
  return line === undefined ? undefined : line.slice(1).trim();
}

/**
 * Reads `cosmic-ray dump` (JSON lines of [work item, result]). Mutants the line filter
 * skipped are left out; ones that never ran (the run was cut short) count as errors.
 */
export function parseCosmicRayDump(text: string): CrMutant[] {
  const out: CrMutant[] = [];
  for (const raw of text.split('\n')) {
    const row = parseRow(raw);
    if (!row) continue;
    const [item, result] = row;
    if (result?.worker_outcome === 'skipped') continue;
    for (const m of item.mutations) {
      const file = m.module_path.replace(/\\/g, '/').replace(/^\.\//, '');
      const [line, col] = m.start_pos;
      const mutant: CrMutant = { id: '', file, line, col, occurrence: m.occurrence, mutator: m.operator_name, status: crStatus(result) };
      const replacement = replacementOf(result?.diff ?? null);
      if (replacement !== undefined) mutant.replacement = replacement;
      out.push(mutant);
    }
  }
  return assignIds(out);
}

function parseRow(raw: string): [{ mutations: DumpMutation[] }, DumpResult | null] | undefined {
  if (!raw.startsWith('[')) return undefined;
  try {
    return JSON.parse(raw) as [{ mutations: DumpMutation[] }, DumpResult | null];
  } catch {
    return undefined;
  }
}

/**
 * file:line:col:operator, with #n for the second and later mutant of one operator at one
 * spot (NumberReplacer makes two). Not cosmic-ray's occurrence: that counts from the top
 * of the module and shifts whenever anything earlier changes.
 */
function assignIds(ms: CrMutant[]): CrMutant[] {
  const sorted = [...ms].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.col - b.col || a.mutator.localeCompare(b.mutator) || a.occurrence - b.occurrence);
  const seen = new Map<string, number>();
  for (const m of sorted) {
    const key = `${m.file}:${m.line}:${m.col}:${m.mutator}`;
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    m.id = n === 0 ? key : `${key}#${n}`;
  }
  return sorted;
}

// ---------- annotations ----------

/** [startLine, startCol, endLine, endCol] of annotations no code reads at run time, as far as can be told. */
export type Spans = Record<string, Array<[number, number, number, number]>>;

// Deferred annotations (PEP 563 future import, or Python 3.14+) are kept as strings, and a
// mutant there only shows as a survivor no test can kill. But libraries read some of them at
// run time (pydantic, dataclasses, FastAPI, functools.singledispatch, typing.get_type_hints),
// so only two kinds are skipped: a plain function's parameters and return (a decorator may read
// them, so a decorated function's are kept), and annotated variables inside a function body,
// which nothing can reach. Class-body and module-level annotations are kept.
const ANNOTATIONS_PY = `
import ast, json, sys
FUNCS = (ast.FunctionDef, ast.AsyncFunctionDef)
def span(a):
    return [a.lineno, a.col_offset, a.end_lineno, a.end_col_offset]
def signature(f):
    a = f.args
    args = a.posonlyargs + a.args + a.kwonlyargs + [a.vararg, a.kwarg]
    return [x.annotation for x in args if x is not None and x.annotation is not None] + ([f.returns] if f.returns else [])
out = {}
for path in sys.argv[1:]:
    try:
        tree = ast.parse(open(path, encoding="utf-8").read())
    except Exception:
        continue
    future = any(isinstance(n, ast.ImportFrom) and n.module == "__future__" and any(a.name == "annotations" for a in n.names) for n in tree.body)
    if not (future or sys.version_info >= (3, 14)):
        continue
    spans = []
    todo = [(tree, False)]
    while todo:
        node, in_func = todo.pop()
        for child in ast.iter_child_nodes(node):
            if isinstance(child, ast.AnnAssign) and in_func:
                spans.append(span(child.annotation))
            if isinstance(child, FUNCS) and not child.decorator_list:
                spans += [span(a) for a in signature(child)]
            todo.append((child, isinstance(child, FUNCS) or (in_func and not isinstance(child, ast.ClassDef))))
    out[path] = sorted(spans)
print(json.dumps(out))
`;

export function parseSpans(stdout: string): Spans {
  try {
    const v = JSON.parse(stdout.trim()) as unknown;
    return v && typeof v === 'object' ? (v as Spans) : {};
  } catch {
    return {};
  }
}

export function inAnnotation(m: CrMutant, spans: Spans): boolean {
  const cmp = (l: number, c: number, l2: number, c2: number): number => l - l2 || c - c2;
  return (spans[m.file] ?? []).some(([sl, sc, el, ec]) => cmp(sl, sc, m.line, m.col) <= 0 && cmp(m.line, m.col, el, ec) < 0);
}

async function annotationSpans(ctx: AdapterContext, files: string[]): Promise<Spans> {
  try {
    const r = await exec({ argv: [findPython(ctx.root), '-I', '-c', ANNOTATIONS_PY, ...files], cwd: ctx.root, env: { PYTHONDONTWRITEBYTECODE: '1' }, timeoutMs: 60_000 });
    return r.code === 0 ? parseSpans(r.stdout) : {};
  } catch {
    return {};
  }
}

// ---------- same at run time ----------

// Both sources come on stdin as JSON, so neither size nor quoting touches the command line.
const SAME_PY = `
import ast, json, sys
before, after = json.loads(sys.stdin.buffer.read().decode("utf-8"))
print("same" if ast.dump(ast.parse(before)) == ast.dump(ast.parse(after)) else "differs")
`;

/**
 * True when both versions parse to the same syntax tree: a change to layout or comments only
 * (re-wrapped lines, brackets that change nothing, a trailing comma), which no test can see. Uses the project's Python; on
 * any error nothing is judged the same.
 */
export function sameRuntime(root: string, file: string, before: string, after: string): boolean {
  if (!file.endsWith('.py')) return false;
  try {
    const r = spawnSync(findPython(root), ['-I', '-c', SAME_PY], {
      cwd: root,
      input: JSON.stringify([before, after]),
      encoding: 'utf8',
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
      timeout: 30_000,
      maxBuffer: 1024 * 1024,
    });
    return r.status === 0 && r.stdout.trim() === 'same';
  } catch {
    return false;
  }
}

// ---------- running ----------

interface Plan {
  cr: string[];
  tmp: string;
  env: Record<string, string>;
  testCommand: string;
  mutantMs: number;
  saved: Map<string, Buffer>;
}

/** Per mutant: the user's test command, or pytest stopping at the first failure. */
export function mutantTestArgv(ctx: AdapterContext): string[] {
  return withOverride(ctx, 'test', pytestArgv(findPython(ctx.root), ['-x', '--tb=no', '-p', 'no:randomly'])).argv;
}

/**
 * cosmic-ray passes its own environment to the tests. PYTHONPATH goes into the test
 * command itself on POSIX, so cosmic-ray's own imports never pick up the project's src/.
 */
export function crTestCommand(argv: string[], env: Record<string, string>, win = WIN): string {
  const pp = env.PYTHONPATH;
  return shlexJoin(pp && !win ? ['env', `PYTHONPATH=${pp}`, ...argv] : argv);
}

async function must(ctx: AdapterContext, argv: string[], env: Record<string, string>, what: string, maxOutput?: number): Promise<ExecResult> {
  const r = await exec({ argv, cwd: ctx.root, env, timeoutMs: ctx.timeoutMs, ...(maxOutput ? { maxOutput } : {}) });
  if (r.code !== 0 || r.timedOut) throw new Error(`python: ${what} failed${r.timedOut ? ' (timed out)' : ''}:\n${tailLines(r)}`);
  return r;
}

const DUMP_LIMIT = 256 * 1024 * 1024;

/** Every mutant cosmic-ray would make in `file`, without running any. */
async function enumerate(ctx: AdapterContext, plan: Plan, file: string, i: number): Promise<CrMutant[]> {
  const cfg = join(plan.tmp, `cr-${i}.toml`);
  const session = join(plan.tmp, `cr-${i}.sqlite`);
  writeFileSync(cfg, crConfig(file, plan.testCommand));
  await must(ctx, [...plan.cr, 'init', cfg, session], plan.env, `cosmic-ray init ${file}`);
  const dump = await must(ctx, [...plan.cr, 'dump', session], plan.env, `cosmic-ray dump ${file}`, DUMP_LIMIT);
  // exec keeps only the tail of very long output; the head of the module would be lost.
  if (dump.stdout.length >= DUMP_LIMIT) throw new Error(`python: ${file} has too many mutants to list (cosmic-ray's list passed ${DUMP_LIMIT / 1024 / 1024} MiB)`);
  return parseCosmicRayDump(dump.stdout);
}

/** On a changed line and not inside an annotation Python never evaluates. */
export function selectMutants(all: CrMutant[], changed: ChangedLines, spans: Spans): CrMutant[] {
  return all.filter((m) => touches(changed, m.file, m.line) && !inAnnotation(m, spans));
}

/** The last JSON object `mutate-and-test` printed. */
export function parseWorkResult(stdout: string): DumpResult | undefined {
  const line = stdout.trim().split('\n').reverse().find((l) => l.startsWith('{'));
  if (!line) return undefined;
  try {
    return JSON.parse(line) as DumpResult;
  } catch {
    return undefined;
  }
}

/**
 * One cosmic-ray process per mutant, so the time limit applies to each mutant and a
 * killed run is undone before the next one starts.
 */
async function runMutant(ctx: AdapterContext, plan: Plan, m: CrMutant): Promise<Mutant> {
  const argv = [...plan.cr, 'mutate-and-test', m.file, m.mutator, String(m.occurrence), plan.testCommand];
  const r = await exec({ argv, cwd: ctx.root, env: plan.env, timeoutMs: plan.mutantMs });
  restore(ctx.root, plan.saved);
  const res = r.timedOut ? undefined : parseWorkResult(r.stdout);
  const status: MutantStatus = r.timedOut ? 'timeout' : crStatus(res ?? null);
  const why = res?.test_outcome === 'killed' ? 'stopped the tests from loading, so it is left out' : 'could not be run';
  if (status === 'error') ctx.log(`python: ${m.id} ${why}:\n${tailLines(r, 5)}`);
  return toMutant(m, status, replacementOf(res?.diff ?? null));
}

function toMutant(m: Mutant, status: MutantStatus, replacement: string | undefined): Mutant {
  const out: Mutant = { id: m.id, file: m.file, line: m.line, mutator: m.mutator, status };
  if (replacement !== undefined) out.replacement = replacement;
  return out;
}

/** cosmic-ray edits sources in place; a run cut short by a time limit can leave a mutant behind. */
function snapshot(root: string, files: string[]): Map<string, Buffer> {
  return new Map(files.map((f) => [f, readFileSync(join(root, f))]));
}

function restore(root: string, saved: Map<string, Buffer>): void {
  for (const [f, buf] of saved) {
    const path = join(root, f);
    const now = existsSync(path) ? readFileSync(path) : undefined;
    if (!now || !now.equals(buf)) writeFileSync(path, buf);
  }
}

async function crVersion(ctx: AdapterContext, cr: string[]): Promise<string> {
  try {
    const r = await exec({ argv: [...cr, '--version'], cwd: ctx.root, timeoutMs: 30_000 });
    const v = /(\d+\.\d+(?:\.\d+)?)/.exec(r.stdout + r.stderr)?.[1];
    return v ? `cosmic-ray ${v}` : 'cosmic-ray';
  } catch {
    return 'cosmic-ray';
  }
}

/** The clean suite must pass first: otherwise every mutant would look killed. */
async function plan(ctx: AdapterContext, tmp: string, saved: Map<string, Buffer>): Promise<Plan> {
  const env = testEnv(ctx.root);
  const argv = mutantTestArgv(ctx);
  const base = await exec({ argv, cwd: ctx.root, env, timeoutMs: ctx.timeoutMs });
  if (base.code !== 0 || base.timedOut) throw new Error(`python: the test suite fails before any mutation, so mutants can't be judged:\n${tailLines(base)}`);
  const crEnv: Record<string, string> = WIN ? env : { PYTHONDONTWRITEBYTECODE: '1' };
  const cr = cosmicRayArgv(ctx.root, ctx.overrides.mutate);
  return { cr, tmp, env: crEnv, testCommand: crTestCommand(argv, env), mutantMs: mutantTimeoutSecs(base.ms, ctx.timeoutMs) * 1000, saved };
}

async function mutate(ctx: AdapterContext, changed: ChangedLines): Promise<MutationRun> {
  const started = Date.now();
  const files = [...changed].filter(([f, ls]) => ls.length > 0 && existsSync(join(ctx.root, f))).map(([f]) => f);
  if (files.length === 0) return { tool: 'cosmic-ray', ms: 0, mutants: [] };
  const tmp = mkdtempSync(join(tmpdir(), 'cw-py-'));
  const saved = snapshot(ctx.root, files);
  const kept = keep(ctx.root, files);
  try {
    const p = await plan(ctx, tmp, saved);
    const spans = await annotationSpans(ctx, files);
    const todo: CrMutant[] = [];
    for (const [i, f] of files.entries()) todo.push(...selectMutants(await enumerate(ctx, p, f, i), changed, spans));
    ctx.log(`python: ${todo.length} mutants on changed lines in ${files.length} file(s)`);
    const mutants: Mutant[] = [];
    for (const m of todo) {
      mutants.push(await runMutant(ctx, p, m));
      if (mutants.length % 10 === 0) ctx.log(`python: ${mutants.length}/${todo.length} mutants done`);
    }
    return { tool: await crVersion(ctx, p.cr), ms: Date.now() - started, mutants: onChangedLines(mutants, changed) };
  } finally {
    kept.restore();
    rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------- tools ----------

async function works(argv: string[], cwd: string): Promise<boolean> {
  try {
    const r = await exec({ argv, cwd, env: { PYTHONDONTWRITEBYTECODE: '1' }, timeoutMs: 30_000 });
    return r.code === 0 && !r.timedOut;
  } catch {
    return false;
  }
}

async function tools(ctx: AdapterContext): Promise<ToolCheck[]> {
  const py = findPython(ctx.root);
  const cr = cosmicRayArgv(ctx.root, ctx.overrides.mutate);
  const venvNote = venvDir(ctx.root) ? '' : ' (no .venv found: create one with the project installed, or activate its environment)';
  // From a temp dir: in the project, pytest would load conftest.py and could fail on imports.
  const [python, pytest, cosmic] = await Promise.all([
    works([py, '--version'], tmpdir()),
    works([py, '-m', 'pytest', '--version'], tmpdir()),
    works([...cr, '--version'], tmpdir()),
  ]);
  return [
    { name: `python (${py})`, present: python, install: `Install Python 3${venvNote}` },
    { name: 'pytest', present: pytest, install: `${py} -m pip install pytest${venvNote}` },
    { name: 'cosmic-ray', present: cosmic, install: 'pipx install cosmic-ray (or pip install cosmic-ray into the project .venv)' },
  ];
}

// ---------- guide ----------

/** Existing test files, found without walking into environments or build output. */
export function findTestFiles(root: string, limit = 300): string[] {
  const out: string[] = [];
  const queue = [''];
  let dirs = 0;
  while (queue.length > 0 && out.length < limit && dirs < 2000) {
    const rel = queue.shift() ?? '';
    dirs++;
    for (const e of safeReaddir(join(root, rel))) {
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory() && !SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) queue.push(path);
      else if (e.isFile() && isPythonTestFile(path) && e.name !== 'conftest.py' && !e.name.startsWith('__')) out.push(path);
    }
  }
  return out.sort();
}

function safeReaddir(dir: string): Dirent[] {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

export type TestStyle = 'pytest' | 'unittest' | 'none';

export function testStyle(texts: string[]): TestStyle {
  let pytest = 0;
  let unittest = 0;
  for (const t of texts) {
    if (/unittest\.TestCase|\(TestCase\)/.test(t)) unittest++;
    else if (/^def test_|^\s*assert\s|import pytest/m.test(t)) pytest++;
  }
  if (pytest + unittest === 0) return 'none';
  return unittest > pytest ? 'unittest' : 'pytest';
}

const STYLE_TEXT: Record<TestStyle, string> = {
  pytest: 'The existing tests use pytest: plain `def test_...()` functions with bare `assert`, pytest fixtures and `pytest.raises` / `pytest.mark.parametrize`. Write new tests the same way.',
  unittest: 'The existing tests use unittest: `class ...(unittest.TestCase)` with `self.assert...` methods (pytest runs them). Write new tests the same way.',
  none: 'No existing tests were found. Use pytest: plain `def test_...()` functions with bare `assert`.',
};

/** Where a new test for `source` goes: beside an existing test of the module, or mirroring the package. */
export function suggestTestPath(source: string, existing: string[], srcLayout: boolean): string {
  const mod = moduleName(source);
  const same = existing.find((t) => NAME.base(t) === `test_${mod}.py` || NAME.base(t) === `${mod}_test.py`);
  if (same) return `${NAME.dir(same) ? `${NAME.dir(same)}/` : ''}test_${mod}_<topic>.py`;
  const root = existing.find((t) => t.startsWith('tests/')) ? 'tests' : existing.find((t) => t.startsWith('test/')) ? 'test' : 'tests';
  const pkg = importPath(NAME.dir(source) || '.', srcLayout).split('.').filter((s) => s && s !== '.');
  const mirror = [pkg.join('/'), pkg.slice(1).join('/')].find((d) => d && existing.some((t) => t.startsWith(`${root}/${d}/`)));
  return `${root}/${mirror ? `${mirror}/` : ''}test_${mod}.py`;
}

function moduleName(source: string): string {
  const base = NAME.base(source).replace(/\.py$/, '');
  return base === '__init__' ? NAME.base(NAME.dir(source)) || 'package' : base;
}

function pythonLabel(root: string): string {
  const py = findPython(root);
  return py.startsWith(root) ? py.slice(root.length + 1).split('\\').join('/') : py;
}

function testGuide(root: string, sources: string[]): string {
  const existing = findTestFiles(root);
  const src = isSrcLayout(root);
  const texts = existing.slice(0, 20).map((f) => readText(join(root, f)) ?? '');
  const run = `${src ? 'PYTHONPATH=src ' : ''}${pythonLabel(root)} -m pytest -q -p no:cacheprovider <test file>`;
  const lines = [
    'Python project, tests run with pytest.',
    STYLE_TEXT[testStyle(texts)],
    'Only add new test files; never edit existing tests or any conftest.py, and do not add a conftest.py where one already exists.',
    'Name new files test_<module>.py (or test_<module>_<topic>.py when that name is taken) so pytest collects them.',
    `Import the code under test by its package path${src ? ' (without the src/ prefix)' : ''}, e.g.:`,
    ...sources.map((s) => `- ${s}: \`import ${importPath(s, src)}\`, new tests in ${suggestTestPath(s, existing, src)}`),
    existing.length > 0 ? `Existing tests for reference: ${existing.slice(0, 5).join(', ')}` : 'There is no test directory yet: create tests/.',
    `Run one test file from the project root: ${run}`,
  ];
  return lines.join('\n');
}

// ---------- adapter ----------

export const pythonAdapter: Adapter = {
  lang: 'python',
  mutationTool: 'cosmic-ray',
  owns: (file) => file.endsWith('.py'),
  isTestFile: isPythonTestFile,
  detect: (root) => has(root, ...PROJECT_MARKERS),
  testGuide,
  testCommand(ctx: AdapterContext, files?: string[]): Cmd {
    const cmd = withOverride(ctx, 'test', pytestArgv(findPython(ctx.root)), files ?? []);
    return { ...cmd, env: testEnv(ctx.root) };
  },
  mutate,
  tools,
  buildError,
  sameRuntime,
};
