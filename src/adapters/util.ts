// Small helpers the language adapters share.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { onPath } from '../exec.js';
import type { AdapterContext, ChangedLines, Cmd, Mutant, ToolCheck } from '../types.js';

export function has(root: string, ...names: string[]): boolean {
  return names.some((n) => existsSync(join(root, n)));
}

export function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

export function readJson<T>(path: string): T | undefined {
  const t = readText(path);
  if (t === undefined) return undefined;
  try {
    return JSON.parse(t) as T;
  } catch {
    return undefined;
  }
}

/** A user override from the config wins over the adapter's own command. */
export function withOverride(ctx: AdapterContext, kind: 'test' | 'mutate', fallback: string[], extra: string[] = []): Cmd {
  const o = ctx.overrides[kind];
  return { argv: o && o.length > 0 ? [...o, ...extra] : [...fallback, ...extra], cwd: ctx.root, timeoutMs: ctx.timeoutMs };
}

/** Drops mutants that are not on a changed line, and duplicates by id. */
/** Mutants that touch a changed line: start there, or span one (a multi-line literal or block). */
export function onChangedLines(mutants: Mutant[], changed: ChangedLines): Mutant[] {
  const seen = new Set<string>();
  return mutants.filter((m) => {
    if (seen.has(m.id)) return false;
    seen.add(m.id);
    const lines = changed.get(m.file);
    if (!lines) return false;
    const end = m.endLine ?? m.line;
    return lines.some((l) => l >= m.line && l <= end);
  });
}

export async function toolCheck(name: string, program: string, install: string): Promise<ToolCheck> {
  return { name, present: await onPath(program), install };
}

/** Test-file patterns shared by several languages' conventions. */
export const NAME = {
  base(path: string): string {
    return path.slice(path.lastIndexOf('/') + 1);
  },
  dir(path: string): string {
    const i = path.lastIndexOf('/');
    return i < 0 ? '' : path.slice(0, i);
  },
};

/** One command line for a POSIX shell (or Python's shlex.split), quoting only what needs it. */
export function shellJoin(argv: string[]): string {
  return argv.map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'"'"'`)}'`)).join(' ');
}
