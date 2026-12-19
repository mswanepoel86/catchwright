import assert from 'node:assert/strict';
import { test } from 'node:test';
import { suspectedLines, toMarkdown, type Report } from '../src/report.js';
import type { Mutant } from '../src/types.js';
import type { SuspectedBug, Verdict } from '../src/verify.js';

const mut = (line: number, status: Mutant['status']): Mutant => ({ id: `a.go:${line}`, file: 'a.go', line, mutator: 'ARITHMETIC_BASE', status });

function verdict(suspectedBugs: SuspectedBug[]): Verdict {
  const before = { tool: 'gremlins', ms: 1, mutants: [mut(1, 'killed'), mut(2, 'survived')] };
  const after = { tool: 'gremlins', ms: 1, mutants: [mut(1, 'killed'), mut(2, 'killed')] };
  return { kept: ['a_cw_test.go'], dropped: [], reverted: [], langs: [{ lang: 'go', before, after, newlyCaught: ['a.go:2'], lost: [] }], notes: { criteria: [], suspectedBugs, equivalent: [] }, ms: 2000 };
}

const report = (v: Verdict): Report => ({ plan: { base: 'origin/main', head: 'HEAD', sha: 'abcdef1234567890', runs: 10, skipped: [] }, verdict: v, rounds: 1 });

const failing = (name: string): SuspectedBug => ({ file: `${name}.go`, line: 3, why: `${name} is wrong`, test: `${name}_bug_test.go`, check: { status: 'fails', runs: 10 } });
const passing = (name: string): SuspectedBug => ({ file: `${name}.go`, why: `${name} looks odd`, test: `${name}_bug_test.go`, check: { status: 'passes', runs: 10 } });
const untested = (name: string): SuspectedBug => ({ file: `${name}.go`, why: `${name} may be off` });

const HEAD_PARAGRAPH = (md: string): string => md.split('\n')[4] ?? '';
const TABLE = '| Language | Caught before | Caught after | Newly caught |';

test('one backed suspected bug: the summary says "a test" in the singular, under the headline', () => {
  const md = toMarkdown(report(verdict([failing('a')])));
  const lines = md.split('\n');
  assert.equal(lines[2], '1 new test file(s) catch 1 of the 1 mutant(s) the existing tests missed.');
  assert.equal(lines[3], '');
  assert.equal(
    HEAD_PARAGRAPH(md),
    'The agent also wrote a test that fails on the current code because of a suspected bug. It is kept out of the suite; see Suspected bugs below.',
  );
  assert.equal(lines[5], '');
  assert.equal(lines[6], TABLE);
  assert.doesNotMatch(md, /test\(s\)/);
});

test('one backed among several suspicions: the summary is still singular', () => {
  const md = toMarkdown(report(verdict([failing('a'), passing('b'), untested('c')])));
  assert.equal(
    HEAD_PARAGRAPH(md),
    'The agent also wrote a test that fails on the current code because of a suspected bug. It is kept out of the suite; see Suspected bugs below.',
  );
});

test('two or more backed suspected bugs: the summary gives the count and plural wording', () => {
  const two = toMarkdown(report(verdict([failing('a'), failing('b')])));
  assert.equal(
    HEAD_PARAGRAPH(two),
    'The agent also wrote 2 tests that fail on the current code because of suspected bugs. They are kept out of the suite; see Suspected bugs below.',
  );
  const three = toMarkdown(report(verdict([failing('a'), passing('x'), failing('b'), failing('c')])));
  assert.equal(
    HEAD_PARAGRAPH(three),
    'The agent also wrote 3 tests that fail on the current code because of suspected bugs. They are kept out of the suite; see Suspected bugs below.',
  );
});

test('no backed suspected bug: no extra summary paragraph, the table follows the headline', () => {
  for (const bugs of [[], [passing('a')], [untested('a'), passing('b')]]) {
    const md = toMarkdown(report(verdict(bugs)));
    const lines = md.split('\n');
    assert.equal(lines[2], '1 new test file(s) catch 1 of the 1 mutant(s) the existing tests missed.');
    assert.equal(lines[3], '');
    assert.equal(lines[4], TABLE);
    assert.doesNotMatch(md, /The agent also wrote/);
  }
});

test('a single suspicion with a failing test: the lead says "It comes"', () => {
  const lines = suspectedLines(verdict([failing('a')]), 10);
  assert.deepEqual(lines.slice(0, 5), [
    '',
    '### Suspected bugs',
    '',
    'The agent thinks the code may be wrong here. It comes with a test that fails on the current code: read the test and decide whether its expectation or the code is right.',
    '',
  ]);
});

test('several suspicions, one with a failing test: the lead says "One of these comes"', () => {
  const lead = suspectedLines(verdict([passing('a'), failing('b')]), 10)[3];
  assert.equal(
    lead,
    'The agent thinks the code may be wrong here. One of these comes with a test that fails on the current code: read the test and decide whether its expectation or the code is right.',
  );
  const withUntested = suspectedLines(verdict([failing('a'), untested('b'), untested('c')]), 10)[3];
  assert.equal(
    withUntested,
    'The agent thinks the code may be wrong here. One of these comes with a test that fails on the current code: read the test and decide whether its expectation or the code is right.',
  );
});

test('several suspicions with failing tests: the lead gives the count of backed ones', () => {
  const two = suspectedLines(verdict([failing('a'), failing('b')]), 10)[3];
  assert.equal(
    two,
    'The agent thinks the code may be wrong here. 2 of these come with a test that fails on the current code: read the test and decide whether its expectation or the code is right.',
  );
  const twoOfThree = suspectedLines(verdict([failing('a'), passing('b'), failing('c')]), 10)[3];
  assert.equal(
    twoOfThree,
    'The agent thinks the code may be wrong here. 2 of these come with a test that fails on the current code: read the test and decide whether its expectation or the code is right.',
  );
});

test('suspicions with no failing test keep the unconfirmed lead', () => {
  for (const bugs of [[passing('a')], [untested('a'), passing('b')]]) {
    assert.equal(
      suspectedLines(verdict(bugs), 10)[3],
      'The agent thinks the code may be wrong here, in or near the change. Unconfirmed: read before acting.',
    );
  }
  assert.deepEqual(suspectedLines(verdict([]), 10), []);
});

test('the full report carries the singular lead in its Suspected bugs section', () => {
  const md = toMarkdown(report(verdict([failing('a')])));
  assert.match(md, /\n### Suspected bugs\n\nThe agent thinks the code may be wrong here\. It comes with a test that fails on the current code: read the test and decide whether its expectation or the code is right\.\n\n- `a\.go:3`: a is wrong /);
});
