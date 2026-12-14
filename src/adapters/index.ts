// The registry of language adapters, and how a change is split between them.
import type { Adapter, ChangedLines } from '../types.js';
import { goAdapter } from './go.js';
import { javaAdapter } from './java.js';
import { pythonAdapter } from './python.js';
import { rustAdapter } from './rust.js';
import { typescriptAdapter } from './typescript.js';

export const ADAPTERS: readonly Adapter[] = [typescriptAdapter, pythonAdapter, javaAdapter, goAdapter, rustAdapter];

export function adapterByLang(lang: string): Adapter | undefined {
  return ADAPTERS.find((a) => a.lang === lang);
}

/**
 * Splits changed lines by the adapter that owns each file. Test files are left
 * out, since mutating tests says nothing about the code. Files no detected
 * adapter owns are returned separately so the report can name them.
 */
export function route(
  root: string,
  changed: ChangedLines,
  adapters: readonly Adapter[] = ADAPTERS,
): { byAdapter: Map<Adapter, ChangedLines>; skipped: string[] } {
  const active = adapters.filter((a) => a.detect(root));
  const byAdapter = new Map<Adapter, ChangedLines>();
  const skipped: string[] = [];
  for (const [file, lines] of changed) {
    const owner = active.find((a) => a.owns(file));
    if (!owner) {
      if (!adapters.some((a) => a.owns(file))) continue;
      skipped.push(file);
      continue;
    }
    if (owner.isTestFile(file)) continue;
    const part = byAdapter.get(owner) ?? new Map<string, number[]>();
    part.set(file, lines);
    byAdapter.set(owner, part);
  }
  return { byAdapter, skipped };
}
