// Mutation scores: what counts as caught, and what changed between two runs.
import type { Mutant, MutationRun } from './types.js';

export function isCaught(m: Mutant): boolean {
  return m.status === 'killed' || m.status === 'timeout';
}

export function isMissed(m: Mutant): boolean {
  return m.status === 'survived' || m.status === 'no_coverage';
}

export interface Score {
  caught: number;
  missed: number;
  /** Mutants the tool couldn't judge (didn't compile, crashed). Left out of the score. */
  errors: number;
  /** Mutants whose result changed when run again (a flaky test, a slow machine). Left out of the score. */
  unsteady: number;
  total: number;
  /** Caught over caught plus missed, 0 to 1; undefined when nothing could be judged. */
  ratio: number | undefined;
}

export function score(mutants: Mutant[]): Score {
  const caught = mutants.filter(isCaught).length;
  const missed = mutants.filter(isMissed).length;
  const judged = caught + missed;
  const unsteady = mutants.filter((m) => m.status === 'unsteady').length;
  return { caught, missed, errors: mutants.length - judged - unsteady, unsteady, total: mutants.length, ratio: judged === 0 ? undefined : caught / judged };
}

/** "3 of 5 mutants", with the ones that couldn't be judged named, so "0 of 0" never hides 51 unbuildable ones. */
export function scoreText(sc: Score): string {
  const base = `${sc.caught} of ${sc.caught + sc.missed} mutants`;
  const more = [
    ...(sc.errors > 0 ? [`${sc.errors} more couldn't be built or run`] : []),
    ...(sc.unsteady > 0 ? [`${sc.unsteady} gave a different result when run again`] : []),
  ];
  return more.length > 0 ? `${base}; ${more.join('; ')}` : base;
}

/** Ids missed in `before` and caught in `after`. */
export function newlyCaught(before: MutationRun, after: MutationRun): string[] {
  const missed = new Set(before.mutants.filter(isMissed).map((m) => m.id));
  return after.mutants.filter((m) => isCaught(m) && missed.has(m.id)).map((m) => m.id).sort();
}

/** Ids caught in `before` and no longer caught in `after`: should never happen, and is reported if it does. */
export function lost(before: MutationRun, after: MutationRun): string[] {
  const now = new Map(after.mutants.map((m) => [m.id, m]));
  return before.mutants
    .filter((m) => isCaught(m))
    .filter((m) => {
      const a = now.get(m.id);
      return a !== undefined && isMissed(a);
    })
    .map((m) => m.id)
    .sort();
}

export function percent(r: number | undefined): string {
  return r === undefined ? 'n/a' : `${Math.round(r * 100)}%`;
}
