import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clip, headline, toMarkdown, type Report } from '../src/report.js';
import type { Mutant } from '../src/types.js';
import type { Verdict } from '../src/verify.js';

const mut = (line: number, status: Mutant['status']): Mutant => ({ id: `a.go:${line}`, file: 'a.go', line, mutator: 'ARITHMETIC_BASE', status, replacement: 'a - `b`' });

function verdict(extra: Partial<Verdict> = {}): Verdict {
  const before = { tool: 'gremlins', ms: 1, mutants: [mut(1, 'killed'), mut(2, 'survived'), mut(3, 'no_coverage'), mut(4, 'error')] };
  const after = { tool: 'gremlins', ms: 1, mutants: [mut(1, 'killed'), mut(2, 'killed'), mut(3, 'no_coverage'), mut(4, 'error')] };
  return { kept: ['a_cw_test.go'], dropped: [], reverted: [], langs: [{ lang: 'go', before, after, newlyCaught: ['a.go:2'], lost: [] }], notes: { criteria: [], suspectedBugs: [], equivalent: [] }, ms: 2000, ...extra };
}

const report = (v: Verdict): Report => ({ plan: { base: 'origin/main', sha: 'abcdef1234567890', runs: 10, skipped: ['x.kt'] }, verdict: v, agent: { kind: 'claude', ms: 61_000, exit: 0 }, rounds: 1 });

test('the report leads with the answer and shows before and after per language', () => {
  const md = toMarkdown(report(verdict({
    dropped: [{ file: 'b_cw_test.go', reason: 'flaky', detail: 'failed on run 4 of 10' }, { file: 'c_cw_test.go', reason: 'fails', detail: 'c_cw_test.go:3: undefined: x\n```' }],
    reverted: ['a.go'],
    notes: { criteria: [], suspectedBugs: [{ file: 'a.go', line: 9, why: 'off by one at the end' }, { file: 'b.go', why: 'nil map' }], equivalent: [{ mutant: 'a.go:3 ARITHMETIC_BASE', why: 'x is always 0 here' }] },
  })));
  assert.match(md, /^## Catchwright\n\n1 new test file\(s\) catch 1 of the 2 mutant\(s\) the existing tests missed\./);
  assert.match(md, /\| go \| 1 of 3 \(33%\) \| 2 of 3 \(67%\) \| 1 \|/);
  assert.match(md, /- `a_cw_test\.go` \(passed 10 of 10 runs\)/);
  assert.match(md, /- `b_cw_test\.go`: flaky/);
  assert.match(md, /- `c_cw_test\.go`: fails on the current code\n\n {2}<details><summary>output<\/summary>\n\n {2}```\n {2}c_cw_test\.go:3: undefined: x\n {2}'''\n {2}```/);
  assert.match(md, /they were put back: `a\.go`/);
  assert.match(md, /- `a\.go:9`: off by one at the end\n- `b\.go`: nil map/);
  assert.match(md, /- `a\.go:3` ARITHMETIC_BASE: `a - 'b'`/);
  assert.match(md, /- a\.go:3 ARITHMETIC_BASE: x is always 0 here/);
  assert.match(md, /Not checked .*`x\.kt`/);
  assert.match(md, /agent claude 61 s, checks 2 s/);
});

test('headlines cover nothing to add, nothing kept, and lost mutants are flagged', () => {
  const all = verdict();
  const clean = { ...all, langs: [{ ...all.langs[0]!, before: { tool: 't', ms: 0, mutants: [mut(1, 'killed')] } }] };
  assert.match(headline(clean), /already catch every mutant/);
  assert.match(headline(clean, true), /looked for real bugs as well and found none it could show with a failing test/);
  const none = { ...all, langs: [{ ...all.langs[0]!, before: { tool: 't', ms: 0, mutants: [] } }] };
  assert.match(headline(none), /made no mutants on the changed lines/);
  const unbuilt = { ...all, langs: [{ ...all.langs[0]!, before: { tool: 't', ms: 0, mutants: [mut(1, 'error')] } }] };
  assert.match(headline(unbuilt), /made 1 mutant\(s\).*none could be built/);
  assert.match(headline(verdict({ kept: [] })), /miss 2 mutant\(s\).*no new test earned its place/);
  const lostOne = verdict({ langs: [{ ...all.langs[0]!, lost: ['a.go:1'] }] });
  assert.match(toMarkdown(report(lostOne)), /Warning: 1 mutant\(s\) caught before are no longer caught/);
  const many = { ...all, langs: [{ ...all.langs[0]!, after: { tool: 't', ms: 0, mutants: Array.from({ length: 30 }, (_, i) => mut(i + 1, 'survived')) } }] };
  assert.match(toMarkdown({ ...report(many), agent: undefined }), /- and 5 more/);
  const atLoad = { ...all, langs: [{ ...all.langs[0]!, after: { tool: 't', ms: 0, mutants: [{ ...mut(7, 'survived'), atLoad: true }] } }] };
  assert.match(toMarkdown(report(atLoad)), /`a\.go:7` ARITHMETIC_BASE: `a - 'b'` \(runs while the module loads, where the mutation tool may miss a test that catches it\)/);
});

test('clip marks a cut with an ellipsis and leaves short text whole', () => {
  assert.equal(clip('with (0, Some(0))', 40), 'with (0, Some(0))');
  assert.equal(clip('abcdef', 4), 'abc…');
});

test('mutants that changed when run again are named and left out of the score', () => {
  const all = verdict();
  const shaky = { ...mut(5, 'unsteady'), was: 'killed' as const };
  const one = { ...all, langs: [{ ...all.langs[0]!, after: { ...all.langs[0]!.after, mutants: [...all.langs[0]!.after.mutants, shaky] } }] };
  assert.match(toMarkdown(report(one)), /\n\nOne mutant gave a different result when run again, which points at a flaky test or a slow run\. It is left out of the score\./);
  const two = { ...one, langs: [{ ...one.langs[0]!, before: { ...one.langs[0]!.before, mutants: [...one.langs[0]!.before.mutants, mut(6, 'unsteady')] } }] };
  assert.match(toMarkdown(report(two)), /2 mutants gave a different result when run again.* They are left out of the score\./);
  assert.doesNotMatch(toMarkdown(report(all)), /different result when run again/);
});
