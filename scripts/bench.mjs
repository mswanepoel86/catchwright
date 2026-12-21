#!/usr/bin/env node
// The pinned benchmark: real past changes, real mutation tools, expected scores.
//
// Each case in bench/cases.json is one upstream commit, or with "repo": "self" one of
// Catchwright's own (the self-test: it must catch what it plants in its own code too). The benchmark checks it out,
// puts the authors' own test changes back as they were before it, runs
// `catchwright score` with the project's tests as they then stood, copies in the tests
// Catchwright kept for that change (bench/kept/<name>/), and scores it again. Every
// count must match what cases.json expects, so a change to Catchwright that loses a
// catch, credits a test with one it doesn't make, or changes which mutants are planted
// fails here before it reaches anyone.
//
//   node scripts/bench.mjs                  every case
//   node scripts/bench.mjs --case go-chi    one case (repeat or comma-separate for more)
//   node scripts/bench.mjs --update         write the counts it got into cases.json
//   node scripts/bench.mjs --work DIR       where the clones go (default .bench)
//
// Exit codes: 0 every count matched, 1 a count changed or a case couldn't run, 2 bad usage.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BENCH = join(ROOT, 'bench');
const CASES = join(BENCH, 'cases.json');
const CLI = join(ROOT, 'dist', 'src', 'bin.js');

/** Runs a command, failing loudly; returns stdout. */
function sh(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    const tail = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim().split('\n').slice(-30).join('\n');
    throw new Error(`${cmd} ${args.join(' ')} exited ${r.status}\n${tail}`);
  }
  return r.stdout;
}

/** What the benchmark compares: the counts `score --json` reports per language, and each mutant's id and status. */
export function counts(entry) {
  const mutants = (entry.mutants ?? []).map((m) => `${m.id} ${m.status}`).sort();
  return { caught: entry.caught, missed: entry.missed, errors: entry.errors, unsteady: entry.unsteady, mutants };
}

/**
 * Killed and timeout both count as caught. Which one a mutant gets can depend on how busy the
 * machine is (a mutant that hangs one test and fails another's assertion), so a switch between
 * the two is not a change; any other switch is.
 */
function sameResult(a, b) {
  const caught = (s) => s === 'killed' || s === 'timeout';
  return a === b || (caught(a) && caught(b));
}

/** Mutants whose result differs, or that are only on one side, as "id: was -> now". */
function mutantChanges(expected, got) {
  const split = (lines) => new Map(lines.map((l) => [l.slice(0, l.lastIndexOf(' ')), l.slice(l.lastIndexOf(' ') + 1)]));
  const a = split(expected);
  const b = split(got);
  const ids = [...new Set([...a.keys(), ...b.keys()])].sort();
  return ids.filter((id) => !sameResult(a.get(id), b.get(id))).map((id) => `${id}: ${a.get(id) ?? 'not planted'} -> ${b.get(id) ?? 'not planted'}`);
}

/** What changed between what a case expects and what it got, in words; empty when they match. */
export function differences(expected, got) {
  if (!expected) return ['no expected counts yet: run with --update'];
  const out = [];
  for (const k of ['caught', 'missed', 'errors', 'unsteady']) {
    if (expected[k] !== got[k]) out.push(`${k} ${expected[k]} -> ${got[k]}`);
  }
  // Same counts can hide a swap: one mutant caught instead of another.
  if (expected.mutants) {
    const changed = mutantChanges(expected.mutants, got.mutants ?? []);
    if (changed.length > 0) out.push(`${changed.length} mutant(s) changed: ${changed.slice(0, 5).join('; ')}${changed.length > 5 ? '; ...' : ''}`);
  }
  return out;
}

/** "lost a catch", "a new catch", or "different mutants": the kind of change, so a failure says what to look at. */
export function kind(expected, got) {
  if (!expected) return 'new';
  const total = (c) => c.caught + c.missed + c.errors + c.unsteady;
  if (total(expected) !== total(got)) return 'different mutants planted';
  if (got.caught < expected.caught) return 'lost a catch';
  if (got.caught > expected.caught) return 'more caught than expected';
  const ids = (c) => (c.mutants ?? []).map((l) => l.slice(0, l.lastIndexOf(' '))).sort().join('\n');
  if (expected.mutants && got.mutants && ids(expected) !== ids(got)) return 'different mutants planted';
  return 'different results';
}

/** A clean checkout of the case's commit and its parent, reused when it is already there. */
function checkout(c, dir) {
  if (c.repo === 'self' && sh('git', ['rev-parse', '--is-shallow-repository'], { cwd: ROOT }).trim() === 'true') {
    throw new Error("this clone is shallow; the self-test needs Catchwright's whole history (git fetch --unshallow, or fetch-depth: 0 in CI)");
  }
  if (!existsSync(join(dir, '.git'))) {
    mkdirSync(dir, { recursive: true });
    sh('git', ['init', '--quiet'], { cwd: dir });
    sh('git', ['remote', 'add', 'origin', c.repo === 'self' ? ROOT : c.repo], { cwd: dir });
  }
  const have = spawnSync('git', ['cat-file', '-e', `${c.commit}^{commit}`], { cwd: dir }).status === 0;
  // This repository's own history comes from the local clone, which needs it whole (fetch-depth: 0 in CI).
  if (!have) sh('git', ['fetch', '--quiet', ...(c.repo === 'self' ? ['origin'] : ['--depth', '2', 'origin', c.commit])], { cwd: dir });
  sh('git', ['checkout', '--quiet', '--force', '--detach', c.commit], { cwd: dir });
  // Tracked files back to the commit; untracked files (last run's kept tests) removed. Ignored
  // files such as node_modules, target and .venv stay, so a second run skips the slow setup.
  sh('git', ['reset', '--quiet', '--hard', c.commit], { cwd: dir });
  sh('git', ['clean', '--quiet', '-fd', '-e', '.venv', '-e', 'node_modules', '-e', 'target'], { cwd: dir });
}

/** The authors' own test changes in the commit, put back as they were before it: what the project's tests looked like when the change was written. */
function withhold(c, dir) {
  for (const f of c.withhold ?? []) {
    const before = spawnSync('git', ['cat-file', '-e', `HEAD~1:${f}`], { cwd: dir }).status === 0;
    if (before) sh('git', ['checkout', '--quiet', 'HEAD~1', '--', f], { cwd: dir });
    else rmSync(join(dir, f), { force: true });
  }
}

/** What setup left behind in tracked files; the checkout undoes it, so setup must run again. */
function trackedChanges(dir) {
  return createHash('sha256').update(sh('git', ['diff', 'HEAD', '--binary'], { cwd: dir })).digest('hex');
}

/** Files the case needs that its commit lacks, such as a Stryker config; written every run, since the checkout cleans them away. */
function writeFiles(c, dir) {
  for (const [f, content] of Object.entries(c.files ?? {})) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    const text = typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`;
    writeFileSync(join(dir, f), text.replaceAll('{bench}', BENCH));
  }
}

/**
 * The case's setup commands; `{bench}` stands for the bench directory. Skipped when an earlier
 * run did the same setup and the tracked files it changed (a lockfile, say) are still as it left them.
 */
function setup(c, dir, env) {
  const stamp = join(dir, '.git', 'catchwright-bench-setup');
  const steps = JSON.stringify(c.setup ?? []);
  if (existsSync(stamp) && readFileSync(stamp, 'utf8') === `${steps}\n${trackedChanges(dir)}`) return;
  for (const cmd of c.setup ?? []) sh('bash', ['-c', cmd.replaceAll('{bench}', BENCH)], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
  writeFileSync(stamp, `${steps}\n${trackedChanges(dir)}`);
}

/** `catchwright score --json` on the commit's change; the one language entry the case is about. */
function score(c, dir, env) {
  const out = sh(process.execPath, [CLI, 'score', '--base', 'HEAD~1', '--head', 'HEAD', '--root', dir, '--json'], { cwd: dir, env });
  const entry = JSON.parse(out).langs.find((l) => l.lang === c.lang);
  if (!entry) throw new Error(`score found no ${c.lang} change in ${c.commit}`);
  return entry;
}

function runCase(c, work) {
  const dir = join(work, c.name);
  const env = { ...process.env, ...(c.env ?? {}) };
  const started = Date.now();
  checkout(c, dir);
  if (c.config) writeFileSync(join(dir, '.catchwright.json'), `${JSON.stringify(c.config)}\n`.replaceAll('{bench}', BENCH));
  writeFiles(c, dir);
  setup(c, dir, env);
  withhold(c, dir);
  const before = score(c, dir, env);
  for (const f of c.kept) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    cpSync(join(BENCH, 'kept', c.name, f), join(dir, f));
  }
  const after = score(c, dir, env);
  return { before, after, seconds: Math.round((Date.now() - started) / 1000) };
}

/** One case run and judged: the line for the summary, and whether it failed. */
function judgeCase(c, work, update) {
  let r;
  try {
    r = runCase(c, work);
  } catch (e) {
    return { failed: true, lines: [`FAIL ${c.name}: couldn't run: ${e instanceof Error ? e.message : String(e)}`] };
  }
  const got = { before: counts(r.before), after: counts(r.after) };
  const summary = `own tests ${got.before.caught}/${got.before.caught + got.before.missed}, with kept tests ${got.after.caught}/${got.after.caught + got.after.missed}, ${r.seconds}s`;
  if (update) {
    c.expect = got;
    return { failed: false, lines: [`set  ${c.name}: ${summary}`] };
  }
  const issues = [];
  for (const side of ['before', 'after']) {
    const d = differences(c.expect?.[side], got[side]);
    if (d.length > 0) issues.push(`${side === 'before' ? 'own tests' : 'with kept tests'}: ${kind(c.expect?.[side], got[side])} (${d.join(', ')})`);
  }
  if (issues.length === 0) return { failed: false, lines: [`ok   ${c.name}: ${summary}`] };
  const detail = [['own tests', r.before], ['with kept tests', r.after]].map(([side, run]) => `     ${side}: ${run.mutants.map((m) => `${m.id} ${m.status}`).join('; ')}`);
  return { failed: true, lines: [`FAIL ${c.name}: ${summary}`, ...issues.map((i) => `     ${i}`), ...detail] };
}

/** The cases named with --case, or all of them; undefined after printing why when a name is unknown. */
function pick(file, wanted) {
  const names = (wanted ?? []).flatMap((n) => n.split(',')).filter(Boolean);
  const unknown = names.filter((n) => !file.cases.some((c) => c.name === n));
  if (unknown.length > 0) {
    process.stderr.write(`bench: no case named ${unknown.join(', ')}\n`);
    return undefined;
  }
  return names.length > 0 ? file.cases.filter((c) => names.includes(c.name)) : file.cases;
}

function main() {
  const { values } = parseArgs({
    options: { case: { type: 'string', multiple: true }, update: { type: 'boolean' }, work: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  });
  if (values.help) {
    process.stdout.write(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 17).map((l) => l.replace(/^\/\/ ?/, '')).join('\n') + '\n');
    return 0;
  }
  if (!existsSync(CLI)) {
    process.stderr.write('bench: build first (npx tsc -p .)\n');
    return 2;
  }
  const file = JSON.parse(readFileSync(CASES, 'utf8'));
  const picked = pick(file, values.case);
  if (!picked) return 2;
  const work = resolve(values.work ?? join(ROOT, '.bench'));
  let failed = 0;
  const lines = [];
  for (const c of picked) {
    process.stderr.write(`bench: ${c.name} (${c.lang}, ${c.commit.slice(0, 7)})\n`);
    const j = judgeCase(c, work, values.update === true);
    if (j.failed) failed++;
    // Each result as soon as it is known, so a job cut off by its time limit still shows the cases it finished.
    process.stderr.write(`${j.lines[0]}\n`);
    lines.push(...j.lines);
  }
  if (values.update) writeFileSync(CASES, `${JSON.stringify(file, null, 2)}\n`);
  process.stdout.write(`${lines.join('\n')}\n`);
  if (failed > 0) process.stdout.write(`\n${failed} of ${picked.length} cases changed. If the change was meant, rerun with --update and say why in the commit.\n`);
  return failed > 0 ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
