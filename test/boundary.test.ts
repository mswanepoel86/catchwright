import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import {
  ARGUMENTS_SWAPPED,
  AWAIT_DROPPED,
  CALL_DROPPED,
  argSpans,
  callEdits,
  callId,
  callMutants,
  calls,
  closing,
  codeMask,
  definedHere,
  isBoundary,
  kindOf,
  plannedEdits,
} from '../src/boundary.js';
import { survivorLines } from '../src/prompt.js';
import { callLines } from '../src/report.js';
import type { Lang, Mutant } from '../src/types.js';
import type { Verdict } from '../src/verify.js';
import { fakeAdapter, quiet, repo, write } from './helpers.js';

function every(text: string): number[] {
  return text.split('\n').map((_, i) => i + 1);
}

function edits(lang: Lang, text: string, lines = every(text)): Array<[string, number, string]> {
  return callEdits('src/f', text, lang, lines).map((e) => [e.mutator, e.line, e.callee]);
}

function apply(text: string, lang: Lang, mutator: string, line: number): string {
  const e = callEdits('src/f', text, lang, [line]).find((x) => x.mutator === mutator);
  assert.ok(e, `${mutator} on line ${line}`);
  return text.slice(0, e.from) + e.text + text.slice(e.to);
}

test('codeMask hides strings and comments in each language', () => {
  const masked = (text: string, lang: Lang): string => {
    const m = codeMask(text, lang);
    return [...text].map((c, i) => (m[i] ? c : '_')).join('');
  };
  assert.equal(masked('f("a(b)") // g(x)', 'typescript'), 'f(______) _______');
  assert.equal(masked('f(`a${b}`) /* g() */', 'typescript'), 'f(_______) _________');
  assert.equal(masked('f("""a(b)""") # g(x)', 'python'), 'f(__________) ______');
  assert.equal(masked("f('(') g(r\"(\")", 'rust'), "f(___) g(____)");
  assert.equal(masked('f(r#"a(")"#)', 'rust'), 'f(_________)');
  assert.equal(masked('f(`a(b`)', 'go'), 'f(_____)');
  assert.equal(masked('s = """\na(b)\n""";', 'java'), 's = ____________;');
});

test('closing and argSpans find the top-level arguments of a call', () => {
  const text = 'f(a, g(b, c), "x,y", [1, 2])';
  const mask = codeMask(text, 'typescript');
  const close = closing(text, mask, 1);
  assert.equal(close, text.length, 'just past the closing bracket');
  assert.deepEqual(argSpans(text, mask, 1, close).map(([s, e]) => text.slice(s, e)), ['a', 'g(b, c)', '"x,y"', '[1, 2]']);
  assert.deepEqual(argSpans('f( )', codeMask('f( )', 'typescript'), 1, 4), []);
  assert.equal(closing('f(a', codeMask('f(a', 'typescript'), 1), -1);
});

test('calls walks back over the receiver and skips definitions, keywords and builtins', () => {
  const text = 'function go(x) {\n  if (a) a.b?.c(x)[0].d(y);\n  return len(z) + foo::bar(1);\n}\n@deco(1)\nclass K(Base): pass';
  const found = calls(text, codeMask(text, 'typescript'), 'typescript').calls.map((c) => c.callee);
  assert.deepEqual(found, ['a.b?.c', 'a.b?.c(...)[...].d', 'len', 'foo::bar']);
  const py = 'def go(x):\n    return len(x) + str(y) + mod.f(1)\n';
  assert.deepEqual(calls(py, codeMask(py, 'python'), 'python').calls.map((c) => c.callee), ['mod.f']);
  const java = 'class A {\n  void run(int a) throws IOException {\n    list.add(a);\n  }\n}';
  const j = calls(java, codeMask(java, 'java'), 'java');
  assert.deepEqual(j.calls.map((c) => c.callee), ['list.add']);
  assert.ok(j.defs.has('run'), 'a Java method header is a definition');
  const rs = 'fn go() {\n    let (a, b) = pair();\n    v.iter().collect::<Vec<_>>();\n}';
  assert.deepEqual(calls(rs, codeMask(rs, 'rust'), 'rust').calls.map((c) => c.callee), ['pair', 'v.iter', 'v.iter(...).collect']);
  const go = 'func (r *Mux) handle(p string) {\n\tr.tree.add(p)\n}';
  assert.deepEqual(calls(go, codeMask(go, 'go'), 'go').calls.map((c) => c.callee), ['r.tree.add']);
  const comment = '// see overlap\nptr::copy(a, b, n);';
  assert.deepEqual(calls(comment, codeMask(comment, 'rust'), 'rust').calls.map((c) => c.callee), ['ptr::copy'], 'the receiver stops at a comment');
});

test('definedHere knows the usual ways a name is defined in a file', () => {
  assert.ok(definedHere('def helper(a):\n  pass', 'helper'));
  assert.ok(definedHere('fn helper() {}', 'helper'));
  assert.ok(definedHere('func (m *M) helper() {}', 'helper'));
  assert.ok(definedHere('const helper = async (a) => a;', 'helper'));
  assert.ok(definedHere('export function helper() {}', 'helper'));
  assert.ok(definedHere('x', 'helper', new Set(['helper'])));
  assert.ok(!definedHere('client.helper(1)', 'helper'));
});

test('kindOf sorts arguments into kinds that could stand in for each other', () => {
  assert.deepEqual(['"a"', "'b'", '`c`', '3', '-1.5', '/x/g', 'true', 'None', 'null', '[1]', '{ a: 1 }', 'x.y'].map(kindOf), [
    'text', 'text', 'text', 'number', 'number', 'regex', 'bool', 'none', 'none', 'list', 'object', 'value',
  ]);
});

test('TypeScript: calls left out, arguments swapped and awaits dropped, but not logging, local helpers or symmetric calls', () => {
  const text = [
    'export async function save(db, item) {',
    '  await db.put(item);',
    '  log.info("saved", item);',
    '  notify(item.id, item.owner);',
    '  const m = Math.min(a, b);',
    '  cache.set(key, value);',
    '  return await other(item);',
    '}',
    'function notify(a, b) {}',
  ].join('\n');
  assert.deepEqual(edits('typescript', text), [
    [CALL_DROPPED, 2, 'db.put'],
    [AWAIT_DROPPED, 2, 'db.put'],
    [CALL_DROPPED, 6, 'cache.set'],
    [ARGUMENTS_SWAPPED, 6, 'cache.set'],
  ]);
  assert.match(apply(text, 'typescript', CALL_DROPPED, 2), /\{\n\n {2}log\.info/);
  assert.match(apply(text, 'typescript', AWAIT_DROPPED, 2), / {2}db\.put\(item\);/);
  assert.match(apply(text, 'typescript', ARGUMENTS_SWAPPED, 6), /cache\.set\(value, key\);/);
  assert.deepEqual(edits('typescript', text, [6]), [[CALL_DROPPED, 6, 'cache.set'], [ARGUMENTS_SWAPPED, 6, 'cache.set']], 'only the changed lines');
});

test('a call inside an expression, or an inner part of a chain, is not left out on its own', () => {
  const text = 'function go() {\n  a.b(1)\n    .c(2);\n  x = f(1);\n  if (g(2)) h(3);\n  s = "send(a, b);";\n}';
  assert.deepEqual(edits('typescript', text).filter(([m]) => m === CALL_DROPPED), [[CALL_DROPPED, 3, 'a.b(...).c']], 'only the whole chain');
});

test('arguments of different kinds, or starting with a comment, are not swapped', () => {
  assert.deepEqual(edits('typescript', 'function go() {\n  Buffer.from("base64", audio);\n  f(/* a */ x, y);\n}').filter(([m]) => m === ARGUMENTS_SWAPPED), []);
});

test('Python: a left-out call becomes pass, and awaits are dropped', () => {
  const text = 'async def go(items):\n    items.sort()\n    await client.send(1, 2)\n    print(items)\n';
  assert.deepEqual(edits('python', text), [
    [CALL_DROPPED, 2, 'items.sort'],
    [CALL_DROPPED, 3, 'client.send'],
    [ARGUMENTS_SWAPPED, 3, 'client.send'],
    [AWAIT_DROPPED, 3, 'client.send'],
  ]);
  assert.equal(apply(text, 'python', CALL_DROPPED, 2), 'async def go(items):\n    pass\n    await client.send(1, 2)\n    print(items)\n');
});

test('typed languages swap only literal arguments', () => {
  const java = 'class A {\n  void go() {\n    map.put("a", "b");\n    map.put(k, v);\n  }\n}';
  assert.deepEqual(edits('java', java), [[CALL_DROPPED, 3, 'map.put'], [ARGUMENTS_SWAPPED, 3, 'map.put'], [CALL_DROPPED, 4, 'map.put']]);
  const go = 'func go() {\n\tw.Write(buf)\n\tdefer f.Close()\n\tsetPattern(r, p)\n}';
  assert.deepEqual(edits('go', go), [[CALL_DROPPED, 2, 'w.Write'], [CALL_DROPPED, 4, 'setPattern']]);
});

test('Rust: method calls are left out, constructors and let bindings are not', () => {
  const text = 'fn go() {\n    v.push(1);\n    let (a, b) = pair();\n    out.extend(xs.iter());\n    Some(3);\n    w.flush()?;\n}';
  assert.deepEqual(edits('rust', text), [[CALL_DROPPED, 2, 'v.push'], [CALL_DROPPED, 4, 'out.extend'], [CALL_DROPPED, 6, 'w.flush']]);
});

test('plannedEdits skips test files, calls the tool already leaves out, and puts swaps last', () => {
  const { root, cleanup } = repo();
  try {
    write(root, 'src/b.js', 'function go() {\n  cache.set(key, value);\n  db.put(item);\n}\n');
    write(root, 'src/b.test.js', 'store.clear();\n');
    const a = fakeAdapter();
    const changed = new Map([['src/b.js', [2, 3]], ['src/b.test.js', [1]], ['src/gone.js', [1]]]);
    assert.deepEqual(plannedEdits(a, root, { changed }).map((e) => [e.mutator, e.line]), [[CALL_DROPPED, 2], [CALL_DROPPED, 3], [ARGUMENTS_SWAPPED, 2]]);
    const tool: Mutant[] = [{ id: 't', file: 'src/b.js', line: 3, mutator: 'VoidMethodCall', status: 'survived' }];
    assert.deepEqual(plannedEdits(a, root, { changed, tool }).map((e) => [e.mutator, e.line]), [[CALL_DROPPED, 2], [ARGUMENTS_SWAPPED, 2]]);
  } finally {
    cleanup();
  }
});

test('callMutants plants each call bug in turn, judges it with the suite and restores the file', async () => {
  const { root, cleanup } = repo();
  try {
    const src = 'function go() {\n  db.put(item);\n  cache.set(key, value);\n}\n';
    write(root, 'src/b.js', src);
    const ctx = { root, timeoutMs: 60_000, overrides: {}, log: quiet };
    const a = fakeAdapter();
    const changed = new Map([['src/b.js', [2, 3]]]);
    const first = await callMutants(a, ctx, { changed, limit: 10 });
    assert.deepEqual(first.map((m) => [m.mutator, m.status]), [[CALL_DROPPED, 'survived'], [CALL_DROPPED, 'survived'], [ARGUMENTS_SWAPPED, 'survived']]);
    assert.equal(first[0]!.id, callId({ mutator: CALL_DROPPED, file: 'src/b.js', line: 2, col: 6 }));
    assert.ok(first.every(isBoundary));
    write(root, 'test/b.test.js', 'expects src/b.js db.put(item)\nexpects src/b.js set(key, value)\n');
    const after = await callMutants(a, ctx, { changed, limit: 10, suiteMs: 10 });
    assert.deepEqual(after.map((m) => m.status), ['killed', 'killed', 'killed']);
    assert.equal(readFileSync(join(root, 'src/b.js'), 'utf8'), src, 'the file is put back');
    assert.equal((await callMutants(a, ctx, { changed, limit: 1 })).length, 1, 'stops at the limit');
    assert.deepEqual(await callMutants(a, ctx, { changed: new Map([['src/b.js', [1]]]), limit: 5 }), [], 'nothing to plant');
  } finally {
    cleanup();
  }
});

test('the brief and the report speak of broken calls in plain words', () => {
  const m: Mutant = { id: 'call:x', file: 'src/b.js', line: 2, mutator: CALL_DROPPED, replacement: 'call left out: db.put(item)', status: 'survived' };
  assert.match(survivorLines([m]), /src\/b\.js:2 CallDropped: call left out: db\.put\(item\)\. Every test still passes; write a test that checks what this call does on the other side/);
  const run = (status: Mutant['status']): { mutants: Mutant[]; tool: string; ms: number } => ({ tool: 'fake', ms: 1, mutants: [{ ...m, status }, { ...m, id: 'other', mutator: 'Flip' }] });
  const v = { langs: [{ before: run('survived'), after: run('killed') }] } as unknown as Verdict;
  assert.deepEqual(callLines(v), ['', 'Calls into other code on the changed lines were also broken (left out, arguments swapped, not awaited). The tests noticed 0 of 1 before and 1 of 1 after.']);
  assert.deepEqual(callLines({ langs: [{ before: { tool: 'f', ms: 1, mutants: [] }, after: { tool: 'f', ms: 1, mutants: [] } }] } as unknown as Verdict), []);
});
