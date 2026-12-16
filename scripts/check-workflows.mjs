// Fails when a workflow could leak or depend on a long-lived credential.
// Run by `npm run lint` and in CI. Rules:
//  1. No secrets other than the short-lived GITHUB_TOKEN (no PATs, no Copilot or model keys).
//  2. Every third-party action is pinned to a full commit SHA.
//  3. Every checkout sets persist-credentials: false.
//  4. Every workflow declares top-level permissions.
//  5. Nothing in a workflow looks like a token.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = '.github/workflows';
const TOKEN = /\b(ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|sk-ant-|sk-proj-|sk-[A-Za-z0-9]{20}|xox[abp]-|AKIA[0-9A-Z]{16})/;
const problems = [];
for (const file of readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))) {
  const text = readFileSync(join(dir, file), 'utf8');
  const lines = text.split('\n');
  const say = (i, msg) => problems.push(`${dir}/${file}:${i + 1}: ${msg}`);
  if (!/^permissions:/m.test(text)) say(0, 'declare top-level permissions');
  lines.forEach((line, i) => {
    if (line.trimStart().startsWith('#')) return;
    for (const m of line.matchAll(/secrets\.([A-Za-z0-9_]+)/g)) {
      if (m[1] !== 'GITHUB_TOKEN') say(i, `uses secrets.${m[1]}; only the short-lived GITHUB_TOKEN is allowed`);
    }
    if (TOKEN.test(line)) say(i, 'looks like a credential');
    const uses = /^\s*-?\s*uses:\s*([^\s#]+)/.exec(line);
    if (uses && !uses[1].startsWith('./') && !/@[0-9a-f]{40}$/.test(uses[1])) say(i, `pin ${uses[1]} to a full commit SHA`);
    if (uses && uses[1].startsWith('actions/checkout@')) {
      const block = lines.slice(i + 1, i + 6).join('\n');
      if (!/persist-credentials:\s*false/.test(block) && !/persist-credentials:\s*false/.test(line)) {
        say(i, 'checkout must set persist-credentials: false');
      }
    }
  });
}
if (problems.length) {
  console.error(`Workflow credential check failed:\n${problems.join('\n')}`);
  process.exit(1);
}
console.log('Workflow credential check passed.');
