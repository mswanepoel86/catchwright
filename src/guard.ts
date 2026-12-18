// Puts back files Catchwright changes in place (planted bugs, test files moved aside)
// when a run stops early: on Ctrl-C, a kill, a hang-up or a crash, and, for a run that
// was killed outright, on the next start.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

/** Who wrote a record: a run id of its own, and the process with its start time, so a reused pid isn't taken for the same run. */
interface Owner {
  run: string;
  pid: number;
  /** The process's start time from /proc, where there is one. */
  start?: string;
}

/** A record on disk of what the files looked like, for a run killed before it could put them back. */
interface Journal extends Partial<Owner> {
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
const tops = new Map<string, string>();
let seq = 0;
let attached = false;
let permanent = false;
let stopping = false;
let stopChildren: (graceMs: number) => Promise<void> = () => Promise.resolve();

const SIGNALS = { SIGINT: 2, SIGTERM: 15, SIGHUP: 1 } as const;
const handlers = new Map<string, () => void>(Object.keys(SIGNALS).map((sig) => [sig, (): void => void stop(SIGNALS[sig as keyof typeof SIGNALS])]));

/** Start time of a process from /proc (Linux), so a pid reused by another process isn't mistaken for it. */
function startOf(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    // Field 22, counted after the command name, which is in parentheses and may hold spaces.
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  } catch {
    return undefined;
  }
}

const OWN_START = startOf(process.pid);
const OWNER: Owner = { run: randomBytes(6).toString('hex'), pid: process.pid, ...(OWN_START !== undefined ? { start: OWN_START } : {}) };

/** True once a stop has begun: nothing new should start. */
export function isStopping(): boolean {
  return stopping;
}

/** exec registers how to stop the programs it started, so a stop doesn't leave them writing. */
export function onStopChildren(fn: (graceMs: number) => Promise<void>): void {
  stopChildren = fn;
}

function attach(): void {
  if (attached) return;
  attached = true;
  for (const [sig, fn] of handlers) process.on(sig, fn);
  process.on('exit', restoreAll);
}

function detach(): void {
  if (!attached || permanent || live.size > 0 || stopping) return;
  attached = false;
  for (const [sig, fn] of handlers) process.off(sig, fn);
  process.off('exit', restoreAll);
}

/**
 * Signal handlers that stop child programs, put files back, and exit as the signal would.
 * The CLI keeps them for the whole run; a program using Catchwright as a library gets them
 * only while files are changed in place, so its own handling is left alone the rest of the time.
 */
export function installStopHandlers(always = false): void {
  if (always) permanent = true;
  attach();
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

function git(root: string, args: string[]): string | undefined {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || undefined;
  } catch {
    return undefined;
  }
}

function gitDir(root: string): string | undefined {
  if (!gitDirs.has(root)) gitDirs.set(root, git(root, ['rev-parse', '--absolute-git-dir']));
  return gitDirs.get(root);
}

/** The repository's top level: records hold paths relative to it, whatever folder a command runs from. */
function topOf(root: string): string {
  if (!tops.has(root)) tops.set(root, git(root, ['rev-parse', '--show-toplevel']) ?? root);
  return tops.get(root) as string;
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

function track(fn: () => void): number {
  const id = ++seq;
  live.set(id, fn);
  attach();
  return id;
}

function untrack(id: number): void {
  live.delete(id);
  detach();
}

/**
 * Saves the files' bytes before they are changed in place, so they are put back however the
 * run ends. Call restore() when done with them.
 */
export function keep(root: string, files: string[]): Kept {
  const saved = new Map(files.map((f) => [f, read(join(root, f))]));
  const dir = journalDir(root);
  const record = dir ? join(dir, `${OWNER.run}-${seq + 1}.json`) : undefined;
  let done = false;
  const restore = (): void => {
    if (done) return;
    done = true;
    untrack(id);
    putBack(root, saved);
    if (record) rmSync(record, { force: true });
  };
  const id = track(restore);
  if (dir && record) {
    const journal: Journal = { ...OWNER, root, createdAt: Date.now(), files: Object.fromEntries([...saved].map(([f, b]) => [f, b ? b.toString('base64') : null])) };
    mkdirSync(dir, { recursive: true });
    // wx: never write over another run's record.
    writeFileSync(record, JSON.stringify(journal), { flag: 'wx' });
  }
  return { restore };
}

/** Runs fn if the run stops before release() is called. For clean-up that isn't a saved file. */
export function onStop(fn: () => void): () => void {
  const id = track(fn);
  return () => untrack(id);
}

/** Whether the process that wrote a record is still running: same pid, and the same process where /proc can tell. */
function alive(o: Partial<Owner> & { pid: number }): boolean {
  if (o.run === OWNER.run) return true;
  try {
    process.kill(o.pid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EPERM') return false;
  }
  if (o.start === undefined) return o.pid !== process.pid;
  const now = startOf(o.pid);
  return now === undefined || now === o.start;
}

/**
 * A fresh place to move test files aside: inside .git, on the same disk as the tree and where no
 * test runner looks (a folder in the run directory could be found by test discovery).
 */
export function asideDir(root: string): string {
  const g = gitDir(root);
  const name = `${OWNER.run}.${OWNER.pid}.${OWNER.start ?? ''}.${++seq}`;
  const dir = g ? join(g, 'catchwright-aside', name) : mkdtempSync(join(tmpdir(), 'catchwright-aside-'));
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Aside folders left by runs that are no longer running; their files are put back from the records. */
function staleAside(root: string): string[] {
  const g = gitDir(root);
  const dir = g ? join(g, 'catchwright-aside') : undefined;
  if (!dir || !existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => {
      const [run, pid, start] = name.split('.');
      return !alive({ run, pid: Number(pid), ...(start ? { start } : {}) });
    })
    .map((name) => join(dir, name));
}

function staleJournals(root: string): { path: string; journal: Journal }[] {
  const dir = journalDir(root);
  if (!dir || !existsSync(dir)) return [];
  const out: { path: string; journal: Journal }[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (!name.endsWith('.json')) continue;
    let journal: Journal;
    try {
      journal = JSON.parse(readFileSync(path, 'utf8')) as Journal;
    } catch {
      continue;
    }
    if (alive(journal)) continue;
    out.push({ path, journal });
  }
  return out;
}

function savedOf(journal: Journal): Map<string, Buffer | undefined> {
  return new Map(Object.entries(journal.files).map(([f, b]) => [f, b === null ? undefined : Buffer.from(b, 'base64')]));
}

function differs(root: string, f: string, buf: Buffer | undefined): boolean {
  const now = read(join(root, f));
  return buf === undefined ? now !== undefined : !now || !now.equals(buf);
}

/** Files a run that was killed outright left changed. Records whose files are already back are dropped. */
export function stranded(root: string): string[] {
  const top = topOf(root);
  const out = new Set<string>();
  for (const { path, journal } of staleJournals(root)) {
    const left = [...savedOf(journal)].filter(([f, buf]) => differs(top, f, buf));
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

/**
 * Puts back what a killed run left changed; returns the files written and where the bytes they
 * held were saved first, so an edit made since the kill isn't lost.
 */
export function restoreStranded(root: string): { files: string[]; saved?: string } {
  const top = topOf(root);
  const files = stranded(root);
  const backup = files.length > 0 && journalDir(root) ? join(journalDir(root) as string, 'replaced', String(Date.now())) : undefined;
  for (const f of backup ? files : []) {
    const now = read(join(top, f));
    if (now === undefined) continue;
    const to = join(backup as string, f);
    mkdirSync(dirname(to), { recursive: true });
    writeFileSync(to, now);
  }
  // Oldest record last, so a file kept twice ends with the bytes from before the first change.
  const journals = staleJournals(root).sort(
    (a, b) => journalTime(b.path, b.journal) - journalTime(a.path, a.journal) || b.path.localeCompare(a.path, undefined, { numeric: true }),
  );
  for (const { path, journal } of journals) {
    putBack(top, savedOf(journal));
    rmSync(path, { force: true });
  }
  for (const dir of staleAside(root)) rmSync(dir, { recursive: true, force: true });
  return backup ? { files, saved: backup } : { files };
}

/** Stops a command early when an earlier run left planted bugs or moved files behind. */
export function refuseIfStranded(root: string): void {
  const files = stranded(root);
  if (files.length === 0) return;
  const list = files.slice(0, 10).join(', ') + (files.length > 10 ? `, and ${files.length - 10} more` : '');
  throw new Error(
    `an earlier run was killed before it could put back ${files.length} file(s) it had changed: ${list}. ` +
      'Run `catchwright restore` to put them back as they were before that run; their current contents are saved under .git/catchwright-keep/replaced/ first.',
  );
}
