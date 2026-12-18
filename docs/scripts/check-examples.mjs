// Fails the docs build when a ```yaml or ```json example on a page doesn't parse, so a reader
// who copies one gets a file that loads.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// yaml comes with the site's own dependencies; Catchwright's root install has it too.
async function loadYaml() {
  try {
    return await import('yaml');
  } catch {
    return import(new URL('../../node_modules/yaml/dist/index.js', import.meta.url).href);
  }
}

const { parseAllDocuments } = await loadYaml();
const pages = fileURLToPath(new URL('../src/content/docs/', import.meta.url));

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : /\.mdx?$/.test(e.name) ? [join(dir, e.name)] : [],
  );
}

const FENCE = /^(\s*)```(yaml|yml|json)\s*\n([\s\S]*?)^\1```\s*$/gm;
const problems = [];
let checked = 0;
for (const file of files(pages)) {
  const text = readFileSync(file, 'utf8');
  for (const m of text.matchAll(FENCE)) {
    const [, indent, lang, raw] = m;
    const body = raw.split('\n').map((l) => (l.startsWith(indent) ? l.slice(indent.length) : l)).join('\n');
    const line = text.slice(0, m.index).split('\n').length;
    const where = `${file.slice(pages.length)}:${line} (${lang})`;
    checked++;
    if (lang === 'json') {
      try {
        JSON.parse(body);
      } catch (e) {
        problems.push(`${where}: ${e.message}`);
      }
      continue;
    }
    for (const doc of parseAllDocuments(body)) {
      for (const e of doc.errors) problems.push(`${where}: ${e.message.split('\n')[0]}`);
    }
  }
}

if (problems.length > 0) {
  console.error(`check-examples: these examples don't parse:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  process.exit(1);
}
console.log(`check-examples: all ${checked} yaml and json examples parse`);
