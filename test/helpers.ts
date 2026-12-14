// A throwaway git repo and a fake language adapter, so the core can be tested
// end to end without any real test runner or mutation tool installed.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Adapter, ChangedLines, Mutant } from '../src/types.js';

export const RUNNER = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'test', 'fixtures', 'core', 'runner.mjs');

export function git(root: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

export function write(root: string, file: string, text: string): void {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
}

/**
 * A repo with one commit on main (src/a.js with 3 lines, an existing test that
 * catches line 1) and a second commit that changes lines 2 and 3.
 * Returns the root and the base commit.
 */
export function repo(): { root: string; base: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), 'cw-core-'));
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'commit.gpgsign', 'false');
  write(root, 'src/a.js', 'one\ntwo\nthree\n');
  write(root, 'test/a.test.js', 'kills src/a.js:1\n');
  write(root, 'README.md', 'x\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  const base = git(root, 'rev-parse', 'HEAD').trim();
  write(root, 'src/a.js', 'ONE\nTWO\nTHREE\n');
  write(root, 'README.md', 'y\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'change');
  return { root, base, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function testTexts(root: string, dir = root, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === '.git' || name === '.catchwright') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) testTexts(root, p, out);
    else if (name.endsWith('.test.js')) out.push(readFileSync(p, 'utf8'));
  }
  return out;
}

/** A mutant on every changed line; killed when some test file says "kills <file>:<line>". */
export function fakeMutate(root: string, changed: ChangedLines): Mutant[] {
  const texts = testTexts(root).join('\n');
  const out: Mutant[] = [];
  for (const [file, lines] of changed) {
    for (const line of lines) {
      const id = `${file}:${line}`;
      out.push({ id, file, line, mutator: 'Flip', replacement: `not ${id}`, status: texts.includes(`kills ${id}\n`) ? 'killed' : 'survived' });
    }
  }
  return out;
}

export function fakeAdapter(overrides: Partial<Adapter> = {}): Adapter {
  return {
    lang: 'typescript',
    mutationTool: 'fake',
    owns: (f) => f.endsWith('.js'),
    isTestFile: (f) => f.endsWith('.test.js'),
    detect: () => true,
    testGuide: () => 'Put tests in test/<name>.test.js.',
    testCommand: (ctx, files) => ({ argv: [process.execPath, RUNNER, ...(files ?? [])], cwd: ctx.root, timeoutMs: ctx.timeoutMs }),
    mutate: (ctx, changed) => Promise.resolve({ tool: 'fake', ms: 1, mutants: fakeMutate(ctx.root, changed) }),
    tools: () => Promise.resolve([{ name: 'fake', present: true, install: '' }]),
    ...overrides,
  };
}

/** Writes a node script that plays the agent: it writes the given files, relative to the repo root. */
export function agentScript(dir: string, files: Record<string, string>): string {
  const path = join(dir, 'agent.mjs');
  writeFileSync(
    path,
    `import { mkdirSync, writeFileSync } from 'node:fs';\nimport { dirname, join } from 'node:path';\n` +
      `const files = ${JSON.stringify(files)};\n` +
      `for (const [f, t] of Object.entries(files)) { mkdirSync(dirname(join(process.cwd(), f)), { recursive: true }); writeFileSync(join(process.cwd(), f), t); }\n`,
  );
  return path;
}

export const quiet = (): void => undefined;
