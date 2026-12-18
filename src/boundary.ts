// Calls at a boundary. Where the changed code calls into other code (another module, a
// library, the database client, the file system), three bugs are common and mutation tools
// rarely plant them: the call left out, two of its arguments passed the wrong way round, and
// (TypeScript, Python) its result no longer awaited. Each is planted here as one more mutant,
// judged by the project's own test command, like an undone change.
import { readFileSync, writeFileSync } from 'node:fs';
import { keep } from './guard.js';
import { join } from 'node:path';
import { exec } from './exec.js';
import type { Adapter, AdapterContext, ChangedLines, Cmd, Lang, Mutant, MutantStatus } from './types.js';
import { judge, undoCommand } from './undo.js';

export const CALL_DROPPED = 'CallDropped';
export const ARGUMENTS_SWAPPED = 'ArgumentsSwapped';
export const AWAIT_DROPPED = 'AwaitDropped';
const MUTATORS = new Set([CALL_DROPPED, ARGUMENTS_SWAPPED, AWAIT_DROPPED]);

export function isBoundary(m: Pick<Mutant, 'mutator'>): boolean {
  return MUTATORS.has(m.mutator);
}

/** One planted bug at a call: the text between from and to becomes text. */
export interface CallEdit {
  file: string;
  line: number;
  endLine?: number;
  col: number;
  mutator: string;
  callee: string;
  from: number;
  to: number;
  text: string;
  /** What the mutant looks like, for the brief and the report. */
  shown: string;
}

// ---- reading code ----

function lineEnd(text: string, i: number): number {
  const e = text.indexOf('\n', i);
  return e === -1 ? text.length : e;
}

/** Index just past a quoted string that opens at i with q. */
function quoted(text: string, i: number, q: string, escapes: boolean, multiline: boolean): number {
  let j = i + q.length;
  while (j < text.length) {
    if (escapes && text[j] === '\\') j += 2;
    else if (text.startsWith(q, j)) return j + q.length;
    else if (!multiline && text[j] === '\n') return j;
    else j++;
  }
  return text.length;
}

/** Index just past a comment that starts at i, or -1 when none does. */
function commentAt(text: string, i: number, lang: Lang): number {
  const two = text.slice(i, i + 2);
  if (lang === 'python') return text[i] === '#' ? lineEnd(text, i) : -1;
  if (two === '//') return lineEnd(text, i);
  if (two !== '/*') return -1;
  const e = text.indexOf('*/', i + 2);
  return e === -1 ? text.length : e + 2;
}

/** Index just past a Rust raw string or char literal at i, -1 when none starts there, or i + 1 for a lifetime. */
function rustLiteralAt(text: string, i: number): number {
  const c = text[i];
  if (c === 'r' && !/[\w$]/.test(text[i - 1] ?? '')) {
    const raw = /^r(#*)"/.exec(text.slice(i, i + 12));
    if (!raw) return -1;
    const hashes = raw[1] ?? '';
    const e = text.indexOf(`"${hashes}`, i + 2 + hashes.length);
    return e === -1 ? text.length : e + 1 + hashes.length;
  }
  if (c !== "'") return -1;
  const r = /^'(?:\\.|[^'\\\n])'/.exec(text.slice(i, i + 12));
  return r ? i + r[0].length : i + 1;
}

/** Index just past a string literal that starts at i, or -1 when none does. */
function stringAt(text: string, i: number, lang: Lang): number {
  const c = text[i] as string;
  const triple = text.slice(i, i + 3);
  if ((lang === 'python' || lang === 'java') && (triple === '"""' || (lang === 'python' && triple === "'''"))) return quoted(text, i, triple, true, true);
  if (lang === 'rust') {
    const r = rustLiteralAt(text, i);
    if (r !== -1) return r;
  }
  if (c === '"' || c === "'") return quoted(text, i, c, true, false);
  if (c === '`' && lang === 'typescript') return quoted(text, i, c, true, true);
  if (c === '`' && lang === 'go') return quoted(text, i, c, false, true);
  return -1;
}

/** 1 where the text is code, 0 inside a string or a comment, so brackets there don't count. */
export function codeMask(text: string, lang: Lang): Uint8Array {
  const mask = new Uint8Array(text.length).fill(1);
  let i = 0;
  while (i < text.length) {
    let e = commentAt(text, i, lang);
    if (e === -1) e = stringAt(text, i, lang);
    // A Rust lifetime ('a) is code: step past its quote.
    if (e === i + 1 && lang === 'rust' && text[i] === "'") {
      i++;
      continue;
    }
    if (e === -1) {
      i++;
      continue;
    }
    mask.fill(0, i, Math.min(e, text.length));
    i = Math.max(e, i + 1);
  }
  return mask;
}

const OPEN: Record<string, string> = { '(': ')', '[': ']', '{': '}' };
const CLOSE: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

/** Index just past the bracket that closes the one at i, or -1. */
export function closing(text: string, mask: Uint8Array, i: number): number {
  const stack: string[] = [];
  for (let j = i; j < text.length; j++) {
    if (!mask[j]) continue;
    const c = text[j] as string;
    if (OPEN[c]) stack.push(c);
    else if (CLOSE[c]) {
      if (stack.pop() !== CLOSE[c]) return -1;
      if (stack.length === 0) return j + 1;
    }
  }
  return -1;
}

/** Index of the bracket that opens the one closing at i, or -1. */
function opening(text: string, mask: Uint8Array, i: number): number {
  const stack: string[] = [];
  for (let j = i; j >= 0; j--) {
    if (!mask[j]) continue;
    const c = text[j] as string;
    if (CLOSE[c]) stack.push(c);
    else if (OPEN[c]) {
      if (OPEN[c] !== stack.pop()) return -1;
      if (stack.length === 0) return j;
    }
  }
  return -1;
}

/** The top-level arguments between the brackets at open and close-1, as [start, end) spans. */
export function argSpans(text: string, mask: Uint8Array, open: number, close: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let depth = 0;
  let start = open + 1;
  for (let j = open + 1; j < close - 1; j++) {
    if (!mask[j]) continue;
    const c = text[j] as string;
    if (OPEN[c]) depth++;
    else if (CLOSE[c]) depth--;
    else if (c === ',' && depth === 0) {
      out.push([start, j]);
      start = j + 1;
    }
  }
  out.push([start, close - 1]);
  // Trim each span to its text, and drop a trailing empty one (a trailing comma).
  const spans = out.map(([a, b]): [number, number] => {
    while (a < b && /\s/.test(text[a] as string)) a++;
    while (b > a && /\s/.test(text[b - 1] as string)) b--;
    return [a, b];
  });
  if (spans.length > 0 && spans[spans.length - 1]?.[0] === spans[spans.length - 1]?.[1]) spans.pop();
  return spans;
}

/** Words that take brackets but are not calls, when nothing comes before them. */
const KEYWORDS = new Set([
  'if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'def', 'fn', 'func', 'elif', 'and', 'or', 'not', 'in', 'is',
  'typeof', 'sizeof', 'await', 'yield', 'match', 'with', 'assert', 'super', 'this', 'self', 'throw', 'raise', 'else',
  'do', 'try', 'case', 'when', 'lambda', 'async', 'loop', 'unsafe', 'defer', 'go', 'select', 'synchronized', 'import', 'from',
  'require', 'print', 'type', 'invariant', 'void', 'delete', 'let', 'var', 'const', 'mut', 'ref', 'impl', 'where', 'as',
  'pub', 'static', 'move', 'dyn', 'extends', 'implements', 'instanceof', 'satisfies', 'keyof',
]);

/** Order doesn't matter to these, so their arguments swapped is no bug. */
const SYMMETRIC = new Set(['min', 'max', 'equals', 'isEqual', 'deepEqual', 'equal', 'eq', 'ne', 'hypot', 'gcd', 'lcm', 'union', 'intersection', 'intersect', 'isdisjoint', 'is_disjoint', 'Equal', 'DeepEqual']);

/** Built-ins that are never a call into other code. */
const BUILTINS: Partial<Record<Lang, Set<string>>> = {
  go: new Set(['new', 'len', 'cap', 'make', 'panic', 'recover', 'print', 'println', 'delete', 'append', 'min', 'max', 'clear']),
  python: new Set(['len', 'str', 'int', 'float', 'bool', 'list', 'dict', 'set', 'tuple', 'repr', 'isinstance', 'issubclass', 'hasattr', 'getattr', 'id', 'range', 'iter', 'next', 'super', 'cast']),
  typescript: new Set(['String', 'Number', 'Boolean', 'Array', 'Object', 'Symbol', 'BigInt', 'parseInt', 'parseFloat']),
};

/** Logging and printing: leaving one out is rarely a bug a test should catch. */
const LOGGING = /(?:^|[.:])(?:console|logger|logging|log|LOG|LOGGER|Logger|slog|tracing)\s*(?:\.|::)|\bSystem\.(?:out|err)\.|^(?:debug|info|warn|warning|error|trace|fatal|Printf|Println|Print|Fprintf|Fprintln|Errorf|Debugf|Infof|Warnf|Logf|eprintln|println|printf|print)$/;

/** True when the file defines this name itself: a call to it stays inside the file. */
export function definedHere(text: string, name: string, defs: Set<string> = new Set()): boolean {
  if (defs.has(name)) return true;
  const n = name.replace(/[$]/g, '\\$');
  return [
    new RegExp(`\\b(?:function\\*?|def|fn|func|class|struct|enum|interface|trait|type)\\s+${n}\\b`),
    new RegExp(`\\bfunc\\s*\\([^)\\n]*\\)\\s*${n}\\s*[[(]`),
    new RegExp(`\\b${n}\\s*(?::[^=\\n]+)?=\\s*(?:async\\b\\s*)?(?:function\\b|\\([^)\\n]*\\)\\s*(?::[^=\\n]+)?=>|[\\w$]+\\s*=>)`),
  ].some((p) => p.test(text));
}

/** One call in the text: where its name and brackets are and what is called. */
interface Call {
  /** Where the whole call expression starts, receiver included. */
  start: number;
  nameStart: number;
  open: number;
  /** Just past the closing bracket. */
  close: number;
  name: string;
  callee: string;
}

function lineOf(starts: number[], at: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if ((starts[mid] as number) <= at) lo = mid;
    else hi = mid - 1;
  }
  return lo + 1;
}

function lineStarts(text: string): number[] {
  const out = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') out.push(i + 1);
  return out;
}

/** Where the called name ends, for the bracket at p: past spaces and a Rust turbofish (name::<T>(); -1 when it isn't a name. */
function nameEnd(text: string, p: number, lang: Lang): number {
  let j = p - 1;
  while (j >= 0 && (text[j] === ' ' || text[j] === '\t')) j--;
  if (lang !== 'rust' || text[j] !== '>' || text[j - 1] === '-') return j + 1;
  let depth = 0;
  for (; j >= 0; j--) {
    if (text[j] === '>') depth++;
    else if (text[j] === '<' && --depth === 0) break;
  }
  return text.slice(j - 2, j) === '::' ? j - 2 : -1;
}

function back(text: string, q: number): number {
  while (q >= 0 && /\s/.test(text[q] as string)) q--;
  return q;
}

/** Index of the receiver's separator (. ?. ::) ending at q, or -1. */
function separatorAt(text: string, q: number): number {
  if (text[q] === '.' && text[q - 1] !== '.') return text[q - 1] === '?' ? q - 1 : q;
  if (text[q] === ':' && text[q - 1] === ':') return q - 1;
  return -1;
}

/** Start of one receiver part ending at q (bracket groups, then a name); -1 when it can't be read. */
function partStart(text: string, mask: Uint8Array, q: number): { from: number; word: string } | undefined {
  let from = q + 1;
  // One or more bracket groups: f(x)[0].g(, a[i][j].g(
  while (q >= 0 && mask[q] && (text[q] === ')' || text[q] === ']')) {
    const o = opening(text, mask, q);
    if (o === -1) return undefined;
    from = o;
    q = o - 1;
  }
  // An identifier right before (no space): the receiver's own name, or the call it comes from.
  let w = q;
  while (w >= 0 && /[\w$]/.test(text[w] as string)) w--;
  const word = text.slice(w + 1, q + 1);
  if (word !== '' && !KEYWORDS.has(word) && !/^\d/.test(word)) from = w + 1;
  return { from, word };
}

/** Walks back over the receiver: a.b.c(, a?.b(, a::b(, f(x).g(, a[i].g(, [x].g( */
function receiverStart(text: string, mask: Uint8Array, nameStart: number): number {
  let start = nameStart;
  for (;;) {
    let q = back(text, start - 1);
    if (!mask[q]) return start;
    const sep = separatorAt(text, q);
    if (sep === -1) return start;
    q = back(text, sep - 1);
    if (!mask[q]) return start;
    const part = partStart(text, mask, q);
    if (!part || part.from >= start) return start;
    start = part.from;
    if (part.word === '' || KEYWORDS.has(part.word)) return start;
  }
}

/** A definition (def f(, fn f(, function f(, class A(), a decorator or annotation (@f(), or a Go method. */
function definesHere(text: string, start: number, bare: boolean, lang: Lang): boolean {
  const before = text.slice(Math.max(0, start - 40), start);
  if (/(?:\b(?:function\*?|def|fn|func|class|struct|enum|interface|trait|type|new)\s+|@)$/.test(before)) return true;
  return lang === 'go' && bare && /\bfunc\s*\([^()]*\)\s*$/.test(before);
}

/** TypeScript and Java: name(params) { ... }, with a return type or throws, defines a method. */
function methodHeader(text: string, close: number, lang: Lang): boolean {
  return (lang === 'typescript' || lang === 'java') && /^\s*(?::[^{;=\n]+)?(?:throws[^{;]+)?\{/.test(text.slice(close, close + 200));
}

/** Every call in the text, and the names the text defines with a bracket after them (TypeScript and Java methods). */
export function calls(text: string, mask: Uint8Array, lang: Lang): { calls: Call[]; defs: Set<string> } {
  const out: Call[] = [];
  const defs = new Set<string>();
  for (let p = 0; p < text.length; p++) {
    if (text[p] !== '(' || !mask[p]) continue;
    const end = nameEnd(text, p, lang);
    if (end <= 0) continue;
    let j = end - 1;
    while (j >= 0 && /[\w$]/.test(text[j] as string)) j--;
    const nameStart = j + 1;
    const name = text.slice(nameStart, end);
    const close = /^[A-Za-z_$][\w$]*$/.test(name) ? closing(text, mask, p) : -1;
    if (close === -1) continue;
    const start = receiverStart(text, mask, nameStart);
    const bare = start === nameStart;
    if (bare && (KEYWORDS.has(name) || BUILTINS[lang]?.has(name))) continue;
    if (definesHere(text, start, bare, lang)) continue;
    if (bare && methodHeader(text, close, lang)) {
      defs.add(name);
      continue;
    }
    out.push({ start, nameStart, open: p, close, name, callee: calleeText(text, mask, start, end) });
  }
  return { calls: out, defs };
}

/** The called name and its receiver, with any bracketed arguments on the way shortened to (...). */
function calleeText(text: string, mask: Uint8Array, start: number, end: number): string {
  let out = '';
  for (let i = start; i < end; i++) {
    const c = text[i] as string;
    if ((c === '(' || c === '[') && mask[i]) {
      const e = closing(text, mask, i);
      if (e === -1 || e > end) return text.slice(start, end).replace(/\s+/g, '');
      out += c === '(' ? '(...)' : '[...]';
      i = e - 1;
    } else if (!/\s/.test(c)) out += c;
  }
  return out;
}

/** Calls into other code: not defined in this file, not logging, not a Rust or Go constructor. */
function crossing(text: string, c: Call, lang: Lang, defs: Set<string>): boolean {
  if (LOGGING.test(c.callee) || LOGGING.test(c.name)) return false;
  if (/^[A-Z]/.test(c.name) && (lang === 'rust' || lang === 'go') && c.callee === c.name) return false;
  return !definedHere(text, c.name, defs);
}

const STATEMENT_END: Record<Lang, RegExp> = {
  typescript: /^[ \t]*;?[ \t]*(?:\/\/[^\n]*)?(?:\n|$)/,
  java: /^[ \t]*;[ \t]*(?:\/\/[^\n]*)?(?:\n|$)/,
  go: /^[ \t]*;?[ \t]*(?:\/\/[^\n]*)?(?:\n|$)/,
  rust: /^(?:[ \t]*(?:\?|\.await))*[ \t]*;[ \t]*(?:\/\/[^\n]*)?(?:\n|$)/,
  python: /^[ \t]*(?:#[^\n]*)?(?:\n|$)/,
};

/** A rough kind for an argument, so a swap only trades values that could stand in for each other. */
export function kindOf(arg: string): string {
  if (/^(?:[rbfuRBFU]{0,2}["'`]|@?")/.test(arg)) return 'text';
  if (/^-?(?:\d|\.\d)/.test(arg)) return 'number';
  if (/^\/[^/*]/.test(arg)) return 'regex';
  if (/^(?:true|false|True|False)$/.test(arg)) return 'bool';
  if (/^(?:null|None|nil|undefined)$/.test(arg)) return 'none';
  if (/^\[/.test(arg)) return 'list';
  if (/^\{/.test(arg)) return 'object';
  return 'value';
}

function short(s: string, max = 80): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max)}...` : one;
}

interface Site {
  text: string;
  mask: Uint8Array;
  lang: Lang;
  starts: number[];
  want: Set<number>;
}

type Base = Pick<CallEdit, 'file' | 'line' | 'endLine' | 'col' | 'callee'>;

/** Left out: the call is a statement of its own, and not the inner part of a chain. */
function dropEdit(s: Site, c: Call, base: Base, inner: boolean): CallEdit | undefined {
  const { text, lang, starts } = s;
  const head = text.slice(starts[lineOf(starts, c.start) - 1], c.start);
  const tail = STATEMENT_END[lang].exec(text.slice(c.close));
  if (!s.want.has(base.line) || inner || !tail || !/^[ \t]*(?:await[ \t]+)?$/.test(head)) return undefined;
  const next = /^\s*(\S\S?)/.exec(text.slice(c.close + tail[0].length))?.[1] ?? '';
  if (next.startsWith('.') || next.startsWith('?.')) return undefined;
  const from = c.start - head.length;
  const to = c.close + tail[0].length - (tail[0].endsWith('\n') ? 1 : 0);
  const indent = /^[ \t]*/.exec(head)?.[0] ?? '';
  return { ...base, mutator: CALL_DROPPED, from, to, text: lang === 'python' ? `${indent}pass` : '', shown: `call left out: ${short(text.slice(c.start, c.close))}` };
}

/** A plain value that could be swapped: not a spread, a lambda, a keyword argument or a comment. */
function plain(arg: string, lang: Lang): boolean {
  if (arg === '' || /^(?:\.\.\.|\*|\{|\||func\b|lambda\b|async\b|function\b|\/\/|\/\*|#)/.test(arg) || /=>|->/.test(arg)) return false;
  if (lang === 'python' && /^[A-Za-z_]\w*\s*=(?!=)/.test(arg)) return false;
  return !(lang === 'typescript' && /^[\w$]+\s*:/.test(arg));
}

/** Swapped: the first two arguments, when they are plain values of one kind that differ. */
function swapEdit(s: Site, c: Call, base: Base): CallEdit | undefined {
  const { text, lang } = s;
  const args = argSpans(text, s.mask, c.open, c.close);
  if (args.length < 2 || SYMMETRIC.has(c.name)) return undefined;
  const [a, b] = args as [[number, number], [number, number]];
  const x = text.slice(a[0], a[1]);
  const y = text.slice(b[0], b[1]);
  const kind = kindOf(x);
  // In a typed language a swap of two values almost never builds unless both are literals of one kind.
  const typed = lang === 'java' || lang === 'go' || lang === 'rust';
  if (x === y || !plain(x, lang) || !plain(y, lang) || kind !== kindOf(y) || (typed && kind === 'value')) return undefined;
  const swapped = `${y}${text.slice(a[1], b[0])}${x}`;
  const more = args.length > 2 ? ', ...' : '';
  return { ...base, mutator: ARGUMENTS_SWAPPED, from: a[0], to: b[1], text: swapped, shown: `arguments swapped: ${short(`${text.slice(c.start, c.open)}(${swapped}${more})`)}` };
}

/** Not awaited: the await before the call goes (but not a TypeScript return await, which changes nothing). */
function awaitEdit(s: Site, c: Call, base: Base): CallEdit | undefined {
  const { text, lang } = s;
  if (lang !== 'typescript' && lang !== 'python') return undefined;
  const pre = /(?:^|[^\w$.])(await)[ \t]+$/.exec(text.slice(Math.max(0, c.start - 20), c.start));
  if (!pre) return undefined;
  const from = c.start - (pre[0].length - pre[0].indexOf('await'));
  const returned = /\breturn[ \t]+$/.test(text.slice(Math.max(0, from - 10), from));
  if ((returned && lang === 'typescript') || !s.want.has(lineOf(s.starts, from))) return undefined;
  return { ...base, mutator: AWAIT_DROPPED, from, to: c.start, text: '', shown: `no longer awaited: ${short(text.slice(c.start, c.close))}` };
}

/**
 * The planted bugs for one file: each call into other code on a changed line, left out when
 * it is a statement of its own, with its first two arguments swapped, and, where it is
 * awaited, no longer awaited.
 */
export function callEdits(file: string, text: string, lang: Lang, changed: number[]): CallEdit[] {
  const s: Site = { text, mask: codeMask(text, lang), lang, starts: lineStarts(text), want: new Set(changed) };
  const out: CallEdit[] = [];
  const { calls: all, defs } = calls(text, s.mask, lang);
  // A call that is the receiver of another (a(x).b(y)) is only dropped as part of the outer one.
  const inner = new Set(all.filter((c) => all.some((d) => d !== c && d.start === c.start && d.close > c.close)));
  for (const c of all) {
    const line = lineOf(s.starts, c.nameStart);
    const endLine = lineOf(s.starts, c.close - 1);
    const touched = [...Array(endLine - line + 1).keys()].some((d) => s.want.has(line + d));
    if (!touched || !crossing(text, c, lang, defs)) continue;
    const col = c.nameStart - (s.starts[line - 1] as number) + 1;
    const base: Base = { file, line, ...(endLine > line ? { endLine } : {}), col, callee: c.callee };
    for (const e of [dropEdit(s, c, base, inner.has(c)), swapEdit(s, c, base), awaitEdit(s, c, base)]) if (e) out.push(e);
  }
  return out;
}

export function callId(e: Pick<CallEdit, 'mutator' | 'file' | 'line' | 'col'>): string {
  return `call:${e.mutator}:${e.file}:${e.line}:${e.col}`;
}

export function callMutant(e: CallEdit, status: MutantStatus): Mutant {
  return { id: callId(e), file: e.file, line: e.line, ...(e.endLine ? { endLine: e.endLine } : {}), mutator: e.mutator, replacement: e.shown, status };
}

/** The mutation tool already leaves calls out on these lines (PIT does for void methods). */
function toolDrops(tool: Mutant[]): Set<string> {
  return new Set(tool.filter((m) => /VoidMethodCall|MethodCall|RemoveCall|CallDrop/i.test(m.mutator)).map((m) => `${m.file}:${m.line}`));
}

export interface CallOptions {
  changed: ChangedLines;
  /** The most calls to plant; the rest are not run. */
  limit: number;
  /** How long the suite took on the unchanged code, to bound a run that hangs. */
  suiteMs?: number;
  /** The mutation tool's own mutants, so a call it already left out isn't left out twice. */
  tool?: Mutant[];
}

/** Every planted call bug for the changed source files, in file and line order, at most limit. */
export function plannedEdits(adapter: Adapter, root: string, opts: Pick<CallOptions, 'changed' | 'tool'>): CallEdit[] {
  const skip = toolDrops(opts.tool ?? []);
  const out: CallEdit[] = [];
  for (const [file, lines] of opts.changed) {
    if (!adapter.owns(file) || adapter.isTestFile(file)) continue;
    let text: string;
    try {
      text = readFileSync(join(root, file), 'utf8');
    } catch {
      continue;
    }
    for (const e of callEdits(file, text, adapter.lang, lines)) {
      if (e.mutator === CALL_DROPPED && skip.has(`${file}:${e.line}`)) continue;
      out.push(e);
    }
  }
  // Left-out calls and awaits first: they always build. Swaps last.
  const rank = (e: CallEdit): number => (e.mutator === ARGUMENTS_SWAPPED ? 1 : 0);
  return out.map((e, i) => ({ e, i })).sort((a, b) => rank(a.e) - rank(b.e) || a.i - b.i).map(({ e }) => e);
}

/** Plants each call bug in turn, runs the tests, and puts the file back. */
export async function callMutants(adapter: Adapter, ctx: AdapterContext, opts: CallOptions): Promise<Mutant[]> {
  const edits = plannedEdits(adapter, ctx.root, opts);
  if (edits.length === 0) return [];
  const base: Cmd = undoCommand(adapter, ctx);
  const limit = opts.suiteMs ? Math.min(ctx.timeoutMs, Math.max(60_000, opts.suiteMs * 5)) : ctx.timeoutMs;
  const cmd: Cmd = { ...base, timeoutMs: limit };
  const out: Mutant[] = [];
  for (const e of edits.slice(0, opts.limit)) {
    const path = join(ctx.root, e.file);
    const text = readFileSync(path, 'utf8');
    const kept = keep(ctx.root, [e.file]);
    let status: MutantStatus;
    try {
      writeFileSync(path, text.slice(0, e.from) + e.text + text.slice(e.to));
      status = judge(adapter, await exec(cmd));
    } finally {
      kept.restore();
    }
    ctx.log(`${e.mutator} at ${e.file}:${e.line} (${e.callee}): ${status === 'killed' ? 'caught' : status}`);
    out.push(callMutant(e, status));
  }
  if (edits.length > opts.limit) ctx.log(`calls at a boundary: stopped at the limit of ${opts.limit} of ${edits.length}`);
  return out;
}
