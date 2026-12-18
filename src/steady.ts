// Steadier scores. A flaky test or a slow machine can flip a mutant's result from
// one run to the next, so the results that decide what new tests are credited with
// are run again, and any that change are marked unsteady and left out of the score.
import { isCaught, isMissed, lost, newlyCaught } from './score.js';
import type { Mutant, MutationRun } from './types.js';
import { UNDO_MUTATOR, undoId, type Hunk } from './undo.js';

/** Extra runs for the results that decide the outcome, unless the config says otherwise. */
export const RECHECKS = 1;

type Side = 'caught' | 'missed' | 'none';

function side(m: Mutant | undefined): Side {
  if (!m) return 'none';
  return isCaught(m) ? 'caught' : isMissed(m) ? 'missed' : 'none';
}

/**
 * The mutants worth a second run: against a baseline, every mutant newly caught, since
 * those decide what the new tests are credited with. Timeouts elsewhere are not rerun:
 * most are real hangs, and a rerun of a hang costs its whole time limit again. A mutant
 * the old tests caught and now miss needs no rerun either: the same old tests already
 * disagree with themselves, so `settle` drops it.
 */
export function unsure(before?: MutationRun, run?: MutationRun): Set<string> {
  return new Set(before && run ? newlyCaught(before, run) : []);
}

/** The changed lines and undone regions that hold the given mutants, so a rerun redoes just them. */
export function scope(mutants: Mutant[], ids: Set<string>, hunks: Hunk[]): { changed: Array<[string, number[]]>; hunks: Hunk[] } {
  const lines = new Map<string, Set<number>>();
  const regions = new Set<Hunk>();
  for (const m of mutants.filter((x) => ids.has(x.id))) {
    if (m.mutator === UNDO_MUTATOR) {
      const own = hunks.filter((h) => undoId(h) === m.id);
      // A whole-file or whole-change undo has its own id; redo every region it stood for.
      const group = m.id === 'undo:*' ? hunks : hunks.filter((h) => `undo:${h.file}` === m.id);
      for (const h of own.length > 0 ? own : group) regions.add(h);
      continue;
    }
    const set = lines.get(m.file) ?? new Set<number>();
    for (let n = m.line; n <= (m.endLine ?? m.line); n++) set.add(n);
    lines.set(m.file, set);
  }
  return { changed: [...lines].map(([f, s]) => [f, [...s].sort((a, b) => a - b)]), hunks: hunks.filter((h) => regions.has(h)) };
}

/**
 * The first run with every rechecked mutant whose side changed on a rerun marked unsteady,
 * and, against a baseline, every mutant the old tests caught then and miss now. A credit
 * needs a rerun that confirms it: a rechecked mutant that no rerun could judge (not made,
 * didn't build) is unsteady too.
 */
export function settle(run: MutationRun, reruns: MutationRun[], ids: Set<string>, before?: MutationRun): MutationRun {
  const again = reruns.map((r) => new Map(r.mutants.map((m) => [m.id, m])));
  const gone = new Set(before ? lost(before, run) : []);
  const mutants = run.mutants.map((m) => {
    if (gone.has(m.id)) return { ...m, status: 'unsteady' as const, was: m.status };
    if (!ids.has(m.id)) return m;
    const first = side(m);
    const sides = again.map((r) => side(r.get(m.id)));
    const flipped = sides.some((s) => s !== 'none' && first !== 'none' && s !== first);
    const unconfirmed = first !== 'none' && sides.length > 0 && sides.every((s) => s === 'none');
    return flipped || unconfirmed ? { ...m, status: 'unsteady' as const, was: m.status } : m;
  });
  return { ...run, ms: run.ms + reruns.reduce((n, r) => n + r.ms, 0), mutants };
}
