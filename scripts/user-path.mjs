#!/usr/bin/env node
// The user-path test: Catchwright run the way the Run in CI guide tells a user to run it.
//
// For one benchmark case it builds a small repository that looks like a pull request in CI:
// the base branch holds the project as it was before the change, plus the user's own
// .catchwright.json and mutation tool; the pull request holds the change without the authors'
// tests; and the working tree is GitHub's merge of the two, with origin/main as the base.
// The agent is a command that copies in the tests Catchwright kept for that change before
// (bench/kept/<name>/), so the test needs no model key and gives the same answer every time.
//
//   node scripts/user-path.mjs make  --case go-chi --dir DIR   build the repository in DIR
//   node scripts/user-path.mjs check --case go-chi --dir DIR   check the run's report.json
//
// With --agent claude or --agent copilot, the repository is set up for that real agent instead
// (the agent-path workflow), and check asks only that the run finished and the agent worked;
// what a real agent keeps differs from run to run, so it is reported, not compared.
//
// Exit codes: 0 done, 1 the repository couldn't be built or the report is wrong, 2 bad usage.

import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BENCH = join(ROOT, 'bench');

function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'], ...opts });
  if (r.status !== 0) {
    throw new Error(`${cmd} ${args.join(' ')} failed (${r.status ?? r.signal}):\n${r.stdout ?? ''}${r.stderr ?? ''}`);
  }
  return r.stdout ?? '';
}

function git(dir, ...args) {
  return sh('git', args, { cwd: dir });
}

const IDENT = ['-c', 'user.name=Catchwright user-path', '-c', 'user.email=user-path@example.invalid'];

function make(c, dir, agent) {
  if (c.repo === 'self') throw new Error('the user-path test runs the upstream cases only');
  const env = { ...process.env, ...(c.env ?? {}) };
  mkdirSync(dir, { recursive: true });
  git(dir, 'init', '--quiet', '--initial-branch', 'main');
  git(dir, 'remote', 'add', 'upstream', c.repo);
  git(dir, 'fetch', '--quiet', '--depth', '2', 'upstream', c.commit);
  const parent = git(dir, 'rev-parse', `${c.commit}~1`).trim();

  // The base branch: the project before the change, set up as a user would have it.
  git(dir, 'checkout', '--quiet', '-B', 'main', parent);
  appendFileSync(join(dir, '.git', 'info', 'exclude'), '.venv/\nnode_modules/\ntarget/\n.catchwright/\n');
  for (const cmd of c.setup ?? []) {
    sh('bash', ['-c', cmd.replaceAll('{bench}', BENCH)], { cwd: dir, env, stdio: ['ignore', 'inherit', 'inherit'] });
  }
  // The user's own agent: a command that copies in the tests kept for this change before.
  const config = agent
    ? { ...(c.config ?? {}), agent }
    : { ...(c.config ?? {}), agent: 'command', command: ['cp', '-R', `${join(BENCH, 'kept', c.name)}/.`, '{root}'] };
  writeFileSync(join(dir, '.catchwright.json'), `${JSON.stringify(config, null, 2).replaceAll('{bench}', BENCH)}\n`);
  git(dir, 'add', '-A');
  git(dir, ...IDENT, 'commit', '--quiet', '-m', 'Set up Catchwright');

  // The pull request: the change, without the tests its authors wrote for it.
  git(dir, 'checkout', '--quiet', '-b', 'pr');
  const exclude = (c.withhold ?? []).map((f) => `:(exclude)${f}`);
  const diff = git(dir, 'diff', '--binary', parent, c.commit, '--', '.', ...exclude);
  sh('git', ['apply', '--index', '--3way'], { cwd: dir, input: diff, stdio: ['pipe', 'pipe', 'pipe'] });
  git(dir, ...IDENT, 'commit', '--quiet', '-m', c.change);

  // origin/main and origin/pr, as a pull_request checkout with fetch-depth 0 has them. The
  // upstream history is shallow, so the refs are set directly rather than pushed.
  git(dir, 'remote', 'add', 'origin', c.repo);
  git(dir, 'update-ref', 'refs/remotes/origin/main', 'main');
  git(dir, 'update-ref', 'refs/remotes/origin/pr', 'pr');

  // The working tree: GitHub's merge of the pull request into its base, checked out detached.
  git(dir, 'checkout', '--quiet', 'main');
  git(dir, ...IDENT, 'merge', '--quiet', '--no-ff', '--no-edit', 'pr');
  git(dir, 'checkout', '--quiet', '--detach');
  console.log(`Built ${c.name}: origin/main is ${parent.slice(0, 10)} plus setup; the pull request is ${c.commit.slice(0, 10)} without ${(c.withhold ?? []).join(', ') || 'nothing'}.`);
}

/** Counts a run's mutants the way the report does: killed and timeout are caught, survived and no_coverage missed. */
function tally(run) {
  const t = { caught: 0, missed: 0, errors: 0, unsteady: 0 };
  for (const m of run?.mutants ?? []) {
    if (m.status === 'killed' || m.status === 'timeout') t.caught++;
    else if (m.status === 'survived' || m.status === 'no_coverage') t.missed++;
    else if (m.status === 'error') t.errors++;
    else t.unsteady++;
  }
  return t;
}

/** What in the report differs from what this change should give. */
function problemsIn(r, c) {
  const problems = [];
  const v = r.verdict ?? {};
  if (r.version !== 1) problems.push(`report.json version ${r.version}, expected 1`);
  if (r.agent?.kind !== 'command' || r.agent?.exit !== 0) problems.push(`agent ${r.agent?.kind} exited ${r.agent?.exit}`);
  if ((r.plan?.skipped ?? []).length) problems.push(`skipped files: ${r.plan.skipped.join(', ')}`);
  const kept = [...(v.kept ?? [])].sort();
  const want = [...c.kept].sort();
  if (JSON.stringify(kept) !== JSON.stringify(want)) problems.push(`kept ${JSON.stringify(kept)}, expected ${JSON.stringify(want)}`);
  for (const d of v.dropped ?? []) problems.push(`dropped ${d.file}: ${d.reason}${d.detail ? ` (${d.detail})` : ''}`);
  if (!(v.langs ?? []).some((l) => l.lang === c.lang)) problems.push(`no ${c.lang} result`);
  return problems;
}

/** For a real agent: what keeps the run from counting. */
function agentProblems(c, r, agent) {
  const problems = [];
  if (r.version !== 1) problems.push(`report.json version ${r.version}, expected 1`);
  if (r.agent?.kind !== agent) problems.push(`agent ${r.agent?.kind}, expected ${agent}`);
  else if (r.agent.exit !== 0) problems.push(`the agent exited with ${r.agent.exit}`);
  if ((r.plan?.skipped ?? []).length) problems.push(`skipped files: ${r.plan.skipped.join(', ')}`);
  if (!(r.verdict?.langs ?? []).some((l) => l.lang === c.lang)) problems.push(`no ${c.lang} result`);
  return problems;
}

/** For a real agent: what it kept, how long it took and what it cost, beside what the stored tests catch. */
function agentLine(c, r, agent) {
  const v = r.verdict ?? {};
  const lang = (v.langs ?? []).find((l) => l.lang === c.lang);
  const before = tally(lang?.before);
  const after = tally(lang?.after);
  const u = r.agent?.usage ?? {};
  const cost = u.costUsd === undefined ? '' : `, $${u.costUsd.toFixed(2)}`;
  const tokensIn = Math.round(((u.inputTokens ?? 0) + (u.cacheTokens ?? 0)) / 1000);
  const tokens = u.inputTokens === undefined ? '' : `, ${tokensIn}k tokens in, ${Math.round((u.outputTokens ?? 0) / 1000)}k out`;
  const seconds = Math.round((r.agent?.ms ?? 0) / 1000);
  return `${c.name}: ${agent} kept ${v.kept?.length ?? 0} file(s), dropped ${v.dropped?.length ?? 0}; existing tests ${before.caught} of ${before.caught + before.missed}, with kept tests ${after.caught} of ${after.caught + after.missed} (the stored tests: ${c.expect?.after?.caught}); agent ${seconds} s${cost}${tokens}`;
}

function readReport(c, dir) {
  const path = join(dir, '.catchwright', 'run', 'report.json');
  if (!existsSync(path)) {
    console.error(`${c.name}: no report.json, so the run didn't finish`);
    process.exit(1);
  }
  return JSON.parse(readFileSync(path, 'utf8'));
}

function checkAgent(c, dir, agent) {
  const r = readReport(c, dir);
  console.log(agentLine(c, r, agent));
  const problems = agentProblems(c, r, agent);
  if (problems.length) {
    console.error(`${c.name}: ${problems.join('; ')}`);
    process.exit(1);
  }
}

function check(c, dir) {
  const r = readReport(c, dir);
  const problems = problemsIn(r, c);
  const lang = (r.verdict?.langs ?? []).find((l) => l.lang === c.lang);
  const n = (run) => {
    const t = tally(run);
    return `${t.caught} caught, ${t.missed} missed, ${t.errors} errors`;
  };
  console.log(`${c.name}: kept ${r.verdict?.kept?.length ?? 0} file(s); existing tests ${n(lang?.before)}; with kept tests ${n(lang?.after)}; newly caught ${lang?.newlyCaught?.length ?? 0}`);
  // The benchmark scores the same change with `score`; a different count here is worth a look, not a failure.
  for (const side of ['before', 'after']) {
    const want = c.expect?.[side]?.caught;
    const got = tally(lang?.[side]).caught;
    if (lang && want !== undefined && got !== want) console.log(`::warning::${c.name}: ${side} caught ${got}, the benchmark's score has ${want}`);
  }
  if (problems.length) {
    console.error(`${c.name}: the run didn't give what this change should:\n  ${problems.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`${c.name}: report matches`);
}

const { values, positionals } = parseArgs({ options: { case: { type: 'string' }, dir: { type: 'string' }, agent: { type: 'string' } }, allowPositionals: true });
const cmd = positionals[0];
if ((cmd !== 'make' && cmd !== 'check') || !values.case || !values.dir || (values.agent !== undefined && values.agent !== 'claude' && values.agent !== 'copilot')) {
  console.error('usage: node scripts/user-path.mjs make|check --case NAME --dir DIR [--agent claude|copilot]');
  process.exit(2);
}
const c = JSON.parse(readFileSync(join(BENCH, 'cases.json'), 'utf8')).cases.find((x) => x.name === values.case);
if (!c) {
  console.error(`no case named ${values.case}`);
  process.exit(2);
}
try {
  if (cmd === 'make') make(c, resolve(values.dir), values.agent);
  else if (values.agent) checkAgent(c, resolve(values.dir), values.agent);
  else check(c, resolve(values.dir));
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
