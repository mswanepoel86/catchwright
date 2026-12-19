import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { parseConfig } from '../src/config.js';
import { toMarkdown, type Report } from '../src/report.js';
import { withStandards, writeReport } from '../src/run.js';
import { checkStandards, EVIDENCE, factsFor, gateFailed, glob, globRegex, readStandards, renderSeikika, standardsLines, testingWeight } from '../src/seikika.js';
import type { Mutant, MutantStatus, MutationRun } from '../src/types.js';
import type { Verdict } from '../src/verify.js';
import { write } from './helpers.js';

function clause(id: string, must: string, require: string, evidence = EVIDENCE): string {
  return `id: https://example.org/standards/${id}\nmust: ${must}\nwhy: Because it matters.\nfix: Add the tests it needs.\nevidence: ${evidence}\nrequire: ${require}\n`;
}

function mut(n: number, status: MutantStatus): Mutant {
  return { id: `a.go:${n}`, file: 'a.go', line: n, mutator: 'M', status };
}

function run(...statuses: MutantStatus[]): MutationRun {
  return { tool: 't', ms: 0, mutants: statuses.map((s, i) => mut(i + 1, s)) };
}

function inRepo(fn: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'cw-seikika-'));
  try {
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('globs: ** spans folders, * and ? stay within a name', () => {
  assert.ok(globRegex('standards/**/*.yaml').test('standards/a.yaml'));
  assert.ok(globRegex('standards/**/*.yaml').test('standards/x/y/a.yaml'));
  assert.ok(!globRegex('standards/*.yaml').test('standards/x/a.yaml'));
  assert.ok(globRegex('a?.yml').test('ab.yml'));
  assert.ok(!globRegex('a.yml').test('aXyml'));
  inRepo((root) => {
    write(root, 'q/one.yaml', 'x');
    write(root, 'q/deep/two.yaml', 'x');
    write(root, 'q/node_modules/three.yaml', 'x');
    assert.deepEqual(glob(root, './q/**/*.yaml').sort(), ['q/deep/two.yaml', 'q/one.yaml']);
    assert.deepEqual(glob(root, 'missing/*.yaml'), []);
  });
});

test('clauses come from the portal folder, standards/, guides and the config; guides set the trial', () => {
  inRepo((root) => {
    write(root, '.seikika/seikika.yaml', 'apiVersion: seikika.com/v1alpha1\nportal: {name: p}\n');
    write(root, '.seikika/caught.yaml', clause('caught', 'The tests must catch every planted bug.', '{missed: 0}'));
    write(root, 'standards/suite.yaml', clause('suite', 'The unit suite must pass at least one test.', '{passed: {min: 1}}', 'https://example.org/evidence/test-counts/v1'));
    write(root, 'verification/kept.yaml', clause('kept', 'The tests must keep at least one file.', '{kept_files: {min: 1}}'));
    write(root, 'standards/kept.guide.yaml', 'title: Kept\nclause: verification/kept.yaml\ntrial: report\n');
    write(root, 'extra/percent.yaml', clause('percent', 'The tests must catch 80 percent.', '{caught_percent: {min: 80}}'));
    write(root, 'standards/broken.yaml', 'id: x\nmust: m\nwhy: w\nfix: f\nevidence: https://a.b/v1\nrequire: {n: 1}\n');
    write(root, 'standards/notes.yaml', 'title: not a clause\n');
    const s = readStandards(root, { clauses: ['extra/*.yaml'] });
    assert.deepEqual(s.clauses.map((c) => [c.path, c.trial]), [
      ['.seikika/caught.yaml', 'gate'],
      ['extra/percent.yaml', 'gate'],
      ['standards/suite.yaml', 'gate'],
      ['verification/kept.yaml', 'report'],
    ]);
    assert.deepEqual(s.invalid.map((i) => i.path), ['standards/broken.yaml']);
    assert.match(s.invalid[0]!.why, /id must be/);
  });
});

test('rubric criteria come from the manifest, its include globs and local packages; remote packages are noted', () => {
  inRepo((root) => {
    const rubric = (name: string, q: string): string =>
      `rubrics:\n  - name: ${name}\n    kind: K\n    criteria:\n      - name: c\n        question: ${q}\n        guidance: Look closely.\n        examples:\n          - {verdict: pass, case: Good one., reason: It is.}\n          - {verdict: fail, case: Bad one.}\n          - {verdict: maybe, case: Ignored.}\n`;
    write(root, 'seikika.yaml', `apiVersion: seikika.com/v1alpha1\nportal: {name: p}\n${rubric('own', 'Do the tests check the result?')}include:\n  - parts/*.yaml\n  - package: ./pkg\n  - package: github:acme/standards@v1\n`);
    write(root, 'parts/a.yaml', rubric('part', 'Are the assertions specific?'));
    write(root, 'pkg/fragments/b.yaml', rubric('pkg', 'Is the API documented?'));
    const s = readStandards(root);
    assert.deepEqual(s.criteria.map((c) => c.rubric), ['own', 'part', 'pkg']);
    assert.deepEqual(s.criteria[0]!.examples, [{ verdict: 'pass', case: 'Good one.', reason: 'It is.' }, { verdict: 'fail', case: 'Bad one.' }]);
    assert.deepEqual(s.unread, ['github:acme/standards@v1']);
    const brief = renderSeikika(s);
    assert.match(brief, /### own \/ c \(a reviewer's question\)\nDo the tests check the result\?\nGuidance: Look closely\.\n {2}- Good: Good one\. \(It is\.\)\n {2}- Bad: Bad one\./);
    assert.match(brief, /part \/ c/);
    assert.doesNotMatch(brief, /API documented/, 'a question that never mentions tests stays out');
  });
});

test('the brief ranks testing standards, caps them and names the rest', () => {
  assert.equal(testingWeight('Document every command.', ['Tests help.'], ['tests.yaml']), 0, 'the obligation itself must mention tests');
  assert.ok(testingWeight('Each test asserts one thing.', [], ['x']) < testingWeight('Each test asserts one thing.', [], ['tests.yaml']));
  inRepo((root) => {
    for (let i = 0; i < 8; i++) write(root, `standards/t${i}.yaml`, clause(`t${i}`, `Rule ${i} for tests.`, '{n: 1}', 'https://example.org/evidence/other/v1'));
    write(root, 'standards/ours.yaml', clause('ours', 'The tests must catch every planted bug.', '{missed: 0}'));
    write(root, 'standards/docs.yaml', clause('docs', 'Every page has a title.', '{n: 1}', 'https://example.org/evidence/docs/v1'));
    const brief = renderSeikika(readStandards(root));
    assert.match(brief, /### standards\/ours\.yaml \(enforced: Catchwright checks it on its own result, and the run fails if it fails\)\nThe tests must catch every planted bug\.\nWhy: Because it matters\.\nMeasured as: missed 0/);
    assert.equal((brief.match(/the project measures it, not Catchwright/g) ?? []).length, 6);
    assert.match(brief, /2 more of the project's standards mention tests; read them if they bear on this change: standards\/t\d\.yaml, standards\/t\d\.yaml\./);
    assert.doesNotMatch(brief, /title/);
  });
  inRepo((root) => assert.equal(renderSeikika(readStandards(root)), '', 'nothing to say without standards'));
});

test("facts: the final tests' counts, and with a verdict the existing tests and the agent's files", () => {
  assert.deepEqual(factsFor([run('killed', 'survived', 'timeout'), run('no_coverage', 'error', 'unsteady')]), {
    caught: 2n,
    missed: 2n,
    errors: 1n,
    unsteady: 1n,
    mutants: 4n,
    caught_percent: 50n,
  });
  assert.equal(factsFor([run('error')])['caught_percent'], undefined, 'no percent without a scored bug');
  const v: Verdict = {
    kept: ['a_test.go'],
    dropped: [{ file: 'b_test.go', reason: 'flaky' }],
    reverted: [],
    langs: [{ lang: 'go', before: run('killed', 'survived', 'survived'), after: run('killed', 'killed', 'survived'), newlyCaught: ['a.go:2'], lost: [] }],
    notes: { criteria: [], suspectedBugs: [{ file: 'a.go', why: 'x', check: { status: 'fails', runs: 3 } }, { file: 'a.go', why: 'y' }], equivalent: [] },
    ms: 1,
  };
  const f = factsFor(v.langs.map((l) => l.after), v);
  assert.deepEqual(
    { ...f },
    { caught: 2n, missed: 1n, errors: 0n, unsteady: 0n, mutants: 3n, caught_percent: 66n, caught_before: 1n, missed_before: 2n, newly_caught: 1n, lost: 0n, kept_files: 1n, dropped_files: 1n, reverted_files: 0n, suspected_bugs: 1n },
  );
});

test('only clauses on our evidence are decided; a failing gate fails the command, report and review do not', () => {
  inRepo((root) => {
    write(root, 'standards/all.yaml', clause('all', 'The tests must catch every planted bug.', '{missed: 0}'));
    write(root, 'standards/most.yaml', clause('most', 'The tests must catch 50 percent.', '{caught_percent: {min: 50}}'));
    write(root, 'standards/new.yaml', clause('new', 'The agent must keep a file.', '{kept_files: {min: 1}}'));
    write(root, 'standards/new.guide.yaml', 'clause: standards/new.yaml\ntrial: review\n');
    write(root, 'standards/other.yaml', clause('other', 'The suite must pass a test.', '{passed: {min: 1}}', 'https://example.org/evidence/test-counts/v1'));
    const s = readStandards(root);
    const r = checkStandards(s, factsFor([run('killed', 'survived')]));
    assert.deepEqual(r.clauses.map((c) => [c.path, c.decision]), [
      ['standards/all.yaml', 'fail'],
      ['standards/most.yaml', 'pass'],
      ['standards/new.yaml', 'unknown'],
    ]);
    assert.deepEqual(r.clauses[0]!.require, [{ fact: 'missed', test: '0', got: 1 }]);
    assert.ok(gateFailed(r));
    const lines = standardsLines(r).join('\n');
    assert.match(lines, /- \*\*Fail\*\*: The tests must catch every planted bug\. `standards\/all\.yaml`: missed 1 \(needs 0\)\. Add the tests it needs\./);
    assert.match(lines, /- \*\*Unknown\*\* \(review, doesn't fail the run\): .*kept_files not measured \(needs at least 1\)\./);
    const nothing = checkStandards(s, factsFor([]), false);
    assert.ok(nothing.clauses.every((c) => c.decision === 'unknown'), 'nothing scored: no observation');
    assert.ok(!gateFailed(nothing));
    assert.ok(!gateFailed(undefined));
    assert.deepEqual(standardsLines(undefined), []);
  });
});

test('the report shows the decisions, and facts.json holds the observation', () => {
  inRepo((root) => {
    write(root, 'standards/all.yaml', clause('all', 'The tests must catch every planted bug.', '{missed: 0}'));
    write(root, 'standards/bad.yaml', 'id: x\nmust: m\nwhy: w\nfix: f\nevidence: https://a.b/v1\nrequire: {n: 1}\n');
    const verdict = {
      kept: [],
      dropped: [],
      reverted: [],
      langs: [{ lang: 'go', before: run('survived'), after: run('killed'), newlyCaught: ['a.go:1'], lost: [] }],
      notes: { criteria: [], suspectedBugs: [], equivalent: [] },
      ms: 1,
    } as Verdict;
    const report: Report = withStandards({ plan: { base: 'origin/main', sha: 'abc123', runs: 10, skipped: [] }, verdict, rounds: 1 }, root);
    const out = join(root, 'run');
    write(root, 'run/.keep', '');
    const md = writeReport(out, report);
    assert.match(md, /### Your standards\n\n- \*\*Pass\*\*: The tests must catch every planted bug\./);
    assert.match(md, /- Not read: `standards\/bad\.yaml` isn't a valid clause/);
    const facts = JSON.parse(readFileSync(join(out, 'facts.json'), 'utf8')) as { evidence: string; subject: string; facts: Record<string, number> };
    assert.equal(facts.evidence, EVIDENCE);
    assert.equal(facts.subject, 'abc123');
    assert.equal(facts.facts['missed'], 0);
    const empty = withStandards({ ...report, verdict: { ...verdict, langs: [] } }, join(root, 'nowhere'));
    assert.doesNotMatch(toMarkdown(empty), /Your standards/);
    rmSync(join(out, 'facts.json'));
    writeReport(out, empty);
    assert.ok(!existsSync(join(out, 'facts.json')), 'no observation, no facts file');
  });
});

test('config: seikika takes clause globs and a portal path', () => {
  assert.deepEqual(parseConfig('{}').seikika, {});
  assert.deepEqual(parseConfig('{"seikika": {"clauses": ["q/*.yaml"], "portal": "ops/portal"}}').seikika, { clauses: ['q/*.yaml'], portal: 'ops/portal' });
  assert.throws(() => parseConfig('{"seikika": []}'), /seikika must be an object/);
  assert.throws(() => parseConfig('{"seikika": {"clauses": "x"}}'), /seikika\.clauses must be a list of globs/);
  assert.throws(() => parseConfig('{"seikika": {"portal": ""}}'), /seikika\.portal must be a path/);
  assert.throws(() => parseConfig('{"seikika": {"gate": true}}'), /unknown seikika setting "gate"/);
});

test('a portal named in the config is read from there', () => {
  inRepo((root) => {
    write(root, 'ops/portal/seikika.yaml', 'apiVersion: seikika.com/v1alpha1\nportal: {name: p}\n');
    write(root, 'ops/portal/caught.yaml', clause('caught', 'The tests must catch every planted bug.', '{missed: 0}'));
    assert.deepEqual(readStandards(root).clauses, []);
    assert.deepEqual(readStandards(root, { portal: 'ops/portal' }).clauses.map((c) => c.path), ['ops/portal/caught.yaml']);
    assert.deepEqual(readStandards(root, { portal: 'ops/portal/seikika.yaml' }).clauses.map((c) => c.path), ['ops/portal/caught.yaml']);
  });
});
