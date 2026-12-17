import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULTS, loadConfig, parseConfig } from '../src/config.js';
import { write } from './helpers.js';

test('an absent config gives the defaults; a present one is read and checked', () => {
  const root = mkdtempSync(join(tmpdir(), 'cw-cfg-'));
  assert.deepEqual(loadConfig(root), DEFAULTS);
  write(root, '.catchwright.json', JSON.stringify({ base: 'origin/develop', agent: 'copilot', model: 'm', runs: 5, rounds: 2, prune: true, languages: { python: { test: ['tox', '-e', 'py'], suite: ['tox'] } } }));
  const c = loadConfig(root);
  assert.equal(c.base, 'origin/develop');
  assert.equal(c.agent, 'copilot');
  assert.equal(c.model, 'm');
  assert.equal(c.runs, 5);
  assert.equal(c.rounds, 2);
  assert.equal(c.prune, true);
  assert.equal(c.kind, 'unit');
  assert.equal(parseConfig('{"kind":"integration"}').kind, 'integration');
  assert.deepEqual(c.languages, { python: { test: ['tox', '-e', 'py'], suite: ['tox'] } });
  assert.deepEqual(parseConfig('{"agent":"command","command":["a","{prompt}"]}').command, ['a', '{prompt}']);
});

test('bad settings fail with a message that says what to fix', () => {
  assert.throws(() => parseConfig('{"agent":"gpt"}'), /agent must be one of claude, copilot, command/);
  assert.throws(() => parseConfig('{"runs":0}'), /runs must be a whole number/);
  assert.throws(() => parseConfig('{"kind":"e2e"}'), /kind must be unit or integration/);
  assert.throws(() => parseConfig('{"challenge":"yes"}'), /challenge must be true or false/);
  assert.equal(parseConfig('{"challenge":false}').challenge, false);
  assert.throws(() => parseConfig('{"undo":1}'), /undo must be true or false/);
  assert.equal(parseConfig('{"undo":false}').undo, false);
  assert.equal(parseConfig('{}').undoLimit, 20);
  assert.equal(parseConfig('{}').hunt, true);
  assert.equal(parseConfig('{"hunt":false}').hunt, false);
  assert.throws(() => parseConfig('{"hunt":"no"}'), /hunt must be true or false/);
  assert.equal(parseConfig('{}').rechecks, 1);
  assert.equal(parseConfig('{"rechecks":0}').rechecks, 0);
  assert.throws(() => parseConfig('{"rechecks":-1}'), /rechecks must be a whole number of at least 0/);
  assert.throws(() => parseConfig('{"undoLimit":0}'), /undoLimit must be a whole number/);
  assert.throws(() => parseConfig('{"languages":{"cobol":{}}}'), /unknown language "cobol"/);
  assert.throws(() => parseConfig('{"languages":{"go":{"test":"go test"}}}'), /languages\.go\.test must be a non-empty list/);
  assert.throws(() => parseConfig('{"languages":5}'), /languages must be an object/);
  assert.deepEqual(parseConfig('{"languages":{"rust":null}}').languages, { rust: {} });
});
