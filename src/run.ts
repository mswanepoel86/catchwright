// The whole loop: prepare, let the agent write, verify; optionally more rounds
// aimed at whatever still survives, then a challenge round on the agent's
// claims that what survives can't be caught.
import { existsSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { addUsage, agentError, agentUsage, runAgent, type AgentSpec, type Usage } from './agents.js';
import { claimFor, judge, worthChallenging, type ChallengeResult } from './challenge.js';
import { tailLines } from './exec.js';
import { diffText, snapshot } from './git.js';
import { briefFor, nothingToDo, prepare, type Plan, type Settings } from './plan.js';
import { toMarkdown, type Report } from './report.js';
import { checkStandards, factsFor, readStandards, type SeikikaConfig } from './seikika.js';
import { lost, newlyCaught } from './score.js';
import type { Equivalent } from './types.js';
import { verify, type Verdict } from './verify.js';

export interface RunSettings extends Settings {
  agent: AgentSpec;
  rounds: number;
  prune: boolean;
  /** After the rounds, hand the agent's "can't be caught" claims to a fresh agent to disprove. */
  challenge: boolean;
}

/** The version of report.json's format; see docs/public/report.schema.json. */
export const REPORT_VERSION = 1;

/** Decides the project's seikika clauses on this verdict's facts, and adds the result to the report. */
export function withStandards(report: Report, root: string, cfg: SeikikaConfig = {}): Report {
  const v = report.verdict;
  const facts = factsFor(v.langs.map((l) => l.after), v);
  return { ...report, standards: checkStandards(readStandards(root, cfg), facts, v.langs.length > 0) };
}

/** True when the agent failed and left no test file to check: the run then says nothing about the change. */
export function agentFailed(r: Report): boolean {
  return r.agent !== undefined && r.agent.exit !== 0 && r.verdict.kept.length === 0 && r.verdict.dropped.length === 0;
}

export function writeReport(outDir: string, report: Report): string {
  const md = toMarkdown(report);
  // Catchwright's facts as an OpenClauseSpec observation, for seikika or any other reader.
  if (report.standards && report.verdict.langs.length > 0) {
    writeFileSync(join(outDir, 'facts.json'), `${JSON.stringify({ evidence: report.standards.evidence, subject: report.plan.sha, facts: report.standards.facts }, null, 2)}\n`);
  }
  writeFileSync(join(outDir, 'report.md'), md);
  writeFileSync(join(outDir, 'report.json'), `${JSON.stringify({ version: REPORT_VERSION, ...report }, null, 2)}\n`);
  return md;
}

/** The plan for the next round: today's result is the new baseline, and the kept tests now count as existing. */
export async function nextRound(s: Settings, plan: Plan, v: Verdict, claims?: Equivalent[]): Promise<Plan> {
  const langs = plan.langs.map((l) => ({ ...l, before: v.langs.find((r) => r.lang === l.lang)?.after ?? l.before }));
  const diff = await diffText(plan.root, plan.base, plan.head, langs.flatMap((l) => l.changed.map(([f]) => f)));
  // A later round never hunts: the hunt is for a change the old tests fully covered from the start.
  writeFileSync(plan.promptPath, briefFor({ ...s, root: plan.root, hunt: false }, langs, diff, plan.notesPath, claims));
  const { claims: _old, hunt: _hunt, ...rest } = plan;
  return { ...rest, langs, snapshot: [...(await snapshot(plan.root))], ...(claims && claims.length > 0 ? { claims } : {}) };
}

/** Moves a round's files aside (plan-1.json, notes-1.json, ...) so the next round starts clean and the record stays. */
export function archiveRound(outDir: string, round: number): void {
  for (const name of ['plan.json', 'prompt.md', 'notes.json', 'report.md', 'report.json', 'facts.json']) {
    const from = join(outDir, name);
    if (existsSync(from)) renameSync(from, join(outDir, name.replace('.', `-${round}.`)));
  }
}

/** A challenge round: a fresh agent tries to catch what the last round said can't be caught. */
async function challengeRound(s: RunSettings, plan: Plan, last: Verdict): Promise<{ verdict: Verdict; result: ChallengeResult; standing: Equivalent[]; ms: number; usage?: Usage } | undefined> {
  const claims = last.notes.equivalent;
  if (!worthChallenging(claims, last.langs.map((l) => l.after))) return undefined;
  const next = await nextRound(s, plan, last, claims);
  rmSync(next.notesPath, { force: true });
  s.log(`challenge: a fresh ${s.agent.kind} agent is trying to catch what the last one said can't be caught (${claims.length} claim(s))`);
  const r = await runAgent(s.agent, { root: next.root, promptPath: next.promptPath, dir: s.outDir });
  if (r.code !== 0 || r.timedOut) s.log(`the challenge agent ${r.timedOut ? 'timed out' : `exited with ${r.code}`}; checking whatever it wrote:\n${tailLines(r, 10)}`);
  const verdict = await verify(next, { outDir: s.outDir, prune: s.prune, log: s.log, ...(s.adapters ? { adapters: s.adapters } : {}) });
  const again = verdict.notes.equivalent;
  const result = { ...judge(claims, next.langs.map((l) => l.before), verdict.langs.map((l) => l.after)), challenger: { exit: r.code, timedOut: r.timedOut, claims: again.length } };
  // What the challenger still claims; if it said nothing, the first claims minus those proved wrong.
  const before = next.langs.flatMap((l) => l.before.mutants);
  // Claims the round couldn't judge stand too: nothing showed them wrong.
  const upheld = before.filter((m) => result.upheld.includes(m.id) || (result.unjudged ?? []).includes(m.id));
  const standing = again.length > 0 ? again : claims.filter((c) => upheld.some((m) => claimFor(m, [c], before) !== undefined));
  const usage = agentUsage(s.agent.kind, r.stdout);
  return { verdict, result, standing, ms: r.ms, ...(usage ? { usage } : {}) };
}

/** Folds the rounds into one verdict measured from the first baseline. */
export function combine(first: Plan, verdicts: Verdict[]): Verdict {
  const last = verdicts[verdicts.length - 1];
  if (!last) throw new Error('no rounds ran');
  const langs = first.langs.map((l) => {
    const after = last.langs.find((r) => r.lang === l.lang)?.after ?? l.before;
    return { lang: l.lang, before: l.before, after, newlyCaught: newlyCaught(l.before, after), lost: lost(l.before, after) };
  });
  return {
    kept: verdicts.flatMap((v) => v.kept),
    dropped: verdicts.flatMap((v) => v.dropped),
    reverted: [...new Set(verdicts.flatMap((v) => v.reverted))],
    langs,
    notes: {
      criteria: verdicts.flatMap((v) => v.notes.criteria),
      suspectedBugs: verdicts.flatMap((v) => v.notes.suspectedBugs),
      equivalent: verdicts.flatMap((v) => v.notes.equivalent),
    },
    ms: verdicts.reduce((n, v) => n + v.ms, 0),
  };
}

/** The agent's rounds: each aims at what still survives; a bug hunt when nothing survives from the start. */
async function rounds(s: RunSettings, first: Plan): Promise<{ plan: Plan; verdicts: Verdict[]; agentMs: number; exit: number; usage?: Usage; error?: string }> {
  let plan = first;
  const verdicts: Verdict[] = [];
  let agentMs = 0;
  let exit = 0;
  let usage: Usage | undefined;
  let error: string | undefined;
  for (let round = 1; round <= s.rounds; round++) {
    const missed = plan.langs.reduce((n, l) => n + l.before.mutants.filter((m) => m.status === 'survived' || m.status === 'no_coverage').length, 0);
    const hunt = round === 1 && missed === 0 && plan.hunt === true;
    if (missed === 0 && !hunt) {
      const why = round === 1 ? nothingToDo(plan) : undefined;
      if (why) s.log(`no agent needed: ${why}`);
      break;
    }
    s.log(hunt ? `${nothingToDo(plan) ?? 'nothing survives'}; ${s.agent.kind} is looking for real bugs in the change` : `round ${round}: ${s.agent.kind} is writing tests for ${missed} surviving mutant(s)`);
    const r = await runAgent(s.agent, { root: plan.root, promptPath: plan.promptPath, dir: s.outDir });
    agentMs += r.ms;
    exit = r.code;
    usage = addUsage(usage, agentUsage(s.agent.kind, r.stdout));
    error = agentError(r);
    if (r.code !== 0 || r.timedOut) s.log(`the agent ${r.timedOut ? 'timed out' : `exited with ${r.code}`}; checking whatever it wrote:\n${tailLines(r, 10)}`);
    const v = await verify(plan, { outDir: s.outDir, prune: s.prune, log: s.log, ...(s.adapters ? { adapters: s.adapters } : {}) });
    verdicts.push(v);
    if (hunt || v.kept.length === 0 || round === s.rounds) break;
    plan = await nextRound(s, plan, v);
  }
  return { plan, verdicts, agentMs, exit, ...(usage ? { usage } : {}), ...(error ? { error } : {}) };
}

export async function run(s: RunSettings): Promise<{ report: Report; markdown: string }> {
  const first = await prepare(s);
  const { plan, verdicts, agentMs: roundsMs, exit, usage: roundsUsage, error } = await rounds(s, first);
  let agentMs = roundsMs;
  let usage = roundsUsage;
  const last = verdicts[verdicts.length - 1];
  const challenge = s.challenge && last ? await challengeRound(s, plan, last) : undefined;
  if (challenge) {
    agentMs += challenge.ms;
    usage = addUsage(usage, challenge.usage);
    verdicts.push(challenge.verdict);
  }
  const verdict = verdicts.length > 0 ? combine(first, verdicts) : await verify(first, { outDir: s.outDir, prune: false, log: s.log, ...(s.adapters ? { adapters: s.adapters } : {}) });
  if (challenge) verdict.notes.equivalent = challenge.standing;
  const report: Report = {
    plan: { base: first.base, ...(first.head ? { head: first.head } : {}), sha: first.sha, runs: first.runs, skipped: first.skipped },
    verdict,
    ...(verdicts.length > 0 ? { agent: { kind: s.agent.kind, ms: agentMs, exit, ...(usage ? { usage } : {}), ...(error ? { error } : {}) } } : {}),
    rounds: Math.max(verdicts.length, 1),
    ...(first.hunt && verdicts.length > 0 ? { hunt: true } : {}),
    ...(challenge ? { challenge: challenge.result } : {}),
  };
  const judged = withStandards(report, s.root, s.seikika);
  return { report: judged, markdown: writeReport(s.outDir, judged) };
}
