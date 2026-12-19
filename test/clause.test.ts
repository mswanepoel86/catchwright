import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decide, InvalidClause, isIdentifier, parseClause, parseFacts, testText } from '../src/clause.js';

const OK = 'id: https://a.b/x\nmust: Check n.\nwhy: Safety.\nfix: Retry.\nevidence: https://a.b/v1\nrequire: {n: 1}\n';

function clause(require: string, extra = ''): string {
  return `id: urn:uuid:bd46b5d2-56ac-44e5-a82f-c3c5ea3fb001\nmust: Do it.\nwhy: Because.\nfix: Fix it.\nevidence: https://a.b/v1\nrequire: ${require}\n${extra}`;
}

test('a valid clause parses, from text or from bytes', () => {
  const c = parseClause(OK);
  assert.deepEqual(c, { id: 'https://a.b/x', must: 'Check n.', why: 'Safety.', fix: 'Retry.', evidence: 'https://a.b/v1', require: { n: 1n } });
  assert.deepEqual(parseClause(new TextEncoder().encode(OK)), c);
  const tests = parseClause(clause('{ok: true, done: false, n: {min: 2}, m: {max: 18446744073709551615}, "quoted key": 0}')).require;
  assert.deepEqual(tests, { ok: true, done: false, n: { min: 2n }, m: { max: 18446744073709551615n }, 'quoted key': 0n });
});

test('the format refuses what it forbids', () => {
  const bad: [string, string | Uint8Array][] = [
    ['a missing field', OK.replace('fix: Retry.\n', '')],
    ['an extra field', `${OK}extra: x\n`],
    ['a blank must', OK.replace('must: Check n.', 'must: "  "')],
    ['an id that is not an identifier', OK.replace('id: https://a.b/x', 'id: x')],
    ['a trailing slash in evidence', OK.replace('https://a.b/v1', 'https://a.b/v1/')],
    ['a dot segment', OK.replace('https://a.b/v1', 'https://a.b/../v1')],
    ['an uppercase uuid', OK.replace('id: https://a.b/x', 'id: urn:uuid:BD46B5D2-56AC-44E5-A82F-C3C5EA3FB001')],
    ['an empty require', clause('{}')],
    ['a nested test', clause('{n: {min: {max: 1}}}')],
    ['two operators', clause('{n: {min: 1, max: 2}}')],
    ['a quoted number', clause('{n: "1"}')],
    ['a leading zero', clause('{n: 01}')],
    ['a negative number', clause('{n: -1}')],
    ['a float', clause('{n: 1.0}')],
    ['a hex number', clause('{n: 0x10}')],
    ['a number past 2^64-1', clause('{n: 18446744073709551616}')],
    ['True', clause('{n: True}')],
    ['a null', clause('{n: null}')],
    ['an empty value', OK.replace('why: Safety.', 'why:')],
    ['a list', clause('[n]')],
    ['an anchor', clause('{n: &a 1}')],
    ['an alias', `${OK.replace('must: Check n.', 'must: &m Check n.').replace('why: Safety.', 'why: *m')}`],
    ['a tag', OK.replace('must: Check n.', 'must: !!str Check n.')],
    ['a merge key', clause('{"<<": 1}')],
    ['a duplicate key', `${OK}must: Again.\n`],
    ['a directive', `%YAML 1.2\n---\n${OK}`],
    ['two documents', `${OK}---\n${OK}`],
    ['a non-string key', clause('{1: 1}')],
    ['a byte order mark', `\uFEFF${OK}`],
    ['bytes that are not UTF-8', new Uint8Array([0x69, 0x64, 0x3a, 0x20, 0xff])],
  ];
  for (const [what, text] of bad) assert.throws(() => parseClause(text), InvalidClause, what);
});

test('plain words that Core keeps as strings stay strings', () => {
  const c = parseClause(OK.replace('must: Check n.', 'must: yes').replace('why: Safety.', 'why: 2026-01-01'));
  assert.equal(c.must, 'yes');
  assert.equal(c.why, '2026-01-01');
});

test('identifiers: a lowercase UUID URN or a plain https name with a path', () => {
  assert.ok(isIdentifier('https://mswanepoel86.github.io/catchwright/evidence/mutation/v1'));
  assert.ok(!isIdentifier('https://example.org'));
  assert.ok(!isIdentifier('https://example.org/a?b'));
  assert.ok(!isIdentifier('https://example.org:443/a'));
  assert.ok(!isIdentifier('http://example.org/a'));
});

test('facts are one JSON object of booleans and unsigned integers', () => {
  assert.deepEqual(parseFacts('{"n": 1, "ok": true}'), { n: 1n, ok: true });
  assert.deepEqual(parseFacts(' {} '), {});
  for (const bad of ['{"n": 1, "n": 2}', '{"n": null}', '{"n": -1}', '{"n": 1.0}', '{"n": 1e3}', '{"n": 01}', '{"": 1}', '[1]', '{"n": 1} x', '{"n": "1"}', '{"n": 18446744073709551616}', '{"n" 1}', '{"n": 1,}', '\uFEFF{}']) {
    assert.equal(parseFacts(bad), undefined, bad);
  }
});

test('the decision: any violation fails, else any gap is unknown, else pass', () => {
  const c = parseClause(clause('{n: {min: 2}, m: {max: 3}, ok: true, exact: 4}'));
  assert.equal(decide(c, { n: 2n, m: 3n, ok: true, exact: 4n }), 'pass');
  assert.equal(decide(c, { n: 1n, m: 3n, ok: true, exact: 4n }), 'fail');
  assert.equal(decide(c, { n: 2n, m: 4n, ok: true, exact: 4n }), 'fail');
  assert.equal(decide(c, { n: 2n, m: 3n, ok: false, exact: 4n }), 'fail');
  assert.equal(decide(c, { n: 2n, m: 3n, ok: true, exact: 5n }), 'fail');
  assert.equal(decide(c, { n: 2n, m: 3n, ok: true }), 'unknown', 'a missing fact is a gap');
  assert.equal(decide(c, { n: true, m: 3n, ok: true, exact: 4n }), 'unknown', 'a boolean where an integer is wanted is a gap');
  assert.equal(decide(c, { n: 2n, m: 3n, ok: 1n, exact: 4n }), 'unknown', 'an integer where a boolean is wanted is a gap');
  assert.equal(decide(c, { n: 1n, m: 3n, ok: 1n }), 'fail', 'a violation wins over a gap');
  assert.equal(decide(c, undefined), 'unknown', 'no observation');
  assert.equal(decide(parseClause(clause('{toString: 1}')), {}), 'unknown', 'a name that is only on the prototype is still missing');
});

test('tests read back the way a report states them', () => {
  assert.equal(testText(true), 'true');
  assert.equal(testText(3n), '3');
  assert.equal(testText({ min: 80n }), 'at least 80');
  assert.equal(testText({ max: 0n }), 'at most 0');
});
