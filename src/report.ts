// The report a reviewer reads: what the existing tests missed, what the new
// tests catch, which files were kept, and why the rest were dropped.
import type { ChallengeResult } from './challenge.js';
import type { Plan } from './plan.js';
import { isCaught, isMissed, percent, score } from './score.js';
import type { Dropped, Verdict } from './verify.js';
import type { Mutant } from './types.js';
import { UNDO_MUTATOR } from './undo.js';

const REASONS: Record<string, string> = {
  'not-a-test': 'not a test file, removed',
  fails: 'fails on the current code',
  flaky: 'flaky',
  'breaks-suite': 'breaks the full suite',
  'catches-nothing': 'catches no mutant the existing tests missed',
  redundant: 'the other kept files already catch what it catches',
};

/** Cuts long text with an ellipsis, so a cut is never mistaken for the whole. */
export function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

export interface Report {
  plan: Pick<Plan, 'base' | 'head' | 'sha' | 'runs' | 'skipped'>;
  verdict: Verdict;
  agent?: { kind: string; ms: number; exit: number };
  rounds: number;
  /** The challenge round's result, when one ran. */
  challenge?: ChallengeResult;
}

/** What the challenge round did to the claims that mutants can't be caught. */
export function challengeLines(c: ChallengeResult): string[] {
  if (c.covered.length === 0) return ['', '### Challenge', '', `The agent made ${c.claims} claim(s) that a mutant can't be caught, but none named a mutant that was still missed, so nothing was tested.`];
  const wrong = c.refuted.length;
  const said = `The agent said ${c.covered.length} surviving mutant(s) can't be caught. A second agent tried to catch them:`;
  return [
    '',
    '### Challenge',
    '',
    said,
    '',
    `- ${wrong} were caught after all, so those claims were wrong.`,
    `- ${c.upheld.length} are still missed; both agents now say they can't be caught. Still unchecked: read the reasons below.`,
  ];
}

function row(l: Verdict['langs'][number]): string {
  const b = score(l.before.mutants);
  const a = score(l.after.mutants);
  return `| ${l.lang} | ${b.caught} of ${b.caught + b.missed} (${percent(b.ratio)}) | ${a.caught} of ${a.caught + a.missed} (${percent(a.ratio)}) | ${l.newlyCaught.length} |`;
}

const LOAD_NOTE = " (runs while the module loads, where the mutation tool may miss a test that catches it)";

function survivors(v: Verdict): string[] {
  const left = v.langs.flatMap((l) => l.after.mutants.filter(isMissed));
  if (left.length === 0) return [];
  const lines = left.slice(0, 25).map((m) => `- \`${m.file}:${m.line}\` ${m.mutator}${m.replacement ? `: \`${clip(m.replacement.trim(), 160).replaceAll('`', "'")}\`` : ''}${m.atLoad ? LOAD_NOTE : ''}`);
  if (left.length > 25) lines.push(`- and ${left.length - 25} more`);
  return ['', '### Still not caught', '', 'Some may be equivalent mutants (no behaviour change); the rest are gaps worth a look.', '', ...lines];
}

/** A dropped file, with the output that explains it when it failed or broke the suite. */
function droppedLines(d: Dropped): string[] {
  const line = `- \`${d.file}\`: ${REASONS[d.reason] ?? d.reason}`;
  if (!d.detail || (d.reason !== 'fails' && d.reason !== 'breaks-suite')) return [line];
  const text = d.detail.replaceAll('```', "'''").split('\n').slice(-25);
  return [line, '', '  <details><summary>output</summary>', '', '  ```', ...text.map((l) => `  ${l}`), '  ```', '', '  </details>'];
}

/** The one-line answer at the top. */
export function headline(v: Verdict): string {
  const extra = v.langs.reduce((n, l) => n + l.newlyCaught.length, 0);
  const missedBefore = v.langs.reduce((n, l) => n + score(l.before.mutants).missed, 0);
  const total = v.langs.reduce((n, l) => n + score(l.before.mutants).caught + score(l.before.mutants).missed, 0);
  if (total === 0) {
    const broken = v.langs.reduce((n, l) => n + l.before.mutants.filter((m) => m.status === 'error').length, 0);
    const what = broken > 0 ? `made ${broken} mutant(s) on the changed lines, but none could be built or run` : 'made no mutants on the changed lines';
    return `The mutation tool ${what}, so Catchwright can't measure this change. Its tests need a review by hand.`;
  }
  if (missedBefore === 0) return 'The existing tests already catch every mutant on the changed lines. Nothing to add.';
  if (v.kept.length === 0) return `The existing tests miss ${missedBefore} mutant(s) on the changed lines, and no new test earned its place.`;
  return `${v.kept.length} new test file(s) catch ${extra} of the ${missedBefore} mutant(s) the existing tests missed.`;
}

/** How many undone changes the tests notice, before and after; nothing when none were undone. */
export function undoLines(v: Verdict): string[] {
  const of = (ms: Mutant[]): Mutant[] => ms.filter((m) => m.mutator === UNDO_MUTATOR && m.status !== 'error');
  const before = v.langs.flatMap((l) => of(l.before.mutants));
  if (before.length === 0) return [];
  const after = v.langs.flatMap((l) => of(l.after.mutants));
  const n = (ms: Mutant[]): number => ms.filter(isCaught).length;
  return ['', `Each changed region was also undone, back to its old code, as one more planted bug. The tests noticed ${n(before)} of ${before.length} before and ${n(after)} of ${after.length} after.`];
}

export function toMarkdown(r: Report): string {
  const v = r.verdict;
  const out = [
    '## Catchwright',
    '',
    headline(v),
    '',
    '| Language | Caught before | Caught after | Newly caught |',
    '|---|---|---|---|',
    ...v.langs.map(row),
    ...undoLines(v),
  ];
  if (v.kept.length > 0) out.push('', '### Kept', '', ...v.kept.map((f) => `- \`${f}\` (passed ${r.plan.runs} of ${r.plan.runs} runs)`));
  if (v.dropped.length > 0) out.push('', '### Dropped', '', ...v.dropped.flatMap(droppedLines));
  if (v.reverted.length > 0) out.push('', `The agent changed ${v.reverted.length} existing file(s); they were put back: ${v.reverted.map((f) => `\`${f}\``).join(', ')}.`);
  if (v.notes.suspectedBugs.length > 0) {
    out.push('', '### Suspected bugs', '', 'The agent thinks the code may be wrong here, in or near the change. Unconfirmed: read before acting.', '');
    for (const b of v.notes.suspectedBugs) out.push(`- \`${b.file}${b.line ? `:${b.line}` : ''}\`: ${b.why}`);
  }
  if (r.challenge) out.push(...challengeLines(r.challenge));
  if (v.notes.equivalent.length > 0) {
    out.push('', '### Mutants the agent judged equivalent', '', 'These change no behaviour, so no test can catch them. The agent\'s reasons, unchecked:', '');
    for (const e of v.notes.equivalent) out.push(`- ${e.mutant}: ${e.why}`);
  }
  const lostAny = v.langs.flatMap((l) => l.lost);
  if (lostAny.length > 0) out.push('', `Warning: ${lostAny.length} mutant(s) caught before are no longer caught. That points at a flaky existing test.`);
  out.push(...survivors(v));
  if (r.plan.skipped.length > 0) out.push('', `Not checked (no supported build at the repo root): ${r.plan.skipped.map((f) => `\`${f}\``).join(', ')}.`);
  const agent = r.agent ? `, agent ${r.agent.kind} ${Math.round(r.agent.ms / 1000)} s` : '';
  out.push('', `<sub>Base ${r.plan.base}, head ${r.plan.sha.slice(0, 12)}, ${r.rounds} round(s)${agent}, checks ${Math.round(v.ms / 1000)} s.</sub>`, '');
  return out.join('\n');
}
