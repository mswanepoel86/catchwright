// Fails the docs build when the CLI or configuration reference drifts from the code.
// It reads src/cli.ts and src/config.ts as text, so it needs no build of Catchwright.
// Reusing this site for another project? Delete this script and its step in package.json.
import { readFileSync } from 'node:fs';

const here = (p) => new URL(p, import.meta.url);
const read = (p) => readFileSync(here(p), 'utf8');

const cli = read('../../src/cli.ts');
const config = read('../../src/config.ts');
const cliPage = read('../src/content/docs/cli.md');
const configPage = read('../src/content/docs/configuration.md');

const problems = [];

function block(text, start, end) {
  const from = text.indexOf(start);
  if (from < 0) throw new Error(`check-reference: "${start}" not found; update this script`);
  return text.slice(from, text.indexOf(end, from));
}

// Every option in OPTIONS has a row or mention in the CLI reference.
for (const [, name] of block(cli, 'const OPTIONS = {', '} as const;').matchAll(/^\s*'?([a-z-]+)'?:\s*\{\s*type/gm)) {
  if (!cliPage.includes(`\`--${name}\``)) problems.push(`cli.md doesn't document --${name}`);
}

// Every command in the usage text has its own section.
for (const [, command] of block(cli, 'Usage:', 'Options:').matchAll(/^\s+catchwright (\w+)/gm)) {
  if (!cliPage.includes(`## catchwright ${command}`)) problems.push(`cli.md has no section for "catchwright ${command}"`);
}

// Every key of Config has a row in the configuration reference.
for (const [, key] of block(config, 'export interface Config {', '\n}').matchAll(/^\s+(\w+)\??:/gm)) {
  if (!configPage.includes(`| \`${key}\` |`)) problems.push(`configuration.md has no row for ${key}`);
}

// Every per-language command has a row too.
for (const [, kind] of config.matchAll(/argv\(e\['(\w+)'\]/g)) {
  if (!configPage.includes(`\`languages.<lang>.${kind}\``)) problems.push(`configuration.md has no row for languages.<lang>.${kind}`);
}

// Each default in DEFAULTS matches the default shown in its row.
for (const [, key, raw] of block(config, 'export const DEFAULTS: Config = {', '};').matchAll(/^\s+(\w+):\s*([^,\n]+),/gm)) {
  if (raw.startsWith('{')) continue;
  const value = raw.startsWith("'") ? JSON.stringify(raw.slice(1, -1)) : raw;
  const row = configPage.split('\n').find((l) => l.startsWith(`| \`${key}\` |`));
  if (row && !row.includes(`\`${value}\``)) problems.push(`configuration.md shows the wrong default for ${key}: the code has ${value}`);
}

if (problems.length > 0) {
  console.error(`The reference pages don't match the code:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  process.exit(1);
}
console.log('check-reference: the CLI and configuration reference match src/cli.ts and src/config.ts');
