import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { javaAdapter, staleTestClasses, tidyJava } from '../../src/adapters/java.js';

/** A throwaway project; `files` maps repo-relative paths to their text. */
function project(files: Record<string, string>): { root: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'cw-java-tidy-'));
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), text);
  }
  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

const CLASS = 'compiled\n';

/** Every file left under dir, relative and sorted. */
function left(dir: string): string[] {
  return (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.class')).sort();
}

test('staleTestClasses finds nothing when the module has never been built', () => {
  const { root, cleanup } = project({
    'pom.xml': '<project/>',
    'src/test/java/com/acme/CalcTest.java': 'package com.acme;\npublic class CalcTest {}\n',
  });
  try {
    assert.deepEqual(staleTestClasses(root, '.'), []);
  } finally {
    cleanup();
  }
});

test('staleTestClasses names only the classes whose test source is gone, as full paths', () => {
  const { root, cleanup } = project({
    'pom.xml': '<project/>',
    'src/test/java/com/acme/CalcTest.java': 'package com.acme;\n\npublic class CalcTest {}\n',
    'target/test-classes/com/acme/CalcTest.class': CLASS,
    'target/test-classes/com/acme/GoneTest.class': CLASS,
  });
  try {
    assert.deepEqual(staleTestClasses(root, '.'), [join(root, 'target', 'test-classes', 'com/acme/GoneTest.class')]);
  } finally {
    cleanup();
  }
});

test('staleTestClasses keeps nested and anonymous classes of a declared test and drops those of a deleted one', () => {
  const { root, cleanup } = project({
    'pom.xml': '<project/>',
    'src/test/java/com/acme/CalcTest.java': 'package com.acme;\npublic class CalcTest {}\n',
    'target/test-classes/com/acme/CalcTest$Inner.class': CLASS,
    'target/test-classes/com/acme/CalcTest$Inner$Deeper.class': CLASS,
    'target/test-classes/com/acme/CalcTest$1.class': CLASS,
    'target/test-classes/com/acme/GoneTest$Nested.class': CLASS,
  });
  try {
    assert.deepEqual(staleTestClasses(root, '.'), [join(root, 'target', 'test-classes', 'com/acme/GoneTest$Nested.class')]);
  } finally {
    cleanup();
  }
});

test('staleTestClasses matches classes by package, so the same name in another package is stale', () => {
  const { root, cleanup } = project({
    'pom.xml': '<project/>',
    'src/test/java/com/acme/CalcTest.java': '/* header */\npackage com.acme;\npublic class CalcTest {}\n',
    'target/test-classes/com/acme/CalcTest.class': CLASS,
    'target/test-classes/com/other/CalcTest.class': CLASS,
    'target/test-classes/CalcTest.class': CLASS,
  });
  try {
    assert.deepEqual(
      staleTestClasses(root, '.').sort(),
      [join(root, 'target/test-classes/CalcTest.class'), join(root, 'target/test-classes/com/other/CalcTest.class')].sort(),
    );
  } finally {
    cleanup();
  }
});

test('staleTestClasses keeps default-package tests and secondary top-level types a test file declares', () => {
  const { root, cleanup } = project({
    'pom.xml': '<project/>',
    'src/test/java/PlainTest.java': 'public class PlainTest {}\nclass Helper {}\ninterface Probe {}\n',
    'target/test-classes/PlainTest.class': CLASS,
    'target/test-classes/Helper.class': CLASS,
    'target/test-classes/Probe.class': CLASS,
    'target/test-classes/Helper$Part.class': CLASS,
    'target/test-classes/Old.class': CLASS,
  });
  try {
    assert.deepEqual(staleTestClasses(root, '.'), [join(root, 'target/test-classes/Old.class')]);
  } finally {
    cleanup();
  }
});

test('staleTestClasses ignores files in test-classes that are not classes (copied test resources)', () => {
  const { root, cleanup } = project({
    'pom.xml': '<project/>',
    'src/test/java/com/acme/CalcTest.java': 'package com.acme;\npublic class CalcTest {}\n',
    'src/test/resources/data.txt': 'x\n',
    'target/test-classes/data.txt': 'x\n',
    'target/test-classes/com/acme/CalcTest.class': CLASS,
  });
  try {
    assert.deepEqual(staleTestClasses(root, '.'), []);
  } finally {
    cleanup();
  }
});

test('staleTestClasses does not count main sources as declaring test classes', () => {
  const { root, cleanup } = project({
    'pom.xml': '<project/>',
    'src/main/java/com/acme/Calc.java': 'package com.acme;\npublic class Calc {}\n',
    'src/test/java/com/acme/CalcTest.java': 'package com.acme;\npublic class CalcTest {}\n',
    'target/test-classes/com/acme/CalcTest.class': CLASS,
    'target/test-classes/com/acme/Calc.class': CLASS,
  });
  try {
    assert.deepEqual(staleTestClasses(root, '.'), [join(root, 'target/test-classes/com/acme/Calc.class')]);
  } finally {
    cleanup();
  }
});

test('staleTestClasses counts test sources in other source sets and in generated-test-sources', () => {
  const { root, cleanup } = project({
    'pom.xml': '<project/>',
    'src/it/java/com/acme/FlowIT.java': 'package com.acme;\npublic class FlowIT {}\n',
    'target/generated-test-sources/test-annotations/com/acme/Gen_Stub.java': 'package com.acme;\npublic final class Gen_Stub {}\n',
    'target/test-classes/com/acme/FlowIT.class': CLASS,
    'target/test-classes/com/acme/Gen_Stub.class': CLASS,
    'target/test-classes/com/acme/Dropped.class': CLASS,
  });
  try {
    assert.deepEqual(staleTestClasses(root, '.'), [join(root, 'target/test-classes/com/acme/Dropped.class')]);
  } finally {
    cleanup();
  }
});

for (const [lang, file] of [
  ['Kotlin', 'src/test/kotlin/com/acme/CalcSpec.kt'],
  ['Kotlin script', 'src/test/resources/build.kts'],
  ['Groovy', 'src/test/groovy/com/acme/CalcSpec.groovy'],
  ['Scala', 'src/test/scala/com/acme/CalcSpec.scala'],
  ['generated Kotlin', 'target/generated-test-sources/kapt/com/acme/Gen.kt'],
] as const) {
  test(`staleTestClasses leaves everything alone when the module has ${lang} test sources`, () => {
    const { root, cleanup } = project({
      'pom.xml': '<project/>',
      [file]: 'class CalcSpec\n',
      'target/test-classes/com/acme/CalcSpec.class': CLASS,
    });
    try {
      assert.deepEqual(staleTestClasses(root, '.'), []);
    } finally {
      cleanup();
    }
  });
}

test('staleTestClasses treats a folder named like a Kotlin file as a folder, not a Kotlin source', () => {
  const { root, cleanup } = project({
    'pom.xml': '<project/>',
    'src/test/java/com/acme/CalcTest.java': 'package com.acme;\npublic class CalcTest {}\n',
    'src/test/resources/samples.kt/one.txt': 'x\n',
    'target/test-classes/com/acme/GoneTest.class': CLASS,
  });
  try {
    assert.deepEqual(staleTestClasses(root, '.'), [join(root, 'target/test-classes/com/acme/GoneTest.class')]);
  } finally {
    cleanup();
  }
});

test('staleTestClasses looks inside the named module only', () => {
  const { root, cleanup } = project({
    'pom.xml': '<project/>',
    'core/pom.xml': '<project/>',
    'core/src/test/java/com/acme/CalcTest.java': 'package com.acme;\npublic class CalcTest {}\n',
    'core/target/test-classes/com/acme/CalcTest.class': CLASS,
    'core/target/test-classes/com/acme/GoneTest.class': CLASS,
    'target/test-classes/com/acme/RootOnly.class': CLASS,
  });
  try {
    assert.deepEqual(staleTestClasses(root, 'core'), [join(root, 'core', 'target', 'test-classes', 'com/acme/GoneTest.class')]);
  } finally {
    cleanup();
  }
});

test('tidyJava deletes stale classes in the modules of the changed files, returns them, and leaves other modules alone', () => {
  const { root, cleanup } = project({
    'pom.xml': '<project/>',
    'core/pom.xml': '<project/>',
    'core/src/main/java/com/acme/Calc.java': 'package com.acme;\npublic class Calc {}\n',
    'core/src/test/java/com/acme/CalcTest.java': 'package com.acme;\npublic class CalcTest {}\n',
    'core/target/test-classes/com/acme/CalcTest.class': CLASS,
    'core/target/test-classes/com/acme/CalcTest$Case.class': CLASS,
    'core/target/test-classes/com/acme/GoneTest.class': CLASS,
    'core/target/test-classes/com/acme/GoneTest$1.class': CLASS,
    'web/pom.xml': '<project/>',
    'web/src/main/java/com/acme/web/Page.java': 'package com.acme.web;\npublic class Page {}\n',
    'web/target/test-classes/com/acme/web/OldPageTest.class': CLASS,
  });
  try {
    const gone = tidyJava(root, ['core/src/main/java/com/acme/Calc.java', 'core/src/test/java/com/acme/CalcTest.java']);
    const tc = join(root, 'core', 'target', 'test-classes');
    assert.deepEqual(gone.sort(), [join(tc, 'com/acme/GoneTest$1.class'), join(tc, 'com/acme/GoneTest.class')].sort());
    assert.deepEqual(left(tc), ['com/acme/CalcTest$Case.class', 'com/acme/CalcTest.class']);
    assert.equal(existsSync(join(root, 'web/target/test-classes/com/acme/web/OldPageTest.class')), true);
  } finally {
    cleanup();
  }
});

test('tidyJava tidies every touched module once and returns nothing when nothing is stale', () => {
  const { root, cleanup } = project({
    'pom.xml': '<project/>',
    'a/pom.xml': '<project/>',
    'a/src/test/java/ATest.java': 'public class ATest {}\n',
    'a/target/test-classes/ATest.class': CLASS,
    'a/target/test-classes/AOld.class': CLASS,
    'b/pom.xml': '<project/>',
    'b/src/test/java/BTest.java': 'public class BTest {}\n',
    'b/target/test-classes/BTest.class': CLASS,
    'b/target/test-classes/BOld.class': CLASS,
  });
  try {
    const gone = tidyJava(root, ['a/src/main/java/A.java', 'b/src/main/java/B.java', 'a/src/main/java/A2.java']);
    assert.deepEqual(gone.sort(), [join(root, 'a/target/test-classes/AOld.class'), join(root, 'b/target/test-classes/BOld.class')].sort());
    assert.deepEqual(left(join(root, 'a/target/test-classes')), ['ATest.class']);
    assert.deepEqual(left(join(root, 'b/target/test-classes')), ['BTest.class']);
    assert.deepEqual(tidyJava(root, ['a/src/main/java/A.java']), []);
  } finally {
    cleanup();
  }
});

test('tidyJava does not fail when a stale class is already gone by the time it is deleted', () => {
  // Two modules whose test-classes are the same folder: the second delete finds the file removed.
  const { root, cleanup } = project({
    'pom.xml': '<project/>',
    'a/pom.xml': '<project/>',
    'a/src/test/java/KeepTest.java': 'public class KeepTest {}\n',
    'a/target/test-classes/KeepTest.class': CLASS,
    'a/target/test-classes/Old.class': CLASS,
    'b/pom.xml': '<project/>',
    'b/src/test/java/KeepTest.java': 'public class KeepTest {}\n',
  });
  try {
    mkdirSync(join(root, 'b', 'target'), { recursive: true });
    symlinkSync(join(root, 'a', 'target', 'test-classes'), join(root, 'b', 'target', 'test-classes'));
    const gone = tidyJava(root, ['a/src/main/java/A.java', 'b/src/main/java/B.java']);
    assert.deepEqual(gone, [join(root, 'a/target/test-classes/Old.class'), join(root, 'b/target/test-classes/Old.class')]);
    assert.deepEqual(left(join(root, 'a/target/test-classes')), ['KeepTest.class']);
  } finally {
    cleanup();
  }
});

test('the Java adapter tidies stale test classes before the existing tests run', () => {
  const { root, cleanup } = project({
    'pom.xml': '<project/>',
    'src/test/java/com/acme/CalcTest.java': 'package com.acme;\npublic class CalcTest {}\n',
    'target/test-classes/com/acme/CalcTest.class': CLASS,
    'target/test-classes/com/acme/GoneTest.class': CLASS,
  });
  try {
    assert.ok(javaAdapter.tidy, 'the Java adapter has a tidy step');
    const gone = javaAdapter.tidy(root, ['src/main/java/com/acme/Calc.java']);
    assert.deepEqual(gone, [join(root, 'target/test-classes/com/acme/GoneTest.class')]);
    assert.deepEqual(left(join(root, 'target/test-classes')), ['com/acme/CalcTest.class']);
  } finally {
    cleanup();
  }
});
