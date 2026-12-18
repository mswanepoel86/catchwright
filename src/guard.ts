// Puts back files Catchwright changes in place (planted bugs, test files moved aside)
// when a run stops early: on Ctrl-C, a kill, a hang-up or a crash, and, for a run that
// was killed outright, on the next start.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** A record on disk of what the files looked like, for a run killed before it could put them back. */
interface Journal {
  pid: number;
  root: string;
  createdAt?: number;
  /** Repository-relative path to the file's bytes in base64, or null when the file didn't exist. */
  files: Record<string, string | null>;
}

export interface Kept {
  /** Writes the saved bytes back where they differ, and forgets the record. */
  restore(): void;
}

const live = new Map<number, () => void>();
const gitDirs = new Map<string, string | undefined>();
let seq = 0;
let installed = false;
let stopping = false;
let stopChildren: (graceMs: number) => Promise<void> = () => Promise.resolve();

const SIGNALS = { SIGINT: 2, SIGTERM: 15, SIGHUP: 1 } as const;

/** True once a stop has begun: nothing new should start. */
export function isStopping(): boolean {
  return stopping;
}

/** exec registers how to stop the programs it started, so a stop doesn't leave them writing. */
export function onStopChildren(fn: (graceMs: number) => Promise<void>): void {
  stopChildren = fn;
}

/** Signal handlers that stop child programs, put files back, and exit as the signal would. */
export function installStopHandlers(): void {
  if (installed) return;
  installed = true;
  for (const [sig, num] of Object.entries(SIGNALS)) {
    process.on(sig, () => {
      void stop(num);
    });
  }
  process.on('exit', restoreAll);
}

async function stop(num: number): Promise<void> {
  if (stopping) return;
  stopping = true;
  const n = live.size;
  try {
    await stopChildren(3000);
  } finally {
    restoreAll();
    if (n > 0) process.stderr.write('catchwright: stopped; files changed for the run are back as they were\n');
    process.exit(128 + num);
  }
}

function restoreAll(): void {
  for (const fn of [...live.values()].reverse()) {
    try {
      fn();
    } catch (e) {
      process.stderr.write(`catchwright: couldn't put a file back: ${e instanceof Error ? e.message : String(e)}\n`);
    }
  }
  live.clear();
}

function gitDir(root: string): string | undefined {
  if (!gitDirs.has(root)) {
    let dir: string | undefined;
    try {
      dir = execFileSync('git', ['rev-parse', '--absolute-git-dir'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || undefined;
    } catch {
      dir = undefined;
    }
    gitDirs.set(root, dir);
  }
  return gitDirs.get(root);
}

function journalDir(root: string): string | undefined {
  const g = gitDir(root);
  return g ? join(g, 'catchwright-keep') : undefined;
}

function read(path: string): Buffer | undefined {
  try {
    return readFileSync(path);
  } catch {
    return undefined;
  }
}

function putBack(root: string, saved: Map<string, Buffer | undefined>): void {
  for (const [f, buf] of saved) {
    const path = join(root, f);
    const now = read(path);
    if (buf === undefined) {
      if (now !== undefined) rmSync(path, { force: true });
    } else if (!now || !now.equals(buf)) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, buf);
    }
  }
}

/**
 * Saves the files' bytes before they are changed in place, so they are put back however the
 * run ends. Call restore() when done with them.
 */
export function keep(root: string, files: string[]): Kept {
  installStopHandlers();
  const saved = new Map(files.map((f) => [f, read(join(root, f))]));
  const id = ++seq;
  const dir = journalDir(root);
  const record = dir ? join(dir, `${process.pid}-${id}.json`) : undefined;
  if (dir && record) {
    const journal: Journal = { pid: process.pid, root, createdAt: Date.now(), files: Object.fromEntries([...saved].map(([f, b]) => [f, b ? b.toString('base64') : null])) };
    mkdirSync(dir, { recursive: true });
    writeFileSync(record, JSON.stringify(journal));
  }
  let done = false;
  const restore = (): void => {
    if (done) return;
    done = true;
    live.delete(id);
    putBack(root, saved);
    if (record) rmSync(record, { force: true });
  };
  live.set(id, restore);
  return { restore };
}

/**
 * A fresh place to move test files aside: inside .git, on the same disk as the tree and where no
 * test runner looks (a folder in the run directory could be found by test discovery).
 */
export function asideDir(root: string): string {
  const g = gitDir(root);
  const dir = g ? join(g, 'catchwright-aside', `${process.pid}-${++seq}`) : mkdtempSync(join(tmpdir(), 'catchwright-aside-'));
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Runs fn if the run stops before release() is called. For clean-up that isn't a saved file. */
export function onStop(fn: () => void): () => void {
  installStopHandlers();
  const id = ++seq;
  live.set(id, fn);
  return () => {
    live.delete(id);
  };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function staleJournals(root: string): { path: string; journal: Journal }[] {
  const dir = journalDir(root);
  if (!dir || !existsSync(dir)) return [];
  const out: { path: string; journal: Journal }[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    let journal: Journal;
    try {
      journal = JSON.parse(readFileSync(path, 'utf8')) as Journal;
    } catch {
      continue;
    }
    if (journal.pid === process.pid || alive(journal.pid)) continue;
    out.push({ path, journal });
  }
  return out;
}

function savedOf(journal: Journal): Map<string, Buffer | undefined> {
  return new Map(Object.entries(journal.files).map(([f, b]) => [f, b === null ? undefined : Buffer.from(b, 'base64')]));
}

/** Files a run that was killed outright left changed. Records whose files are already back are dropped. */
export function stranded(root: string): string[] {
  const out = new Set<string>();
  for (const { path, journal } of staleJournals(root)) {
    const left = [...savedOf(journal)].filter(([f, buf]) => {
      const now = read(join(root, f));
      return buf === undefined ? now !== undefined : !now || !now.equals(buf);
    });
    if (left.length === 0) rmSync(path, { force: true });
    for (const [f] of left) out.add(f);
  }
  return [...out].sort();
}

function journalTime(path: string, journal: Journal): number {
  if (typeof journal.createdAt === 'number') return journal.createdAt;
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

/** Puts back what a killed run left changed; returns the files written. */
export function restoreStranded(root: string): string[] {
  const files = stranded(root);
  // Oldest record last, so a file kept twice ends with the bytes from before the first change.
  const journals = staleJournals(root).sort(
    (a, b) => journalTime(b.path, b.journal) - journalTime(a.path, a.journal) || b.path.localeCompare(a.path, undefined, { numeric: true }),
  );
  for (const { path, journal } of journals) {
    putBack(root, savedOf(journal));
    rmSync(path, { force: true });
  }
  return files;
}

/** Stops a command early when an earlier run left planted bugs or moved files behind. */
export function refuseIfStranded(root: string): void {
  const files = stranded(root);
  if (files.length === 0) return;
  const list = files.slice(0, 10).join(', ') + (files.length > 10 ? `, and ${files.length - 10} more` : '');
  throw new Error(
    `an earlier run was killed before it could put back ${files.length} file(s) it had changed: ${list}. ` +
      'Run `catchwright restore` to put them back as they were before that run (check `git diff` first if you have edited them since).',
  );
}
