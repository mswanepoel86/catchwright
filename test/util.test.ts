import assert from 'node:assert/strict';
import { test } from 'node:test';
import { onChangedLines } from '../src/adapters/util.js';
import { tailLines } from '../src/exec.js';
import { nothingToDo, type Plan } from '../src/plan.js';
import { scoreText } from '../src/score.js';
import { commandRefused, failureDetail } from '../src/verify.js';
import type { Mutant } from '../src/types.js';

const m = (id: string, line: number, endLine?: number): Mutant => ({ id, file: 'a.ts', line, mutator: 'X', status: 'survived', ...(endLine ? { endLine } : {}) });

test('onChangedLines keeps mutants that start on or span a changed line, once each', () => {
  const changed = new Map([['a.ts', [5]]]);
  const kept = onChangedLines([m('a', 5), m('b', 3, 7), m('c', 3, 4), m('d', 6, 9), m('a', 5), { ...m('e', 5), file: 'b.ts' }], changed);
  assert.deepEqual(kept.map((x) => x.id), ['a', 'b']);
});

test('tailLines drops JVM option banners that hide the real error', () => {
  const r = { code: 1, timedOut: false, ms: 1, stdout: 'Picked up JAVA_TOOL_OPTIONS: -Dhttps.proxyHost=x\n[ERROR] cannot find symbol', stderr: 'Picked up _JAVA_OPTIONS: -Xmx1g' };
  assert.equal(tailLines(r), '[ERROR] cannot find symbol');
});

test('nothingToDo tells no mutants apart from all caught', () => {
  const plan = (mutants: Mutant[]): Plan => ({ langs: [{ before: { tool: 't', ms: 0, mutants } }] }) as unknown as Plan;
  assert.match(nothingToDo(plan([])) ?? '', /made no mutants/);
  assert.match(nothingToDo(plan([{ ...m('a', 1), status: 'error' }])) ?? '', /made 1 mutant\(s\).*none of them could be built/);
  assert.match(nothingToDo(plan([{ ...m('a', 1), status: 'killed' }])) ?? '', /already catch all 1/);
  assert.equal(nothingToDo(plan([m('a', 1)])), undefined);
});

test('failureDetail puts the lines that name the file before the end of the log', () => {
  const r = { code: 1, timedOut: false, ms: 1, stdout: '[WARNING] src/FooTest.java:[38,5] lint says no\n' + 'x\n'.repeat(40) + '[ERROR] warnings found and -Werror specified', stderr: '' };
  const d = failureDetail(r, 'src/FooTest.java');
  assert.match(d, /^\[WARNING\] src\/FooTest\.java:\[38,5\] lint says no\n\.\.\.\n/);
  assert.match(d, /-Werror specified$/);
  assert.equal(failureDetail({ ...r, stdout: 'boom' }, 'src/FooTest.java'), 'boom');
});

test('scoreText names unbuildable mutants instead of reporting 0 of 0', () => {
  assert.equal(scoreText({ caught: 3, missed: 2, errors: 0, unsteady: 0, total: 5, ratio: 0.6 }), '3 of 5 mutants');
  assert.equal(scoreText({ caught: 0, missed: 0, errors: 51, unsteady: 0, total: 51, ratio: undefined }), "0 of 0 mutants; 51 more couldn't be built or run");
});

test('commandRefused says the tests were never judged and how to fix the command', () => {
  const text = commandRefused('rust', 'tests/a.rs', ['cargo', 'test', '-p', 'x'], 'error: specification `x` is ambiguous');
  assert.match(text, /^the test command for tests\/a.rs was refused before any test ran/);
  assert.match(text, /command: cargo test -p x/);
  assert.match(text, /languages\.rust\.test/);
});
