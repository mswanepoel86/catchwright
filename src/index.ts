// Library entry, for scripts and CI integrations that drive Catchwright directly.
export { ADAPTERS, adapterByLang, route } from './adapters/index.js';
export { agentCommand, type AgentSpec } from './agents.js';
export { loadConfig, parseConfig, type Config } from './config.js';
export { prepare, readPlan, type Plan, type Settings } from './plan.js';
export { toMarkdown, headline, type Report } from './report.js';
export { run, type RunSettings } from './run.js';
export { score, newlyCaught } from './score.js';
export { loadStandards, renderStandards, type Clause } from './standards.js';
export type * from './types.js';
export { verify, type Verdict } from './verify.js';
