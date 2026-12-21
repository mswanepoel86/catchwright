// The report a reviewer reads: what the existing tests missed, what the new
// tests catch, which files were kept, and why the rest were dropped.
import type { Usage } from './agents.js';
import type { ChallengeResult } from './challenge.js';
import type { Plan } from './plan.js';
import { isCaught, isMissed, percent, score } from './score.js';
import type { Dropped, SuspectedBug, Verdict } from './verify.js';
import type { Mutant } from './types.js';
import { isBoundary } from './boundary.js';
import { standardsLines, type StandardsResult } from './seikika.js';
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
  agent?: { kind: string; ms: number; exit: number; usage?: Usage; error?: string };
  rounds: number;
  /** The challenge round's result, when one ran. */
  challenge?: ChallengeResult;
  /** The agent ran a bug hunt: nothing survived, so it only looked for real bugs. */
  hunt?: boolean;
  /** The project's seikika clauses on Catchwright's facts, decided, and the facts themselves. */
  standards?: StandardsResult;
}

/** What the challenge round did to the claims that mutants can't be caught. */
export function challengeLines(c: ChallengeResult): string[] {
  if (c.covered.length === 0) return ['', '### Challenge', '', `The agent made ${c.claims} claim(s) that a mutant can't be caught, but none named a mutant that was still missed, so nothing was tested.`];
  const wrong = c.refuted.length;
  const said = `The agent said ${c.covered.length} surviving mutant(s) can't be caught. A second agent tried to catch them:`;
  const ch = c.challenger;
  const quiet = ch && (ch.timedOut ? 'timed out' : ch.exit !== undefined && ch.exit !== 0 ? `exited with ${ch.exit}` : ch.claims === 0 ? 'made no claim of its own' : undefined);
  const still = quiet
    ? `- ${c.upheld.length} are still missed. The second agent ${quiet}, so only the first agent says they can't be caught. Still unchecked: read the reasons below.`
    : `- ${c.upheld.length} are still missed; both agents now say they can't be caught. Still unchecked: read the reasons below.`;
  const unjudged = (c.unjudged ?? []).length;
  return [
    '',
    '### Challenge',
    '',
    said,
    '',
    `- ${wrong} were caught after all, so those claims were wrong.`,
    still,
    ...(unjudged > 0 ? [`- ${unjudged} couldn't be judged this time (an error, or a different result on a rerun).`] : []),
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
export function headline(v: Verdict, hunt = false): string {
  const extra = v.langs.reduce((n, l) => n + l.newlyCaught.length, 0);
  const missedBefore = v.langs.reduce((n, l) => n + score(l.before.mutants).missed, 0);
  const total = v.langs.reduce((n, l) => n + score(l.before.mutants).caught + score(l.before.mutants).missed, 0);
  if (total === 0) {
    const broken = v.langs.reduce((n, l) => n + l.before.mutants.filter((m) => m.status === 'error').length, 0);
    const what = broken > 0 ? `made ${broken} mutant(s) on the changed lines, but none could be built or run` : 'made no mutants on the changed lines';
    return `The mutation tool ${what}, so Catchwright can't measure this change. Its tests need a review by hand.`;
  }
  if (missedBefore === 0) {
    if (!hunt) return 'The existing tests already catch every mutant on the changed lines. Nothing to add.';
    return backed(v).length > 0
      ? 'The existing tests already catch every mutant on the changed lines, so the agent looked for real bugs instead.'
      : 'The existing tests already catch every mutant on the changed lines. The agent looked for real bugs as well and found none it could show with a failing test.';
  }
  if (v.kept.length === 0) return `The existing tests miss ${missedBefore} mutant(s) on the changed lines, and no new test earned its place.`;
  return `${v.kept.length} new test file(s) catch ${extra} of the ${missedBefore} mutant(s) the existing tests missed.`;
}

/** How many undone changes the tests notice, before and after; nothing when none were undone. */
export function undoLines(v: Verdict): string[] {
  const of = (ms: Mutant[]): Mutant[] => ms.filter((m) => m.mutator === UNDO_MUTATOR && m.status !== 'error' && m.status !== 'unsteady');
  const before = v.langs.flatMap((l) => of(l.before.mutants));
  if (before.length === 0) return [];
  const after = v.langs.flatMap((l) => of(l.after.mutants));
  const n = (ms: Mutant[]): number => ms.filter(isCaught).length;
  return ['', `Each changed region was also undone, back to its old code, as one more planted bug. The tests noticed ${n(before)} of ${before.length} before and ${n(after)} of ${after.length} after.`];
}

/** How many broken calls into other code the tests notice, before and after; nothing when none were planted. */
export function callLines(v: Verdict): string[] {
  const of = (ms: Mutant[]): Mutant[] => ms.filter((m) => isBoundary(m) && m.status !== 'error' && m.status !== 'unsteady');
  const before = v.langs.flatMap((l) => of(l.before.mutants));
  if (before.length === 0) return [];
  const after = v.langs.flatMap((l) => of(l.after.mutants));
  const n = (ms: Mutant[]): number => ms.filter(isCaught).length;
  return ['', `Calls into other code on the changed lines were also broken (left out, arguments swapped, not awaited). The tests noticed ${n(before)} of ${before.length} before and ${n(after)} of ${after.length} after.`];
}

/** What the run of a suspected bug's own test showed, in a sentence. */
export function suspectText(b: SuspectedBug, runs: number): string {
  const c = b.check;
  if (!b.test) return '';
  if (!c) return `Its test \`${b.test}\` wasn't run.`;
  const saved = c.saved ? ` Saved as \`${c.saved}\`${c.saved.endsWith('.txt') ? ' (take off the .txt to run it)' : ''}.` : '';
  switch (c.status) {
    case 'fails':
      return `Its test \`${b.test}\` fails on the current code in ${c.runs} of ${runs} runs, so the code does behave as described.${saved}`;
    case 'passes':
      return `Its test \`${b.test}\` passes on the current code, so the suspicion isn't backed.`;
    case 'flaky':
      return `Its test \`${b.test}\` failed on some runs only, so it shows nothing for sure.${saved}`;
    case 'no-build':
      return `Its test \`${b.test}\` doesn't build, so it shows nothing.${saved}`;
    case 'not-run':
      return `Its test \`${b.test}\` couldn't be run: ${c.detail ?? 'the command was refused'}.${saved}`;
    case 'missing':
      return `The test it names, \`${b.test}\`, isn't one of the new test files.`;
  }
}

function backed(v: Verdict): SuspectedBug[] {
  return v.notes.suspectedBugs.filter((b) => b.check?.status === 'fails');
}

/** The agent's suspicions, each with what its own test showed; a failing test's output under it. */
export function suspectedLines(v: Verdict, runs: number): string[] {
  const bugs = v.notes.suspectedBugs;
  if (bugs.length === 0) return [];
  const n = backed(v).length;
  const lead =
    n > 0
      ? `The agent thinks the code may be wrong here. ${bugs.length === 1 ? 'It comes' : n === 1 ? 'One of these comes' : `${n} of these come`} with a test that fails on the current code: read the test and decide whether its expectation or the code is right.`
      : 'The agent thinks the code may be wrong here, in or near the change. Unconfirmed: read before acting.';
  const out = ['', '### Suspected bugs', '', lead, ''];
  for (const b of bugs) {
    const said = suspectText(b, runs);
    out.push(`- \`${b.file}${b.line ? `:${b.line}` : ''}\`: ${b.why}${said ? ` ${said}` : ''}`);
    if (b.check?.status === 'fails' && b.check.detail) {
      const text = b.check.detail.replaceAll('```', "'''").split('\n').slice(-25);
      out.push('', '  <details><summary>test output</summary>', '', '  ```', ...text.map((l) => `  ${l}`), '  ```', '', '  </details>');
    }
  }
  return out;
}

/**
 * How the newly caught were caught, when not all by a failing test: a time limit (the tests
 * hung on the mutant), or the new tests needing the change just to build.
 */
export function howCaughtLines(v: Verdict): string[] {
  let hung = 0;
  let build = 0;
  for (const l of v.langs) {
    const fresh = new Set(l.newlyCaught);
    for (const m of l.after.mutants) {
      if (!fresh.has(m.id)) continue;
      if (m.status === 'timeout') hung++;
      else if (m.neededToBuild) build++;
    }
  }
  const parts = [...(hung > 0 ? [`${hung} by a time limit (the tests hung on the mutant)`] : []), ...(build > 0 ? [`${build} because the new tests need the change to build`] : [])];
  return parts.length === 0 ? [] : ['', `Of the newly caught, ${parts.join(' and ')}.`];
}

/** Mutants left out of the score because their result changed when run again. */
export function unsteadyLines(v: Verdict): string[] {
  const ids = new Set<string>();
  for (const l of v.langs) for (const m of [...l.before.mutants, ...l.after.mutants]) if (m.status === 'unsteady') ids.add(`${l.lang}:${m.id}`);
  if (ids.size === 0) return [];
  const one = ids.size === 1;
  return ['', `${one ? 'One mutant' : `${ids.size} mutants`} gave a different result when run again, which points at a flaky test or a slow run. ${one ? 'It is' : 'They are'} left out of the score.`];
}

/** The agent's cost and tokens for the footer, when its output gave them. */
export function usageText(u: Usage | undefined): string {
  if (!u) return '';
  const parts = [
    ...(u.costUsd !== undefined ? [`$${u.costUsd.toFixed(2)}`] : []),
    ...(u.inputTokens !== undefined || u.cacheTokens !== undefined ? [`${Math.round(((u.inputTokens ?? 0) + (u.cacheTokens ?? 0)) / 1000)}k tokens in`] : []),
    ...(u.outputTokens !== undefined ? [`${Math.round(u.outputTokens / 1000)}k out`] : []),
  ];
  return parts.length > 0 ? ` (${parts.join(', ')})` : '';
}

/** A warning when the agent failed: before the headline when it wrote nothing, since nothing else in the report then means anything. */
export function agentFailedLines(r: Report): string[] {
  const a = r.agent;
  if (!a || a.exit === 0) return [];
  const why = a.error ? ` (${a.error})` : '';
  const none = r.verdict.kept.length === 0 && r.verdict.dropped.length === 0;
  return none
    ? [`**The agent failed before it wrote any test.** ${a.kind} exited with ${a.exit}${why}. Check its key, sign-in and settings. This run measured only the existing tests.`, '']
    : [`The agent exited with ${a.exit}${why}. What it wrote was still checked.`, ''];
}

export function toMarkdown(r: Report): string {
  const v = r.verdict;
  const out = [
    '## Catchwright',
    '',
    ...agentFailedLines(r),
    headline(v, r.hunt === true),
    ...(backed(v).length > 0 ? ['', backed(v).length === 1 ? 'The agent also wrote a test that fails on the current code because of a suspected bug. It is kept out of the suite; see Suspected bugs below.' : `The agent also wrote ${backed(v).length} tests that fail on the current code because of suspected bugs. They are kept out of the suite; see Suspected bugs below.`] : []),
    '',
    '| Language | Caught before | Caught after | Newly caught |',
    '|---|---|---|---|',
    ...v.langs.map(row),
    ...howCaughtLines(v),
    ...undoLines(v),
    ...callLines(v),
  ];
  if (v.kept.length > 0) out.push('', '### Kept', '', ...v.kept.map((f) => `- \`${f}\` (passed ${r.plan.runs} of ${r.plan.runs} runs)`));
  if (v.dropped.length > 0) out.push('', '### Dropped', '', ...v.dropped.flatMap(droppedLines));
  if (v.reverted.length > 0) out.push('', `The agent changed ${v.reverted.length} existing file(s); they were put back: ${v.reverted.map((f) => `\`${f}\``).join(', ')}.`);
  out.push(...suspectedLines(v, r.plan.runs));
  if (r.challenge) out.push(...challengeLines(r.challenge));
  if (v.notes.equivalent.length > 0) {
    out.push('', '### Mutants the agent judged equivalent', '', 'These change no behaviour, so no test can catch them. The agent\'s reasons, unchecked:', '');
    for (const e of v.notes.equivalent) out.push(`- ${e.mutant}: ${e.why}`);
  }
  out.push(...unsteadyLines(v));
  const lostAny = v.langs.flatMap((l) => l.lost);
  if (lostAny.length > 0) out.push('', `Warning: ${lostAny.length} mutant(s) caught before are no longer caught. That points at a flaky existing test.`);
  out.push(...survivors(v));
  out.push(...standardsLines(r.standards));
  if (r.plan.skipped.length > 0) out.push('', `Not checked (no supported build at the repo root): ${r.plan.skipped.map((f) => `\`${f}\``).join(', ')}.`);
  const agent = r.agent ? `, agent ${r.agent.kind} ${Math.round(r.agent.ms / 1000)} s${usageText(r.agent.usage)}` : '';
  out.push('', `<sub>Base ${r.plan.base}, head ${r.plan.sha.slice(0, 12)}, ${r.rounds} round(s)${agent}, checks ${Math.round(v.ms / 1000)} s.</sub>`, '');
  return out.join('\n');
}
