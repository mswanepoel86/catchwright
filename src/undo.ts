// "The change undone": each changed hunk, put back to its old code, is one more planted bug.
// A mutation tool changes an operator or a value; it says nothing about whether the tests
// notice the change itself. Undoing a hunk asks exactly that, in every language, because
// it needs nothing but the project's own test command.
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { keep } from './guard.js';
import { join } from 'node:path';
import { headPath } from './diff.js';
import { exec } from './exec.js';
import type { Adapter, AdapterContext, Cmd, Mutant, MutantStatus } from './types.js';

/** One changed region of a file: its old lines and the head lines that replaced them. */
export interface Hunk {
  file: string;
  /** First head line of the region, 1-based; for a pure deletion, the line the old code goes before. */
  start: number;
  /** Head lines the region spans (0 for a pure deletion). */
  newLines: string[];
  oldLines: string[];
  /** The change added the whole file: undoing it removes the file. */
  created?: boolean;
}

export const UNDO_MUTATOR = 'ChangeUndone';

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** Hunks closer than this many unchanged lines are one region: undone together, reported once. */
const JOIN_GAP = 3;

interface Raw {
  file: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  minus: string[];
  plus: string[];
  created: boolean;
}

/** Parses `git diff -U0` text into hunks, per file, in head order. */
export function parseHunks(text: string): Hunk[] {
  const raws: Raw[] = [];
  let file: string | undefined;
  let cur: Raw | undefined;
  let created = false;
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      file = undefined;
      cur = undefined;
      created = false;
    } else if (line === '--- /dev/null') {
      created = true;
    } else if (line.startsWith('+++ ')) {
      file = headPath(line.slice(4));
    } else if (file && HUNK.test(line)) {
      const m = HUNK.exec(line) as RegExpExecArray;
      cur = {
        file,
        oldStart: Number(m[1]),
        oldCount: m[2] === undefined ? 1 : Number(m[2]),
        newStart: Number(m[3]),
        newCount: m[4] === undefined ? 1 : Number(m[4]),
        minus: [],
        plus: [],
        created,
      };
      raws.push(cur);
    } else if (cur && line.startsWith('-') && !line.startsWith('--- ')) {
      cur.minus.push(line.slice(1));
    } else if (cur && line.startsWith('+')) {
      cur.plus.push(line.slice(1));
    }
  }
  return raws.map(toHunk);
}

function toHunk(r: Raw): Hunk {
  // git puts a pure deletion's new start on the line before the gap.
  const start = r.newCount === 0 ? r.newStart + 1 : r.newStart;
  return { file: r.file, start, newLines: r.plus, oldLines: r.minus, ...(r.created ? { created: true } : {}) };
}

/**
 * Joins hunks of one file that sit within a few lines of each other, filling the gap with
 * the head file's own lines (the same on both sides), so one undo covers one edit.
 */
export function joinHunks(hunks: Hunk[], read: (file: string) => string[]): Hunk[] {
  const out: Hunk[] = [];
  for (const h of hunks) {
    const last = out[out.length - 1];
    const lastEnd = last ? last.start + last.newLines.length : 0;
    if (last && last.file === h.file && h.start - lastEnd <= JOIN_GAP) {
      const gap = read(h.file).slice(lastEnd - 1, h.start - 1);
      out[out.length - 1] = {
        file: last.file,
        start: last.start,
        newLines: [...last.newLines, ...gap, ...h.newLines],
        oldLines: [...last.oldLines, ...gap, ...h.oldLines],
        ...(last.created ? { created: true } : {}),
      };
    } else {
      out.push({ ...h });
    }
  }
  return out;
}

const PYTHON = /\.pyi?$/;
/** Python: `#` comments and docstring quotes. Indentation is code there, so it is kept. */
const PY_COMMENT = /^\s*(?:#|"""|''')/;
/** C-family: line comments, block comment openers, and a block comment's star lines; never `*p = 1;` or `--i;`. */
const C_COMMENT = /^\s*(?:\/\/|\/\*|\*(?:\s|\/|$))/;

/** True when the old and new code differ only in blank lines and whole-line comments. */
export function onlyComments(h: Hunk): boolean {
  const py = PYTHON.test(h.file);
  const comment = py ? PY_COMMENT : C_COMMENT;
  const code = (ls: string[]): string =>
    ls
      .filter((l) => l.trim() !== '' && !comment.test(l))
      .map((l) => (py ? l.trimEnd() : l.trim()))
      .join('\n');
  return code(h.oldLines) === code(h.newLines);
}

/** The file with this hunk put back to its old code. Undefined when the file no longer matches the hunk. */
export function undone(text: string, h: Hunk): string | undefined {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.split(/\r?\n/);
  const at = h.start - 1;
  const here = lines.slice(at, at + h.newLines.length);
  if (here.length !== h.newLines.length || here.some((l, i) => l !== h.newLines[i])) return undefined;
  lines.splice(at, h.newLines.length, ...h.oldLines);
  return lines.join(eol);
}

export function undoId(h: Hunk): string {
  return `undo:${h.file}:${h.start}`;
}

/** How the agent and the report see the old code: its first lines, joined. */
function oldCode(h: Hunk): string {
  const code = h.oldLines.map((l) => l.trim()).filter((l) => l !== '');
  if (h.created) return 'without the new file';
  if (code.length === 0) return 'without the added lines';
  const text = code.join(' ');
  return `back to: ${text.length > 140 ? `${text.slice(0, 140)}...` : text}`;
}

export function undoMutant(h: Hunk, status: MutantStatus): Mutant {
  const end = h.start + Math.max(h.newLines.length, 1) - 1;
  return {
    id: undoId(h),
    file: h.file,
    line: h.start,
    ...(end > h.start ? { endLine: end } : {}),
    mutator: UNDO_MUTATOR,
    replacement: oldCode(h),
    status,
  };
}

/** The command that judges an undone hunk: the user's suite command, else the adapter's own. */
export function undoCommand(adapter: Adapter, ctx: AdapterContext): Cmd {
  const own = ctx.overrides.suite;
  if (own && own.length > 0) return { argv: [...own], cwd: ctx.root, timeoutMs: ctx.timeoutMs };
  return adapter.undoCommand ? adapter.undoCommand(ctx) : adapter.testCommand(ctx);
}

export interface UndoOptions {
  /** Hunks to undo, from the plan. */
  hunks: Hunk[];
  /** Stop after this many; the rest are reported as not run. */
  limit: number;
  /** How long the suite took on the unchanged code, to bound a run that hangs. */
  suiteMs?: number;
}

/** Hunks worth undoing: this adapter's source files, not tests, with more than comments changed. */
export function undoable(adapter: Adapter, hunks: Hunk[]): Hunk[] {
  return hunks.filter((h) => adapter.owns(h.file) && !adapter.isTestFile(h.file) && !onlyComments(h));
}

export function judge(adapter: Adapter, r: { code: number; timedOut: boolean; stdout: string; stderr: string; ms: number }): MutantStatus {
  if (r.timedOut) return 'timeout';
  if (r.code === 0) return 'survived';
  return adapter.buildError?.(r) ? 'error' : 'killed';
}

/** Puts every hunk in the set back to its old code at once, runs cmd, and restores the files. */
async function undoSet(adapter: Adapter, ctx: AdapterContext, cmd: Cmd, set: Hunk[], skipSame: boolean): Promise<MutantStatus | undefined> {
  const files = [...new Set(set.map((h) => h.file))];
  const texts = new Map(files.map((f) => [f, readFileSync(join(ctx.root, f), 'utf8')]));
  const olds = new Map<string, string>();
  for (const f of files) {
    let text: string | undefined = texts.get(f);
    // Bottom up, so each hunk's line numbers still hold.
    for (const h of set.filter((x) => x.file === f).sort((a, b) => b.start - a.start)) text = text === undefined ? undefined : undone(text, h);
    if (text === undefined) return undefined;
    olds.set(f, text);
  }
  if (skipSame && files.every((f) => adapter.sameRuntime?.(ctx.root, f, olds.get(f) as string, texts.get(f) as string))) return undefined;
  const gone = new Set(set.filter((h) => h.created).map((h) => h.file));
  const kept = keep(ctx.root, files);
  try {
    for (const [f, text] of olds) {
      if (gone.has(f) && text.trim() === '') rmSync(join(ctx.root, f));
      else writeFileSync(join(ctx.root, f), text);
    }
    return judge(adapter, await exec(cmd));
  } finally {
    kept.restore();
  }
}

/** A mutant for several hunks undone together: a whole file, or the whole change. */
function groupMutant(set: Hunk[], status: MutantStatus, what: 'file' | 'change'): Mutant {
  const first = set[0] as Hunk;
  const mine = set.filter((h) => h.file === first.file);
  const last = mine[mine.length - 1] as Hunk;
  const end = last.start + Math.max(last.newLines.length, 1) - 1;
  return {
    id: what === 'file' ? `undo:${first.file}` : 'undo:*',
    file: first.file,
    line: first.start,
    ...(end > first.start ? { endLine: end } : {}),
    mutator: UNDO_MUTATOR,
    replacement: what === 'file' ? `every change in ${first.file} undone together` : `every change undone together (${new Set(set.map((h) => h.file)).size} files)`,
    status,
  };
}

/** How long one undone change may run: five times a full suite run, at least a minute, never past the overall limit. */
export function undoTimeLimit(timeoutMs: number, suiteMs?: number): number {
  return suiteMs === undefined ? timeoutMs : Math.min(timeoutMs, Math.max(60_000, suiteMs * 5));
}

/**
 * Undoes each hunk in turn, runs the tests, and puts the file back. A hunk the tests
 * don't notice survives. A hunk whose old code no longer builds (it leans on another
 * hunk) is an error and left out of the score, as mutation tools do; then the hunks of
 * its file are undone together, and if that won't build either, the whole change.
 */
export async function undoMutants(adapter: Adapter, ctx: AdapterContext, opts: UndoOptions): Promise<Mutant[]> {
  const hunks = undoable(adapter, opts.hunks);
  const base = undoCommand(adapter, ctx);
  const bound = (ms: number): number => undoTimeLimit(ctx.timeoutMs, ms);
  let cmd: Cmd = { ...base, timeoutMs: opts.suiteMs ? bound(opts.suiteMs) : ctx.timeoutMs };
  // Without a timed suite (catchwright score), the first undo the tests don't notice ran the
  // whole suite: bound the rest by it, so one that hangs doesn't wait out the full time limit.
  let timed = opts.suiteMs !== undefined;
  const out: Mutant[] = [];
  let runs = 0;
  const tried = async (set: Hunk[], make: (st: MutantStatus) => Mutant): Promise<MutantStatus | undefined> => {
    if (runs >= opts.limit) return undefined;
    const started = Date.now();
    const status = await undoSet(adapter, ctx, cmd, set, true);
    if (status === undefined) return undefined;
    if (!timed && status === 'survived') {
      timed = true;
      cmd = { ...cmd, timeoutMs: bound(Date.now() - started) };
    }
    runs++;
    const m = make(status);
    ctx.log(`change undone at ${m.file}:${m.line}${set.length > 1 ? ` (${set.length} regions)` : ''}: ${status === 'killed' ? 'caught' : status}`);
    out.push(m);
    return status;
  };
  for (const h of hunks) await tried([h], (st) => undoMutant(h, st));
  const broken = [...new Set(out.filter((m) => m.status === 'error').map((m) => m.file))];
  let stillBroken = false;
  for (const f of broken) {
    const set = hunks.filter((h) => h.file === f);
    const st = set.length > 1 ? await tried(set, (s) => groupMutant(set, s, 'file')) : 'error';
    if (st === 'error') stillBroken = true;
  }
  if (stillBroken && new Set(hunks.map((h) => h.file)).size > 1) await tried(hunks, (s) => groupMutant(hunks, s, 'change'));
  if (runs >= opts.limit && hunks.length > out.length) ctx.log(`change undone: stopped at the limit of ${opts.limit} run(s)`);
  return out;
}
