import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterFiles, parseDiff, ranges, touches } from '../src/diff.js';

const DIFF = `diff --git a/src/a.ts b/src/a.ts
index 1..2 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -3 +3 @@ x
-old
+new
@@ -10,0 +11,3 @@ y
+a
+b
+c
@@ -20,2 +22,0 @@ z
-gone
-gone
diff --git a/src/gone.ts b/src/gone.ts
deleted file mode 100644
--- a/src/gone.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-x
-y
diff --git "a/src/sp ace\\303\\251.py" "b/src/sp ace\\303\\251.py"
--- "a/src/sp ace\\303\\251.py"
+++ "b/src/sp ace\\303\\251.py"
@@ -0,0 +1 @@
+print(1)
`;

test('parseDiff keeps added and changed head lines only', () => {
  const c = parseDiff(DIFF);
  assert.deepEqual(c.get('src/a.ts'), [3, 11, 12, 13]);
  assert.equal(c.has('src/gone.ts'), false);
  assert.equal(c.size, 2);
});

test('parseDiff lists a file whose change only deletes lines, with no lines, so its undo still counts', () => {
  const c = parseDiff(`diff --git a/src/d.ts b/src/d.ts
--- a/src/d.ts
+++ b/src/d.ts
@@ -4,2 +3,0 @@ x
-if (x) return;
-check();
`);
  assert.deepEqual([...c], [['src/d.ts', []]]);
});

test('parseDiff unquotes octal-escaped paths', () => {
  const c = parseDiff(DIFF);
  const name = [...c.keys()].find((k) => k.endsWith('.py'));
  assert.equal(name, 'src/sp aceé.py');
  assert.deepEqual(c.get(name ?? ''), [1]);
});

test('ranges joins contiguous lines and dedupes', () => {
  assert.deepEqual(ranges([9, 3, 4, 5, 4]), [[3, 5], [9, 9]]);
  assert.deepEqual(ranges([]), []);
});

test('filterFiles and touches', () => {
  const c = filterFiles(parseDiff(DIFF), (f) => f.endsWith('.ts'));
  assert.deepEqual([...c.keys()], ['src/a.ts']);
  assert.equal(touches(c, 'src/a.ts', 12), true);
  assert.equal(touches(c, 'src/a.ts', 14), false);
  assert.equal(touches(c, 'src/b.ts', 1), false);
});
