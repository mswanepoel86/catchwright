// Reads a unified diff (git diff -U0) into the lines each file gained or changed.
import type { ChangedLines } from './types.js';

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/;

/**
 * Parses `git diff -U0 --no-color base head`. Only added and changed lines count:
 * a pure deletion leaves no line to mutate in the head version, so a file whose
 * change only deletes lines is listed with no lines (its undo still counts).
 * Deleted and binary files are left out. Paths are repository-relative, as git prints them.
 */
export function parseDiff(text: string): ChangedLines {
  const out: ChangedLines = new Map();
  let file: string | undefined;
  for (const line of text.split('\n')) {
    if (line.startsWith('diff --git ')) {
      file = undefined;
    } else if (line.startsWith('+++ ')) {
      file = headPath(line.slice(4));
    } else if (file) {
      addHunk(out, file, line);
    }
  }
  return out;
}

function addHunk(out: ChangedLines, file: string, line: string): void {
  const m = HUNK.exec(line);
  if (!m) return;
  const start = Number(m[1]);
  const count = m[2] === undefined ? 1 : Number(m[2]);
  const lines = out.get(file) ?? [];
  out.set(file, lines);
  if (count === 0) return;
  for (let i = 0; i < count; i++) lines.push(start + i);
  out.set(file, lines);
}

/** `b/src/x.ts` -> `src/x.ts`; `/dev/null` (a deleted file) -> undefined. Handles git's quoting. */
export function headPath(raw: string): string | undefined {
  let p = raw.trim();
  if (p === '/dev/null') return undefined;
  if (p.startsWith('"') && p.endsWith('"')) p = unquote(p.slice(1, -1));
  return p.startsWith('b/') ? p.slice(2) : p;
}

/** Undoes git's C-style quoting; octal escapes are UTF-8 bytes. */
function unquote(s: string): string {
  const bytes: number[] = [];
  const simple: Record<string, string> = { n: '\n', t: '\t', '"': '"', '\\': '\\' };
  for (let i = 0; i < s.length; i++) {
    const ch = s.charAt(i);
    const oct = s.slice(i + 1, i + 4);
    if (ch === '\\' && /^[0-7]{3}$/.test(oct)) {
      bytes.push(parseInt(oct, 8));
      i += 3;
    } else if (ch === '\\' && i + 1 < s.length) {
      const next = s.charAt(i + 1);
      bytes.push(...Buffer.from(simple[next] ?? next, 'utf8'));
      i += 1;
    } else {
      bytes.push(...Buffer.from(ch, 'utf8'));
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

/** Keeps only the files `keep` accepts. */
export function filterFiles(changed: ChangedLines, keep: (file: string) => boolean): ChangedLines {
  return new Map([...changed].filter(([f]) => keep(f)));
}

/** Contiguous runs of lines, e.g. [3,4,5,9] -> [[3,5],[9,9]]. Tools that take line ranges use it. */
export function ranges(lines: number[]): Array<[number, number]> {
  const sorted = [...new Set(lines)].sort((a, b) => a - b);
  const out: Array<[number, number]> = [];
  for (const l of sorted) {
    const last = out[out.length - 1];
    if (last && l === last[1] + 1) last[1] = l;
    else out.push([l, l]);
  }
  return out;
}

/** True when `line` of `file` is one of the changed lines. */
export function touches(changed: ChangedLines, file: string, line: number): boolean {
  return changed.get(file)?.includes(line) ?? false;
}
