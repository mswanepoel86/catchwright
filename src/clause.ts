// OpenClauseSpec 0.3.0-draft.1: one portable clause, the facts it is decided on, and the
// decision. Seikika uses this format for its standards; Catchwright reads clauses that a
// project keeps and decides the ones written against Catchwright's own facts.
// The format: https://github.com/seikika/seikika/blob/main/openclausespec/FORMAT.md
import { CST, isMap, isPair, isScalar, Lexer, parseAllDocuments, Scalar } from 'yaml';
import type { Node } from 'yaml';

/** The draft this module implements. */
export const CLAUSE_FORMAT = '0.3.0-draft.1';

export type Test = boolean | bigint | { min: bigint } | { max: bigint };
export type FactValue = boolean | bigint;
export type Facts = Record<string, FactValue>;
export type Decision = 'pass' | 'fail' | 'unknown';

export interface SpecClause {
  id: string;
  must: string;
  why: string;
  fix: string;
  evidence: string;
  require: Record<string, Test>;
}

/** A document that isn't a valid clause; the format calls this outcome invalid-clause. */
export class InvalidClause extends Error {}

const FIELDS = ['id', 'must', 'why', 'fix', 'evidence', 'require'];
const MAX = 18446744073709551615n;
const INT = /^(0|[1-9][0-9]*)$/;
const LABEL = '[a-z0-9](?:[a-z0-9-]*[a-z0-9])?';
const HTTPS = new RegExp(`^https://${LABEL}(?:\\.${LABEL})*((?:/[A-Za-z0-9._~-]+)+)$`);
const UUID = /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
// Plain scalars YAML 1.2 Core resolves to null, a boolean, an integer or a float.
const CORE_NON_STRING = [
  /^(?:null|Null|NULL|~|)$/,
  /^(?:true|True|TRUE|false|False|FALSE)$/,
  /^[-+]?[0-9]+$/,
  /^0o[0-7]+$/,
  /^0x[0-9a-fA-F]+$/,
  /^[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE][-+]?[0-9]+)?$/,
  /^[-+]?\.(?:inf|Inf|INF)$/,
  /^\.(?:nan|NaN|NAN)$/,
];

/** True when the text is a valid identifier: a lowercase UUID URN or a plain https name with a path. */
export function isIdentifier(s: string): boolean {
  if (UUID.test(s)) return true;
  const m = HTTPS.exec(s);
  return m !== null && m[1]!.split('/').slice(1).every((seg) => seg !== '.' && seg !== '..');
}

function nonblank(s: string): boolean {
  return /[^ \t\r\n]/.test(s);
}

function bad(why: string): never {
  throw new InvalidClause(why);
}

/** A scalar's value under the format's Core rules: string, true/false, or an unsigned integer. */
function scalar(node: Scalar): string | boolean | bigint {
  const raw = node.value;
  if (typeof raw !== 'string') bad('unexpected scalar');
  if (node.type !== Scalar.PLAIN) return raw;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (INT.test(raw)) {
    const n = BigInt(raw);
    if (n > MAX) bad(`${raw} is larger than 2^64-1`);
    return n;
  }
  if (CORE_NON_STRING.some((re) => re.test(raw))) bad(`"${raw}" is not a string, true, false or an unsigned integer`);
  return raw;
}

type Value = string | boolean | bigint | Map<string, Value>;

function decode(node: Node | null | undefined): Value {
  if (isScalar(node)) {
    const v = scalar(node);
    if (typeof v === 'string' && LONE_SURROGATE.test(v)) bad('a string holds a lone surrogate');
    return v;
  }
  if (isMap(node)) {
    const out = new Map<string, Value>();
    for (const item of node.items) {
      if (!isPair(item) || !isScalar(item.key)) bad('keys must be strings');
      const key = decode(item.key);
      if (typeof key !== 'string') bad('keys must be strings');
      if (key === '<<') bad('merge keys are not allowed');
      if (out.has(key)) bad(`duplicate key "${key}"`);
      out.set(key, decode(item.value as Node | null));
    }
    return out;
  }
  return bad('only mappings and scalars may appear');
}

/** Rejects what the format forbids before a parser can hide it: directives, tags, anchors and aliases. */
function forbiddenTokens(text: string): void {
  for (const tok of new Lexer().lex(text)) {
    const type = CST.tokenType(tok);
    if (type === 'directive-line' || type === 'tag' || type === 'anchor' || type === 'alias') bad(`${type}s are not allowed`);
  }
}

function test(name: string, v: Value): Test {
  if (typeof v === 'boolean' || typeof v === 'bigint') return v;
  if (v instanceof Map && v.size === 1) {
    const [[op, bound]] = [...v.entries()] as [[string, Value]];
    if ((op === 'min' || op === 'max') && typeof bound === 'bigint') return op === 'min' ? { min: bound } : { max: bound };
  }
  return bad(`require.${name} must be true, false, an unsigned integer, or {min: N} or {max: N}`);
}

/** The clause's text: UTF-8 with no byte order mark. */
function textOf(bytes: Uint8Array | string): string {
  let text: string;
  if (typeof bytes === 'string') text = bytes;
  else {
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
      return bad('not UTF-8');
    }
  }
  if (text.startsWith('\uFEFF')) bad('a byte order mark is not allowed');
  return text;
}

/** Parses and validates one clause. Throws InvalidClause on anything the format forbids. */
export function parseClause(bytes: Uint8Array | string): SpecClause {
  const text = textOf(bytes);
  forbiddenTokens(text);
  const docs = parseAllDocuments(text, { schema: 'failsafe', uniqueKeys: false, merge: false });
  if (!Array.isArray(docs) || docs.length !== 1) bad('expected exactly one YAML document');
  const doc = docs[0]!;
  if (doc.errors.length > 0) bad(doc.errors[0]!.message);
  const root = decode(doc.contents);
  if (!(root instanceof Map)) return bad('the root must be a mapping');
  const keys = [...root.keys()];
  if (keys.length !== FIELDS.length || !FIELDS.every((f) => root.has(f))) bad(`the root must have exactly ${FIELDS.join(', ')}`);
  const str = (f: string): string => {
    const v = root.get(f);
    if (typeof v !== 'string') bad(`${f} must be a string`);
    return v;
  };
  const [id, must, why, fix, evidence] = ['id', 'must', 'why', 'fix', 'evidence'].map(str) as [string, string, string, string, string];
  for (const [f, v] of [['must', must], ['why', why], ['fix', fix]] as const) if (!nonblank(v)) bad(`${f} must not be blank`);
  if (!isIdentifier(id)) bad('id must be a urn:uuid or an https identifier');
  if (!isIdentifier(evidence)) bad('evidence must be a urn:uuid or an https identifier');
  const req = root.get('require');
  if (!(req instanceof Map) || req.size === 0) return bad('require must be a nonempty mapping');
  const require: Record<string, Test> = {};
  for (const [name, v] of req) {
    if (!nonblank(name)) bad('a fact name must not be blank');
    require[name] = test(name, v);
  }
  return { id, must, why, fix, evidence, require };
}

/** Facts as the format wants them: one JSON object of booleans and unsigned integers. Undefined when invalid. */
export function parseFacts(text: string): Facts | undefined {
  let i = 0;
  const ws = (): void => {
    while (i < text.length && ' \t\r\n'.includes(text[i]!)) i++;
  };
  const str = (): string | undefined => {
    if (text[i] !== '"') return undefined;
    let j = i + 1;
    while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
    if (j >= text.length) return undefined;
    try {
      const s = JSON.parse(text.slice(i, j + 1)) as string;
      i = j + 1;
      return s;
    } catch {
      return undefined;
    }
  };
  if (text.startsWith('\uFEFF')) return undefined;
  const out: Facts = {};
  const seen = new Set<string>();
  ws();
  if (text[i++] !== '{') return undefined;
  ws();
  if (text[i] === '}') i++;
  else {
    for (;;) {
      ws();
      const key = str();
      if (key === undefined || !nonblank(key) || LONE_SURROGATE.test(key) || seen.has(key)) return undefined;
      seen.add(key);
      ws();
      if (text[i++] !== ':') return undefined;
      ws();
      const m = /^(true|false|0|[1-9][0-9]*)(?![0-9A-Za-z.+-])/.exec(text.slice(i));
      if (!m) return undefined;
      i += m[1]!.length;
      if (m[1] === 'true' || m[1] === 'false') out[key] = m[1] === 'true';
      else {
        const n = BigInt(m[1]!);
        if (n > MAX) return undefined;
        out[key] = n;
      }
      ws();
      if (text[i] === ',') {
        i++;
        continue;
      }
      if (text[i] === '}') {
        i++;
        break;
      }
      return undefined;
    }
  }
  ws();
  return i === text.length ? out : undefined;
}

/**
 * The decision on one observation. Pass undefined facts when there is no usable observation
 * for this subject and this clause's evidence: the decision is then unknown.
 */
export function decide(clause: SpecClause, facts: Facts | undefined): Decision {
  if (!facts) return 'unknown';
  let gap = false;
  for (const [name, t] of Object.entries(clause.require)) {
    const f = Object.hasOwn(facts, name) ? facts[name] : undefined;
    const wantsInt = typeof t !== 'boolean';
    if (f === undefined || (typeof f === 'boolean') === wantsInt) {
      gap = true;
      continue;
    }
    const ok = typeof t === 'boolean' || typeof t === 'bigint' ? f === t : 'min' in t ? (f as bigint) >= t.min : (f as bigint) <= t.max;
    if (!ok) return 'fail';
  }
  return gap ? 'unknown' : 'pass';
}

/** A clause's test, written back the way the clause spells it, for reports. */
export function testText(t: Test): string {
  if (typeof t === 'boolean' || typeof t === 'bigint') return String(t);
  return 'min' in t ? `at least ${t.min}` : `at most ${t.max}`;
}
