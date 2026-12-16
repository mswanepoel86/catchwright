import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { main, stamp, USAGE } from '../src/cli.js';
import { repo } from './helpers.js';

async function capture(args: string[]): Promise<{ code: number; out: string }> {
  const lines: string[] = [];
  const code = await main(args, (t) => lines.push(t));
  return { code, out: lines.join('\n') };
}

test('help and usage errors', async () => {
  assert.deepEqual(await capture(['--help']), { code: 0, out: USAGE });
  assert.equal((await capture([])).code, 2);
  await assert.rejects(main(['frobnicate'], () => undefined), /unknown command "frobnicate"/);
  await assert.rejects(main(['run', '--nope'], () => undefined), /Unknown option '--nope'/);
  await assert.rejects(main(['score', '--runs', '0'], () => undefined), /--runs must be a whole number/);
  await assert.rejects(main(['run', '--agent', 'gpt', '--root', mkdtempSync(join(tmpdir(), 'cw-cli-'))], () => undefined), /--agent must be/);
  await assert.rejects(main(['verify'], () => undefined), /verify needs --out/);
  await assert.rejects(main(['score', '--kind', 'e2e', '--root', mkdtempSync(join(tmpdir(), 'cw-cli-'))], () => undefined), /--kind must be unit or integration/);
  assert.equal(stamp(new Date('2026-12-14T10:11:12.345Z')), '2026-12-14T10-11-12-345Z');
});

test('doctor and score on a repo with no supported project', async () => {
  const { root, base, cleanup } = repo();
  try {
    const doc = await capture(['doctor', '--root', root]);
    assert.match(doc.out, /^typescript: no project found\npython: /);
    const sc = await capture(['score', '--root', root, '--base', base, '--head', 'HEAD']);
    assert.equal(sc.out, 'No changed source files in a supported language.');
  } finally {
    cleanup();
  }
});
