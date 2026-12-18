// The few git operations Catchwright needs: what changed, and what the agent touched.
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseDiff } from './diff.js';
import { exec } from './exec.js';
import type { ChangedLines } from './types.js';
import { joinHunks, parseHunks, type Hunk } from './undo.js';

async function git(root: string, args: string[]): Promise<string> {
  const r = await exec({ argv: ['git', '-c', 'core.quotepath=on', ...args], cwd: root, timeoutMs: 120_000 });
  if (r.code !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr.trim() || r.stdout.trim()}`);
  return r.stdout;
}

/** Lines added or changed between `base` and `head` (or the working tree when head is omitted). */
export async function changedLines(root: string, base: string, head?: string): Promise<ChangedLines> {
  const range = head ? [`${base}...${head}`] : [base];
  const text = await git(root, ['diff', '-U0', '--no-color', '--no-ext-diff', '--no-renames', ...range, '--']);
  return parseDiff(text);
}

/** Each changed region of the given files, joined where edits sit a few lines apart. */
export async function changedHunks(root: string, base: string, head: string | undefined, paths: string[]): Promise<Hunk[]> {
  if (paths.length === 0) return [];
  const range = head ? [`${base}...${head}`] : [base];
  const text = await git(root, ['diff', '-U0', '--no-color', '--no-ext-diff', '--no-renames', ...range, '--', ...paths]);
  return joinHunks(parseHunks(text), (f) => readFileSync(join(root, f), 'utf8').split(/\r?\n/));
}

/** The unified diff of source files, for the agent to read. */
export async function diffText(root: string, base: string, head?: string, paths: string[] = []): Promise<string> {
  const range = head ? [`${base}...${head}`] : [base];
  return git(root, ['diff', '--no-color', '--no-ext-diff', ...range, '--', ...paths]);
}

/**
 * Path → porcelain status plus a content hash, for every file git reports as
 * changed or untracked. Ignored files are not included. The hash lets an edit
 * to a file that was already dirty show up.
 */
export type Snapshot = Map<string, string>;

function contentHash(path: string): string {
  try {
    if (!statSync(path).isFile()) return 'dir';
    return createHash('sha1').update(readFileSync(path)).digest('hex');
  } catch {
    return 'gone';
  }
}

export function parsePorcelain(text: string): Snapshot {
  const snap: Snapshot = new Map();
  const parts = text.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i] ?? '';
    if (entry.length < 4) continue;
    const code = entry.slice(0, 2);
    snap.set(entry.slice(3), code);
    // A rename or copy carries its source path as the next field.
    if (code.startsWith('R') || code.startsWith('C')) i++;
  }
  return snap;
}

export async function snapshot(root: string): Promise<Snapshot> {
  const snap = parsePorcelain(await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']));
  for (const [path, code] of snap) snap.set(path, `${code}:${contentHash(join(root, path))}`);
  return snap;
}

export interface TreeChanges {
  /** Files the agent created that were not there before. */
  added: string[];
  /** Files that existed before (tracked or not) and were changed or deleted. */
  touched: string[];
}

/** What changed between two snapshots. */
export function compare(before: Snapshot, after: Snapshot): TreeChanges {
  const added: string[] = [];
  const touched: string[] = [];
  for (const [path, code] of after) {
    const was = before.get(path);
    if (was === undefined) {
      if (code.startsWith('??') || code.startsWith('A')) added.push(path);
      else touched.push(path);
    } else if (was !== code) touched.push(path);
  }
  for (const path of before.keys()) if (!after.has(path)) touched.push(path);
  return { added: added.sort(), touched: touched.sort() };
}

/** Puts tracked files back to their committed content. */
export async function restoreTracked(root: string, files: string[]): Promise<void> {
  if (files.length === 0) return;
  await git(root, ['checkout', 'HEAD', '--', ...files]);
}

export function removeFiles(root: string, files: string[]): void {
  for (const f of files) rmSync(join(root, f), { force: true });
}

export async function headSha(root: string): Promise<string> {
  return (await git(root, ['rev-parse', 'HEAD'])).trim();
}

export async function isTracked(root: string, file: string): Promise<boolean> {
  const r = await exec({ argv: ['git', 'ls-files', '--error-unmatch', '--', file], cwd: root, timeoutMs: 30_000 });
  return r.code === 0;
}

/**
 * Catchwright reads paths from git relative to the repository's top level, so --root must
 * be that top level. Throws with what to pass instead when it isn't.
 */
export async function requireTopLevel(root: string): Promise<void> {
  const prefix = (await git(root, ['rev-parse', '--show-prefix'])).trim();
  if (prefix === '') return;
  const top = (await git(root, ['rev-parse', '--show-toplevel'])).trim();
  throw new Error(`--root must be the repository's top level in 0.1 (${root} is ${prefix.replace(/\/$/, '')} inside ${top}); pass --root ${top}`);
}
