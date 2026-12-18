// Runs programs without a shell, with a hard timeout, and keeps their output.
import { spawn, type ChildProcess } from 'node:child_process';
import { isStopping, onStopChildren } from './guard.js';
import type { Cmd, ExecResult } from './types.js';

const MAX_OUTPUT = 4 * 1024 * 1024;

/** Keeps the last `max` characters of a stream, so a chatty tool can't exhaust memory. */
class Tail {
  private text = '';
  constructor(private readonly max: number) {}
  push(chunk: string): void {
    this.text += chunk;
    if (this.text.length > this.max) this.text = this.text.slice(this.text.length - this.max);
  }
  toString(): string {
    return this.text;
  }
}

/** Programs running now, so a stop can end them before files are put back. */
const running = new Set<ChildProcess>();

/** Asks every running program to stop, then kills what is left after graceMs. */
export async function stopRunning(graceMs: number): Promise<void> {
  const kids = [...running];
  if (kids.length === 0) return;
  const closed = kids.map((c) => new Promise<void>((done) => (c.exitCode !== null || c.signalCode !== null ? done() : c.once('close', () => done()))));
  for (const c of kids) signalTree(c.pid, 'SIGTERM');
  await Promise.race([Promise.all(closed), new Promise((r) => setTimeout(r, graceMs))]);
  for (const c of kids) signalTree(c.pid, 'SIGKILL');
}

onStopChildren(stopRunning);

export function exec(cmd: Cmd): Promise<ExecResult> {
  // While a stop puts files back, the run must not start another tool that would change them again.
  if (isStopping()) return new Promise<ExecResult>(() => undefined);
  const started = Date.now();
  const [program, ...args] = cmd.argv;
  if (!program) return Promise.reject(new Error('exec: empty command'));
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      cwd: cmd.cwd,
      env: { ...process.env, ...cmd.env },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    running.add(child);
    const out = new Tail(cmd.maxOutput ?? MAX_OUTPUT);
    const err = new Tail(cmd.maxOutput ?? MAX_OUTPUT);
    let timedOut = false;
    const timer = cmd.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          killTree(child.pid);
        }, cmd.timeoutMs)
      : undefined;
    child.stdout.setEncoding('utf8').on('data', (d: string) => out.push(d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => err.push(d));
    child.on('error', (e) => {
      running.delete(child);
      if (timer) clearTimeout(timer);
      // Stopped by a signal: the run is ending, so its caller must not read this as a result.
      if (isStopping()) return;
      reject(e);
    });
    child.on('close', (code) => {
      running.delete(child);
      if (timer) clearTimeout(timer);
      if (isStopping()) return;
      resolve({ code: code ?? 1, stdout: out.toString(), stderr: err.toString(), timedOut, ms: Date.now() - started });
    });
  });
}

/** Stops the process and anything it started (test runners spawn workers). */
function killTree(pid: number | undefined): void {
  signalTree(pid, 'SIGKILL');
}

function signalTree(pid: number | undefined, sig: NodeJS.Signals): void {
  if (pid === undefined) return;
  try {
    process.kill(process.platform === 'win32' ? pid : -pid, sig);
  } catch {
    // Already gone.
  }
}

/** True when `program` can be found on PATH. */
export async function onPath(program: string): Promise<boolean> {
  try {
    // A timeout still means the program started: a JVM on a busy machine can take that long.
    await exec({ argv: [program, '--version'], cwd: process.cwd(), timeoutMs: 20_000 });
    return true;
  } catch {
    return false;
  }
}

/** Lines every JVM prints when proxy or memory options are set; they hide the real error. */
const NOISE = /^Picked up (?:JAVA_TOOL_OPTIONS|_JAVA_OPTIONS|JDK_JAVA_OPTIONS):/;

/** The last `n` lines of a run's output, for a report. */
export function tailLines(r: ExecResult, n = 30): string {
  const lines = `${r.stdout}\n${r.stderr}`
    .trimEnd()
    .split('\n')
    .filter((l) => !NOISE.test(l));
  return lines.slice(-n).join('\n');
}
