// Shared shapes. Every module talks in these, so adapters, the harness and the
// report agree on what a change, a test run and a mutant are.

/** What kind of tests the agent writes: unit tests, or integration tests through a real boundary. */
export type Kind = 'unit' | 'integration';

export type Lang = 'typescript' | 'python' | 'java' | 'go' | 'rust';

/** Lines added or changed in each source file, 1-based, in the head version. */
export type ChangedLines = Map<string, number[]>;

/** A command to run, never through a shell: argv[0] is the program. */
export interface Cmd {
  argv: string[];
  cwd: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  /** Characters of stdout and of stderr to keep (the end is kept); 4 MiB when left out. */
  maxOutput?: number;
}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  ms: number;
}

/** unsteady: the result changed when the mutant was run again, so it is left out of the score. */
export type MutantStatus = 'killed' | 'survived' | 'no_coverage' | 'timeout' | 'error' | 'unsteady';

/** One mutation the tool applied to a changed line, and what the tests did about it. */
export interface Mutant {
  /** Stable across runs on the same source: file, line, column or index, mutator. */
  id: string;
  file: string;
  line: number;
  /** Last line the mutant spans, when it spans more than one (an object literal, a block). */
  endLine?: number;
  mutator: string;
  /** What the mutated code looks like, when the tool reports it. */
  replacement?: string;
  status: MutantStatus;
  /** A change undone that the new tests need just to build: they fail to compile without it. */
  neededToBuild?: boolean;
  /** Runs only while the module loads. Some tools can't judge these, so a survivor may be a false one. */
  atLoad?: boolean;
  /** For an unsteady mutant: its result on the first run. */
  was?: MutantStatus;
}

export interface MutationRun {
  tool: string;
  ms: number;
  mutants: Mutant[];
}

export interface TestRun {
  passed: boolean;
  ms: number;
  /** The last lines of output, for the report when a run fails. */
  tail: string;
}

/** A tool the adapter needs, and how to install it when it is missing. */
export interface ToolCheck {
  name: string;
  present: boolean;
  install: string;
}

export interface AdapterContext {
  root: string;
  /** Hard limit for one tool invocation. */
  timeoutMs: number;
  /**
   * Commands the user set in the config, by purpose. `test` replaces the runner
   * (files are appended); `suite` replaces only the full-suite run.
   */
  overrides: { test?: string[]; suite?: string[]; mutate?: string[] };
  /** The change's source files in this language, repo-relative, when known: lets an adapter run only the parts of a monorepo they touch. */
  changed?: string[];
  log: (msg: string) => void;
}

/**
 * One per language. An adapter knows how the language names its tests, how to
 * run them, and how to run the language's standard mutation tool on changed lines only.
 */
export interface Adapter {
  readonly lang: Lang;
  /** The mutation tool's name, as the report shows it. */
  readonly mutationTool: string;
  /** True for a source file of this language (tests included). */
  owns(file: string): boolean;
  /** True for a test file: never mutated, and the only kind of file the agent may add. */
  isTestFile(file: string): boolean;
  /** True when the project at root is built the way this adapter expects. */
  detect(root: string): boolean;
  /** Where new tests go and how they are named, written for the agent. */
  testGuide(root: string, sources: string[]): string;
  /** The project's full test suite, or only the given test files. */
  testCommand(ctx: AdapterContext, files?: string[]): Cmd;
  /** Mutation testing on the changed lines, with the tests currently in the tree. */
  mutate(ctx: AdapterContext, changed: ChangedLines): Promise<MutationRun>;
  /** Tools this adapter needs on PATH. */
  tools(ctx: AdapterContext): Promise<ToolCheck[]>;
  /**
   * When a failed run never got as far as the tests (the build tool refused the command itself),
   * the tool's own error line. Such a run says nothing about the tests, so verify stops instead
   * of dropping them as failing.
   */
  commandError?(r: ExecResult): string | undefined;
  /** True when a failed run never got past building: the code didn't compile, so no test judged it. */
  buildError?(r: ExecResult): boolean;
  /**
   * For a passing run of chosen test files: why it proves nothing because none of their tests ran
   * (Surefire runs no test from a class it can't find), or undefined. Such a run counts as failing.
   */
  noTestsRan?(r: ExecResult): string | undefined;
  /**
   * Removes what the build made from test files that were taken out of the tree, when the test
   * runner would otherwise still find it (Maven runs compiled classes left in target/test-classes).
   */
  forget?(root: string, files: string[]): void;
  /**
   * Before the existing tests run: removes what the build left from test files that are no longer
   * in the tree, made outside Catchwright (a test deleted or renamed). Returns what it removed.
   */
  tidy?(root: string, files: string[]): string[];
  /**
   * The whole project compiles before any test runs (Go, Rust, Java), so an undone change that
   * builds on the old tests and not with the new ones shows the new tests need the change.
   * Where modules load as tests import them (Python, TypeScript), a failed load can come from
   * a half-undone change in a module the old tests never loaded, so it isn't a catch.
   */
  compilesFirst?: boolean;
  /** Why a project of a kind this adapter doesn't support is skipped (a Gradle build), or undefined. */
  notDetected?(root: string): string | undefined;
  /** The command that judges an undone change, when it differs from the suite (Rust adds doctests). */
  undoCommand?(ctx: AdapterContext): Cmd;
  /** True when two versions of a file run the same (a TypeScript change to types only). */
  sameRuntime?(root: string, file: string, before: string, after: string): boolean;
}

/** An agent's claim that a surviving mutant changes no behaviour, so no test can catch it. */
export interface Equivalent {
  mutant: string;
  why: string;
}
