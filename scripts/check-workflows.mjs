// Fails when a workflow could leak or depend on a long-lived credential.
// Run by `npm run lint` and in CI. Rules:
//  1. No secrets other than the short-lived GITHUB_TOKEN (no PATs, no Copilot or model keys).
//     One exception: agent-path.yml may use one agent key (ANTHROPIC_API_KEY or
//     COPILOT_GITHUB_TOKEN), and only if it runs on workflow_dispatch alone and uses the key in
//     a step's env, never for the whole job or workflow.
//  2. Every third-party action is pinned to a full commit SHA.
//  3. Every checkout sets persist-credentials: false.
//  4. Every workflow declares top-level permissions.
//  5. Nothing in a workflow looks like a token.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = '.github/workflows';
const TOKEN = /\b(ghp_|gho_|ghu_|ghs_|ghr_|github_pat_|sk-ant-|sk-proj-|sk-[A-Za-z0-9]{20}|xox[abp]-|AKIA[0-9A-Z]{16})/;
const problems = [];
// The one workflow that may hold an agent key, and the keys it may hold.
const AGENT_KEYS = { 'agent-path.yml': ['ANTHROPIC_API_KEY', 'COPILOT_GITHUB_TOKEN'] };
// Triggers that would run a workflow on someone else's say: a pull request, a push, a schedule, an issue.
const OTHER_TRIGGERS = /^ {2}(pull_request\w*|push|schedule|workflow_run|workflow_call|issue_comment|issues|release|repository_dispatch|discussion\w*|merge_group):/m;
for (const file of readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))) {
  const text = readFileSync(join(dir, file), 'utf8');
  const lines = text.split('\n');
  const say = (i, msg) => problems.push(`${dir}/${file}:${i + 1}: ${msg}`);
  if (!/^permissions:/m.test(text)) say(0, 'declare top-level permissions');
  lines.forEach((line, i) => {
    if (line.trimStart().startsWith('#')) return;
    for (const m of line.matchAll(/secrets\.([A-Za-z0-9_]+)/g)) {
      if (m[1] === 'GITHUB_TOKEN') continue;
      const allowed = AGENT_KEYS[file] ?? [];
      if (!allowed.includes(m[1])) say(i, `uses secrets.${m[1]}; only the short-lived GITHUB_TOKEN is allowed`);
      else if (OTHER_TRIGGERS.test(text)) say(i, `uses secrets.${m[1]}; ${file} may hold it only when it runs on workflow_dispatch alone`);
      // A step's env sits at least ten spaces in; a job's or the workflow's sits shallower.
      else if (line.length - line.trimStart().length < 10) say(i, `uses secrets.${m[1]} outside a step; give it only to the step that needs it`);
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
