// A second opinion on "this can't be caught". When the agent says a surviving
// mutant changes no behaviour, that is a claim, not a fact. A challenge round
// hands each claim to a fresh agent whose job is to prove it wrong; the
// mutation tool then says which claims were wrong.
import { basename } from 'node:path';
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

/** The claim that covers this mutant: it names the mutant's file and one of its lines. */
export function claimFor(m: Mutant, claims: readonly Equivalent[]): Equivalent | undefined {
  const file = basename(m.file);
  return claims.find((c) => {
    const text = c.mutant;
    if (!text.includes(file)) return false;
    const lines = claimLines(text.slice(text.indexOf(file) + file.length));
    for (let n = m.line; n <= (m.endLine ?? m.line); n++) if (lines.has(n)) return true;
    return false;
  });
}

export interface ChallengeResult {
  /** Claims the round started with. */
  claims: number;
  /** Surviving mutants a claim covered. */
  covered: string[];
  /** Covered mutants a new test now catches: the claim was wrong. */
  refuted: string[];
  /** Covered mutants still missed: two agents now say they can't be caught. */
  upheld: string[];
}

/** Scores a challenge round: which claimed mutants the new tests catch. */
export function judge(claims: readonly Equivalent[], before: readonly MutationRun[], after: readonly MutationRun[]): ChallengeResult {
  const now = new Map(after.flatMap((r) => r.mutants).map((m) => [m.id, m]));
  const covered = before.flatMap((r) => r.mutants).filter((m) => isMissed(m) && claimFor(m, claims) !== undefined);
  const refuted = covered.filter((m) => {
    const a = now.get(m.id);
    return a !== undefined && isCaught(a);
  });
  const ids = (ms: Mutant[]): string[] => ms.map((m) => m.id).sort();
  return {
    claims: claims.length,
    covered: ids(covered),
    refuted: ids(refuted),
    upheld: ids(covered.filter((m) => !refuted.includes(m))),
  };
}

/** Is there anything to challenge: claims, and mutants still missed. */
export function worthChallenging(claims: readonly Equivalent[], runs: readonly MutationRun[]): boolean {
  return claims.length > 0 && runs.some((r) => r.mutants.some(isMissed));
}
