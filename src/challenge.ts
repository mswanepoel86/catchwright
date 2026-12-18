// A second opinion on "this can't be caught". When the agent says a surviving
// mutant changes no behaviour, that is a claim, not a fact. A challenge round
// hands each claim to a fresh agent whose job is to prove it wrong; the
// mutation tool then says which claims were wrong.
import { isCaught, isMissed } from './score.js';
import type { Equivalent, Mutant, MutationRun } from './types.js';

/** Line numbers a claim names, from forms such as "a.ts:12", "a.ts:12 / 19" or "lines 79, 82 and 90-92". */
export function claimLines(text: string): Set<number> {
  const lines = new Set<number>();
  for (const [, a, b] of text.matchAll(/(?<![\w.])(\d{1,6})(?:\s*[-–]\s*(\d{1,6}))?(?![\w.])/g)) {
    const from = Number(a);
    const to = b === undefined ? from : Number(b);
    if (to >= from && to - from <= 50) for (let n = from; n <= to; n++) lines.add(n);
    else lines.add(from);
  }
  return lines;
}

/** One place a claim names: a path, the lines right after it, and the words up to the next path. */
export interface ClaimSpot {
  path: string;
  lines: Set<number>;
  rest: string;
}

const PATH = /[\w@./$[\]-]*[\w\]-]\.[A-Za-z]\w*(?=`?(?::\d|#L\d|,?\s+\(?lines?\s+\d|\s|$|`))/g;
const LINE_SPEC = /^`?(?::|#L|,?\s+\(?lines?\s+)((?:\d{1,6}(?:\s*[-–]\s*\d{1,6})?)(?:\s*(?:,|\/|and)\s*\d{1,6}(?:\s*[-–]\s*\d{1,6})?)*)/;

/** The places a claim names. Only the line numbers right after a path count, not numbers in the prose. */
export function claimSpots(text: string): ClaimSpot[] {
  const found = [...text.matchAll(PATH)];
  return found.flatMap((f, i) => {
    const after = text.slice((f.index ?? 0) + f[0].length, found[i + 1]?.index ?? text.length);
    const spec = LINE_SPEC.exec(after);
    if (!spec) return [];
    return [{ path: f[0].replace(/^\.\//, ''), lines: claimLines(spec[1] ?? ''), rest: after.slice(spec[0].length) }];
  });
}

function samePath(file: string, path: string): boolean {
  return file === path || file.endsWith(`/${path}`);
}

/**
 * The claim that covers this mutant: it names the mutant's file (the whole path, or its tail)
 * and one of its lines. When the claim names a mutator, it must be this mutant's: naming
 * another mutant's mutator on the same spot (`others`) means the claim is about that one.
 */
export function claimFor(m: Mutant, claims: readonly Equivalent[], others: readonly Mutant[] = []): Equivalent | undefined {
  const rivals = new Set(others.filter((o) => o.id !== m.id && o.file === m.file && o.mutator !== m.mutator).map((o) => o.mutator));
  const spans = (lines: Set<number>): boolean => {
    for (let n = m.line; n <= (m.endLine ?? m.line); n++) if (lines.has(n)) return true;
    return false;
  };
  return claims.find((c) =>
    claimSpots(c.mutant).some((s) => {
      if (!samePath(m.file, s.path) || !spans(s.lines)) return false;
      if (s.rest.includes(m.mutator)) return true;
      return ![...rivals].some((r) => s.rest.includes(r));
    }),
  );
}

export interface ChallengeResult {
  /** Claims the round started with. */
  claims: number;
  /** Surviving mutants a claim covered. */
  covered: string[];
  /** Covered mutants a new test now catches: the claim was wrong. */
  refuted: string[];
  /** Covered mutants still missed after the round. */
  upheld: string[];
  /** Covered mutants the round couldn't judge (an error, a flip on rerun, or not made). */
  unjudged?: string[];
  /** How the second agent ended, when known: its exit code, whether it timed out, and how many claims of its own it made. */
  challenger?: { exit?: number; timedOut?: boolean; claims: number };
}

/** Scores a challenge round: which claimed mutants the new tests catch. */
export function judge(claims: readonly Equivalent[], before: readonly MutationRun[], after: readonly MutationRun[]): ChallengeResult {
  const now = new Map(after.flatMap((r) => r.mutants).map((m) => [m.id, m]));
  const all = before.flatMap((r) => r.mutants);
  const covered = all.filter((m) => isMissed(m) && claimFor(m, claims, all) !== undefined);
  const afterOf = (m: Mutant): Mutant | undefined => now.get(m.id);
  const ids = (ms: Mutant[]): string[] => ms.map((m) => m.id).sort();
  return {
    claims: claims.length,
    covered: ids(covered),
    refuted: ids(covered.filter((m) => { const a = afterOf(m); return a !== undefined && isCaught(a); })),
    upheld: ids(covered.filter((m) => { const a = afterOf(m); return a !== undefined && isMissed(a); })),
    unjudged: ids(covered.filter((m) => { const a = afterOf(m); return a === undefined || (!isCaught(a) && !isMissed(a)); })),
  };
}

/** Is there anything to challenge: claims, and mutants still missed. */
export function worthChallenging(claims: readonly Equivalent[], runs: readonly MutationRun[]): boolean {
  return claims.length > 0 && runs.some((r) => r.mutants.some(isMissed));
}
