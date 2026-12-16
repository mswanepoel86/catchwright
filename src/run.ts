// The whole loop: prepare, let the agent write, verify; optionally a second
// round aimed at whatever still survives.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runAgent, type AgentSpec } from './agents.js';
import { tailLines } from './exec.js';
import { diffText, snapshot } from './git.js';
import { briefFor, nothingToDo, prepare, type Plan, type Settings } from './plan.js';
import { toMarkdown, type Report } from './report.js';
import { lost, newlyCaught } from './score.js';
import { verify, type Verdict } from './verify.js';

export interface RunSettings extends Settings {
  agent: AgentSpec;
  rounds: number;
  prune: boolean;
}

export function writeReport(outDir: string, report: Report): string {
  const md = toMarkdown(report);
  writeFileSync(join(outDir, 'report.md'), md);
  writeFileSync(join(outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  return md;
}

/** The plan for the next round: today's result is the new baseline, and the kept tests now count as existing. */
async function nextRound(s: RunSettings, plan: Plan, v: Verdict): Promise<Plan> {
  const langs = plan.langs.map((l) => ({ ...l, before: v.langs.find((r) => r.lang === l.lang)?.after ?? l.before }));
  const diff = await diffText(plan.root, plan.base, plan.head, langs.flatMap((l) => l.changed.map(([f]) => f)));
  writeFileSync(plan.promptPath, briefFor({ ...s, root: plan.root }, langs, diff, plan.notesPath));
  return { ...plan, langs, snapshot: [...(await snapshot(plan.root))] };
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

export async function run(s: RunSettings): Promise<{ report: Report; markdown: string }> {
  const first = await prepare(s);
  let plan = first;
  const verdicts: Verdict[] = [];
  let agentMs = 0;
  let exit = 0;
  for (let round = 1; round <= s.rounds; round++) {
    const missed = plan.langs.reduce((n, l) => n + l.before.mutants.filter((m) => m.status === 'survived' || m.status === 'no_coverage').length, 0);
    if (missed === 0) {
      const why = round === 1 ? nothingToDo(plan) : undefined;
      if (why) s.log(`no agent needed: ${why}`);
      break;
    }
    s.log(`round ${round}: ${s.agent.kind} is writing tests for ${missed} surviving mutant(s)`);
    const r = await runAgent(s.agent, { root: plan.root, promptPath: plan.promptPath, dir: s.outDir });
    agentMs += r.ms;
    exit = r.code;
    if (r.code !== 0 || r.timedOut) s.log(`the agent ${r.timedOut ? 'timed out' : `exited with ${r.code}`}; checking whatever it wrote:\n${tailLines(r, 10)}`);
    const v = await verify(plan, { outDir: s.outDir, prune: s.prune, log: s.log, ...(s.adapters ? { adapters: s.adapters } : {}) });
    verdicts.push(v);
    if (v.kept.length === 0 || round === s.rounds) break;
    plan = await nextRound(s, plan, v);
  }
  const verdict = verdicts.length > 0 ? combine(first, verdicts) : await verify(first, { outDir: s.outDir, prune: false, log: s.log, ...(s.adapters ? { adapters: s.adapters } : {}) });
  const report: Report = {
    plan: { base: first.base, ...(first.head ? { head: first.head } : {}), sha: first.sha, runs: first.runs, skipped: first.skipped },
    verdict,
    ...(verdicts.length > 0 ? { agent: { kind: s.agent.kind, ms: agentMs, exit } } : {}),
    rounds: Math.max(verdicts.length, 1),
  };
  return { report, markdown: writeReport(s.outDir, report) };
}
