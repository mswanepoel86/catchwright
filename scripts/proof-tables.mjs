// Rewrites the tables and totals in proof.md and README.md from docs/src/data/proof.json and
// bench/cases.json, so a figure is typed once and every sum is worked out, not added by hand.
//
//   node scripts/proof-tables.mjs           rewrite every marked block
//   node scripts/proof-tables.mjs --check   exit 1 if any marked block differs (the docs build runs this)
//
// A block sits between <!-- proof:NAME --> and <!-- /proof:NAME -->. With a line break after the
// opening marker it is a block of Markdown on its own lines; without one it is a phrase inside a
// sentence.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (p) => readFileSync(root + p, 'utf8');
const data = JSON.parse(read('docs/src/data/proof.json'));
const cases = JSON.parse(read('bench/cases.json')).cases;
const FILES = ['docs/src/content/docs/proof.md', 'README.md'];

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
const word = (n) => WORDS[n] ?? String(n);
const sum = (rows, key) => rows.reduce((t, r) => t + (r[key] ?? 0), 0);
const count = (rows, test) => rows.filter(test).length;
const pct = (n, of) => `${Math.round((100 * n) / of)}%`;
const projects = (rows) => new Set(rows.map((r) => r.project)).size;
const cell = (n, of, bold) => (bold ? `**${n}/${of}**` : `${n}/${of}`);

/** Totals of a study whose rows have mutants, before, authors and agent. */
function totals(rows) {
  const scored = rows.filter((r) => r.agent != null);
  return {
    n: scored.length,
    mutants: sum(scored, 'mutants'),
    before: sum(scored, 'before'),
    authors: sum(scored, 'authors'),
    agent: sum(scored, 'agent'),
    atLeast: count(scored, (r) => r.agent >= r.authors),
    ahead: count(scored, (r) => r.agent > r.authors),
  };
}

const large = data.integrationLarge;
const integ = totals(data.integration);
const integAll = totals([...data.integration, large]);
const seik = totals(data.seikika);
const immer = totals(data.immer);
const challenged = (key) => sum(data.challenge, key);
const plainRows = data.challenge.filter((r) => r.plain != null);
const undone = { undos: sum(data.undone, 'undos'), agent: sum(data.undone, 'agent'), authors: sum(data.undone, 'authors') };
const calls = {
  broken: sum(data.calls, 'broken'),
  existing: sum(data.calls, 'existing'),
  withCatchwright: sum(data.calls, 'withCatchwright'),
  withAuthors: sum(data.calls, 'withAuthors'),
  changes: data.calls.length + data.callsNothingToMeasure.length,
  projects: projects([...data.calls, ...data.callsNothingToMeasure]),
};

function benchRows() {
  return data.bench.map((b) => {
    const c = cases.find((x) => x.name === b.case);
    if (!c) throw new Error(`proof-tables: no case "${b.case}" in bench/cases.json`);
    const { before, after } = c.expect;
    return { ...b, mutants: before.caught + before.missed, existing: before.caught, kept: after.caught, errors: before.errors };
  });
}
const bench = benchRows();

/** Catchwright's own past changes, from the same cases.json: the self-test. */
function selfRows() {
  return data.self.map((b) => {
    const c = cases.find((x) => x.name === b.case);
    if (!c) throw new Error(`proof-tables: no case "${b.case}" in bench/cases.json`);
    const { before, after } = c.expect;
    return { ...b, mutants: before.caught + before.missed, existing: before.caught, kept: after.caught, keptOf: after.caught + after.missed };
  });
}
const self = selfRows();
const benchTotal = { mutants: sum(bench, 'mutants'), existing: sum(bench, 'existing'), kept: sum(bench, 'kept') };

function glance() {
  const f = data.firstStudy;
  return [
    '| Study | Changes | Result |',
    '|---|---|---|',
    `| [First study](#first-study-28-merged-pull-requests) | ${f.pullRequests} pull requests, 5 languages | Agent's tests caught ${f.agent} of ${f.mutants} planted bugs, authors' ${f.authors}. At least as good as the authors on all ${f.pullRequests}. |`,
    "| [Version 0.1 on fresh changes](#version-01-on-fresh-changes) | 8 changes, 5 languages | The agent's kept tests closed the gap on 7. On the 8th it kept nothing, as intended. |",
    `| [TypeScript on immer](#typescript-on-a-second-project) | ${immer.n} changes with something to catch | ${immer.agent} of ${immer.mutants} against ${immer.authors} for the authors. |`,
    `| [Integration tests](#integration-tests) | ${integAll.n} changes, ${projects([...data.integration, large])} projects | ${integAll.agent} of ${integAll.mutants} against ${integAll.authors} for the authors. |`,
    `| [Integration tests on seikika](#integration-tests-on-seikika) | ${seik.n} changes to a Rust CLI and connector | ${seik.agent} of ${seik.mutants} against ${seik.authors} for the authors. |`,
    `| [Challenging "can't be caught"](#challenging-cant-be-caught) | ${data.challenge.length} changes | ${challenged('wrong')} of ${challenged('claimed')} claims were wrong. |`,
    `| [The change undone](#the-change-undone) | ${data.undone.length} changes that had "nothing to do" | ${undone.undos} untested changes found. Agent's tests caught ${undone.agent}, authors' ${undone.authors}. |`,
    '| [Suspected bugs](#suspected-bugs-checked-against-later-fixes) | 6 changes upstream later fixed | A failing test for the real bug on 3. No false alarms. |',
    '| [Bug hunt](#a-bug-hunt-when-the-tests-already-catch-everything) | 5 changes upstream later fixed | A failing test for the real bug on 4. |',
    '| [Steadier scores](#steadier-scores) | 5 changes scored 3 times | One showed noise. Rechecks removed its false result in 4 of 4 runs. |',
    `| [Calls into other code](#calls-into-other-code) | ${calls.changes} changes, ${calls.projects} projects | Existing tests missed ${calls.broken - calls.existing} of ${calls.broken} broken calls. Tests the agent had already written caught ${calls.withCatchwright}, authors' ${calls.withAuthors}. Off by default. |`,
    "| [Fresh agent rounds](#fresh-agent-rounds-19-december-2026) | 6 of the changes above, rerun from the start | 170 of 183 against 148 for the authors; the earlier agent's tests 168. |",
    `| [Catchwright on its own code](#catchwright-on-its-own-code) | ${self.length} of Catchwright's own past changes | With the agent's kept tests ${self.map((r) => `${r.kept} of ${r.keptOf}`).join(', ')} planted bugs caught. It found 2 bugs in Catchwright, both fixed. |`,
    `| [The pinned benchmark](#the-pinned-benchmark) | ${bench.length} changes, ${bench.length} languages, every week | Existing tests catch ${benchTotal.existing} of ${benchTotal.mutants} planted bugs, with Catchwright's kept tests ${benchTotal.kept} of ${benchTotal.mutants}. Every count must match. |`,
  ].join('\n');
}

function firstStudy() {
  const f = data.firstStudy;
  if (f.agent - f.authors !== f.onlyAgent - f.onlyAuthors) throw new Error('proof-tables: first study counts disagree');
  return [
    '| | Mutants caught |',
    '|---|---|',
    `| Authors' tests | ${f.authors} of ${f.mutants} (${pct(f.authors, f.mutants)}) |`,
    `| Catchwright-style tests | ${f.agent} of ${f.mutants} (${pct(f.agent, f.mutants)}) |`,
    `| Caught only by the agent | ${f.onlyAgent} |`,
    `| Caught only by the authors | ${f.onlyAuthors} |`,
    '',
    `The agent's ${f.agent} is the authors' ${f.authors}, plus the ${f.onlyAgent} only the agent caught, less the ${f.onlyAuthors} only the`,
    `authors caught. ${word(f.onlyAgentFlaky)[0].toUpperCase() + word(f.onlyAgentFlaky).slice(1)} of the ${f.onlyAgent} was also caught by the tests that existed before the change,`,
    'in their own run, but missed when the authors\' tests ran with them, so it is a flaky result.',
    `The other ${f.onlyAgent - f.onlyAgentFlaky} were caught by no other run.`,
    '',
    `- The agent's tests were as good as or better than the authors' on all ${f.pullRequests} pull requests.`,
    `- They caught bugs the authors' tests missed on ${f.aheadOn} of the ${f.pullRequests}.`,
  ].join('\n');
}

function immerTable() {
  const rows = data.immer.map((r) => {
    const agent = r.agent == null ? 'nothing to do' : `${r.agent} of ${r.mutants}`;
    return `| ${r.change} | ${r.before} of ${r.mutants} | ${r.authors} of ${r.mutants} | ${agent} |`;
  });
  const more = immer.agent - immer.authors;
  const spread = immer.ahead === 1 ? 'on one' : `across ${word(immer.ahead)}`;
  return [
    '| Change | Before | Authors\' tests | Catchwright |',
    '|---|---|---|---|',
    ...rows,
    '',
    `On the ${word(immer.n)} changes with something to catch, the agent's kept tests caught ${immer.agent}`,
    `of ${immer.mutants} mutants against ${immer.authors} for the authors: ${immer.atLeast === immer.n ? `at least as many on all ${word(immer.n)}` : `at least as many on ${word(immer.atLeast)} of ${word(immer.n)}`}, and ${more} more`,
    `${spread}. Each kept file passed 10 of 10 runs and the full suite. Of the ${immer.mutants - immer.agent} left, the`,
    'agent judged all but one to change nothing a caller can observe, and the last is a',
    'StrykerJS false survivor (below). On the two changes the old tests already',
    'covered fully, Catchwright stopped before the agent, as it should.',
  ].join('\n');
}

function integrationTable() {
  const rows = data.integration.map(
    (r) =>
      `| ${r.language} | ${r.project} \`${r.commit}\`, ${r.what} | ${r.boundary} | ${r.before}/${r.mutants} | ${cell(r.authors, r.mutants, r.authors > r.agent)} | ${cell(r.agent, r.mutants, r.agent > r.authors)} |`,
  );
  const met = integ.atLeast >= 8 && integ.agent > integ.authors && integ.ahead >= 2;
  return [
    '| Language | Change | Boundary | Before | Authors | Agent |',
    '|---|---|---|---|---|---|',
    ...rows,
    `| **Total** | | | **${integ.before}/${integ.mutants}** | **${integ.authors}/${integ.mutants}** | **${integ.agent}/${integ.mutants}** |`,
    '',
    `"Before" is what the project's other tests already caught. The bar was ${met ? 'met' : 'not met'}: the`,
    `agent matched or beat the authors on ${integ.atLeast} of ${integ.n}, beat them on ${integ.ahead}, and caught ${integ.agent} of`,
    `${integ.mutants} mutants to the authors' ${integ.authors}. Every kept file passed 10 of 10 runs and the`,
    'suite.',
  ].join('\n');
}

function integrationLarge() {
  return [
    'One more, larger change was scored before the round and run after it: jsoup',
    `\`${large.commit}\`, size limits on a streamed response body, across ${large.files} files and ${large.mutants}`,
    `mutants. The existing tests caught ${large.before} and the authors' ${large.authors}; the agent's caught`,
    `${large.agent}. Its HTTP test file reaches the test server by adding a route to it at`,
    'run time, which a reviewer may prefer done another way. Counting it, the agent',
    `matched or beat the authors on ${integAll.atLeast} of ${integAll.n} and caught ${integAll.agent} of ${integAll.mutants} mutants to their`,
    `${integAll.authors}.`,
  ].join('\n');
}

function seikikaTable() {
  const rows = data.seikika.map(
    (r) => `| seikika \`${r.commit}\` | ${r.before}/${r.mutants} | ${cell(r.authors, r.mutants, r.authors > r.agent)} | ${cell(r.agent, r.mutants, r.agent > r.authors)} |`,
  );
  return [
    '| Change | Tests that existed before | The authors\' tests | Catchwright\'s kept tests |',
    '|---|---|---|---|',
    ...rows,
    `| **Total** | **${seik.before}/${seik.mutants}** | **${seik.authors}/${seik.mutants}** | **${seik.agent}/${seik.mutants}** |`,
    '',
    `Catchwright's tests were ahead of the authors' on ${seik.ahead} changes and level on ${seik.atLeast - seik.ahead}. Its ${word(seik.mutants - seik.agent)} miss was on a`,
    'change that only removed a unit test.',
  ].join('\n');
}

function challengeTable() {
  const rows = data.challenge.map((r) => `| ${r.change} | ${r.alive} | ${r.claimed} | ${r.wrong} | ${r.caught} |`);
  const jsoup = data.challenge.find((r) => r.change.includes(large.commit));
  return [
    '| Change | Alive | Claimed | Claims wrong | Caught in all |',
    '|---|---|---|---|---|',
    ...rows,
    `| **Total** | **${challenged('alive')}** | **${challenged('claimed')}** | **${challenged('wrong')}** | **${challenged('caught')}** |`,
    '',
    `${challenged('wrong')} of the ${challenged('claimed')} claims were wrong: the mutant was caught after all. Every kept file`,
    'passed 10 of 10 runs and the suite, and no mutant caught before was lost.',
    // Measured with the first scoring of jsoup 8ca4902f (98 of 134 before this round); the rescored table above counts more mutants.
    `On jsoup, in that first scoring, the new tests caught ${98 + jsoup.caught} of 134 mutants, against 62 for the authors'.`,
    'The sqlite-utils claim it disproved was a real one: if an application registers',
    'its own `count()` in SQLite, a null count comes back as `None`, and the mutant',
    'then raises an error.',
  ].join('\n');
}

function plainRound() {
  const differ = plainRows.filter((r) => r.plain !== r.caught);
  const same = plainRows.length - differ.length;
  const parts = differ.map((r) => `${r.plain} against ${r.caught} on ${r.change}${r.plainNote ? ` (${r.plainNote})` : ''}`);
  const tail = same > 0 ? `, and the same on the other ${word(same)}` : '';
  return [
    `Is that only a second try? On ${word(plainRows.length)} of the changes, a separate copy got a plain`,
    'extra round instead: the same survivors, without the claims and without being',
    `told to doubt them. It caught ${sum(plainRows, 'plain')} of the ${sum(plainRows, 'alive')} that the challenge round's ${sum(plainRows, 'caught')}`,
    `came from: ${parts.join(', ')}${tail}.`,
  ].join('\n');
}

function undoneTable() {
  const rows = data.undone.map((r) => `| ${r.change} | ${r.undos} | ${r.agent > r.authors ? `**${r.agent}**` : r.agent} | ${r.authors} |`);
  const ahead = count(data.undone, (r) => r.agent > r.authors);
  const atLeast = count(data.undone, (r) => r.agent >= r.authors);
  const n = data.undone.length;
  return [
    '| Change | Undos no old test noticed | Agent\'s tests catch | Authors\' tests catch |',
    '|---|---|---|---|',
    ...rows,
    `| **Total** | **${undone.undos}** | **${undone.agent}** | **${undone.authors}** |`,
    '',
    `Every one of the ${n} had at least one change no old test noticed, so none of`,
    'them ends at "nothing to do" any more. The agent\'s tests matched or beat the',
    `authors' on ${atLeast === n ? `all ${n}` : `${atLeast} of ${n}`}, and beat them on ${ahead}. Every kept file passed 10 of 10 runs`,
    'and the suite.',
  ].join('\n');
}

function callsTable() {
  const rows = data.calls.map(
    (r) => `| ${r.project} \`${r.commit}\` | ${r.language} | ${r.broken} | ${r.existing} | ${r.withCatchwright} | ${r.withAuthors} |`,
  );
  const left = calls.broken - calls.withCatchwright;
  const none = data.callsNothingToMeasure.length;
  return [
    '| Change | Language | Broken calls | Existing tests | + Catchwright\'s earlier tests | + authors\' tests |',
    '|---|---|---|---|---|---|',
    ...rows,
    `| **Total** | | **${calls.broken}** | **${calls.existing}** | **${calls.withCatchwright}** | **${calls.withAuthors}** |`,
    '',
    `${word(none)[0].toUpperCase() + word(none).slice(1)} more changes gave nothing to measure: on seikika \`294ac16f\` no call on the`,
    'changed lines qualified, and on seikika `b085a918` and tempfile `2632fb9` the',
    'one call left out made the Rust code fail to build, so it counts as an error.',
    '',
    `The check finds real gaps: the existing tests missed ${calls.broken - calls.existing} of ${calls.broken} broken calls. But`,
    `the tests Catchwright already writes close them: only ${word(left)} broken call was left`,
    'uncaught, on one change, and the authors\' tests miss it too. A new agent round',
    `could add at most ${word(left)} catch, so the bar of 5 could not be met, and the check`,
    'ships off by default, behind `--calls`. Turned on, each broken call costs one',
    'run of the suite before the agent and one after.',
  ].join('\n');
}

function benchTable() {
  const rows = bench.map((b) => `| ${b.label} | ${b.change} | ${b.existing} of ${b.mutants} | ${b.kept} of ${b.mutants} | ${b.time} |`);
  const errors = bench.filter((b) => b.errors > 0).map((b) => `${b.errors} in ${b.change.split(' ')[0]}`);
  return [
    '| Case | Change | Existing tests | With Catchwright\'s kept tests | Time |',
    '|---|---|---|---|---|',
    ...rows,
    `| **Total** | | **${benchTotal.existing} of ${benchTotal.mutants}** | **${benchTotal.kept} of ${benchTotal.mutants}** | |`,
    '',
    'The counts include each changed region undone as one more planted bug, which the studies above',
    "didn't plant yet, so they differ a little from the tables above. Mutants that can't be built",
    `or run are counted too, and must match: ${errors.join(' and ')}. Times are for one machine`,
    "with the projects' dependencies already downloaded. The counts come from `bench/cases.json`.",
  ].join('\n');
}

function selfTable() {
  const rows = self.map((r) => `| ${r.change} | ${r.existing} of ${r.mutants} | ${r.authors} | ${r.kept} of ${r.keptOf} | ${r.time} |`);
  return [
    "| Change | Tests before it | With the author's tests | With the agent's kept tests | Time |",
    '|---|---|---|---|---|',
    ...rows,
    '',
    "The author's tests are the ones written with the change; on the first change they are already in",
    "\"tests before it\", because their old version asserts the old wording and fails on the new code.",
    'A different total after means mutants left out as unsteady or unbuildable. The counts come from',
    '`bench/cases.json`; times are for one machine.',
  ].join('\n');
}

function readme() {
  const f = data.firstStudy;
  return [
    `On ${f.pullRequests} real merged pull requests, the agent's kept tests caught ${f.agent} of ${f.mutants} planted bugs against ${f.authors}`,
    `for the authors' own tests, and did at least as well as the authors on every one. On ${integAll.n} more`,
    `changes with integration tests (SQLite, HTTP servers, files), they caught ${integAll.agent} of ${integAll.mutants} against ${integAll.authors}.`,
    `On ${seik.n} changes to seikika's Rust CLI and connector, they caught ${seik.agent} of ${seik.mutants} against ${seik.authors}.`,
    '[The proof](https://mswanepoel86.github.io/catchwright/proof/) gives the method, every later',
    'study and the limits of the evidence.',
  ].join('\n');
}

const GENERATORS = {
  glance,
  first: firstStudy,
  immer: immerTable,
  integration: integrationTable,
  'integration-large': integrationLarge,
  seikika: seikikaTable,
  challenge: challengeTable,
  'challenge-plain': plainRound,
  'challenge-firm': () => String(challenged('wrong') - data.challengeNoisy),
  'challenge-stand': () => String(challenged('claimed') - challenged('wrong')),
  undone: undoneTable,
  'undone-compile': () => `${data.undoneCompileOnly.agent} of the agent's ${undone.agent} catches, and ${data.undoneCompileOnly.authors} of the authors' ${undone.authors}`,
  'undone-neither': () => String(undone.undos - undone.agent),
  calls: callsTable,
  bench: benchTable,
  self: selfTable,
  scope: () => `${integAll.n + seik.n} changes in ${projects([...data.integration, large]) + 1} projects`,
  readme,
};

const MARKER = /<!-- proof:([a-z-]+) -->([\s\S]*?)<!-- \/proof:\1 -->/g;

function rewrite(text, file, used, problems) {
  return text.replace(MARKER, (whole, name, inner) => {
    const gen = GENERATORS[name];
    if (!gen) {
      problems.push(`${file}: unknown block "${name}"`);
      return whole;
    }
    used.add(name);
    const body = inner.startsWith('\n') ? `\n\n${gen()}\n\n` : gen();
    const next = `<!-- proof:${name} -->${body}<!-- /proof:${name} -->`;
    if (next !== whole) problems.push(`${file}: block "${name}" differs from docs/src/data/proof.json`);
    return next;
  });
}

const check = process.argv.includes('--check');
const used = new Set();
const problems = [];
for (const file of FILES) {
  const before = read(file);
  const after = rewrite(before, file, used, problems);
  if (!check && after !== before) writeFileSync(root + file, after);
}
for (const name of Object.keys(GENERATORS)) if (!used.has(name)) problems.push(`no file has the block "${name}"`);

const fatal = problems.filter((p) => !p.includes('differs from'));
if (fatal.length > 0 || (check && problems.length > 0)) {
  console.error(`proof-tables:\n${(check ? problems : fatal).map((p) => `  - ${p}`).join('\n')}`);
  if (check) console.error('Run `node scripts/proof-tables.mjs` from the repository root to rewrite them.');
  process.exit(1);
}
console.log(check ? 'proof-tables: every marked block matches the data' : `proof-tables: rewrote ${problems.length} block(s)`);
