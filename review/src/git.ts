/**
 * git for the review sources: execFile only (no shell), cwd pinned to the workspace, a deadline and an
 * output cap per command. Commands that would run something the repository configures are switched off:
 * external diff drivers and textconv (--no-ext-diff, --no-textconv on every diff), the fsmonitor hook,
 * and filters on hash-object (--no-filters at the call sites). Pathspecs are literal. Optional locks
 * stay off, so reading never takes the index lock from an agent that is writing.
 */

import { execFile } from 'node:child_process';

export interface GitResult {
  stdout: string;
  /** 0 on success; git's exit code otherwise (-1 when it did not run). */
  code: number;
  /** stdout reached the output cap and was cut there. */
  capped: boolean;
}

export interface GitOptions {
  maxBytes?: number;
  timeoutMs?: number;
  /** Written to stdin (hash-object --stdin-paths). */
  input?: string;
}

export type GitRunner = (cwd: string, args: readonly string[], options?: GitOptions) => Promise<GitResult>;

const DEFAULT_MAX_BYTES = 8 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;
// Pathspecs are literal: a file named `*.ts` or `:(top)x` names that file and nothing else.
const HARDENING = ['-c', 'core.fsmonitor=false', '-c', 'core.quotepath=off', '--no-pager', '--literal-pathspecs'];

/** A runner whose git sees `baseEnv` (the host's environment) with the locks, prompts and locale above. */
export function createGitRunner(baseEnv: Readonly<Record<string, string | undefined>>): GitRunner {
  return (cwd, args, options = {}) => new Promise((resolve) => {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const child = execFile('git', [...HARDENING, ...args], {
    cwd,
    timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    maxBuffer: maxBytes,
    encoding: 'utf8',
    env: { ...baseEnv, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
    windowsHide: true,
  }, (error, stdout) => {
    if (!error) {
      resolve({ stdout, code: 0, capped: false });
      return;
    }
    const failure = error as NodeJS.ErrnoException & { code?: number | string };
    if (failure.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      resolve({ stdout: typeof stdout === 'string' ? stdout : '', code: 0, capped: true });
      return;
    }
    resolve({ stdout: typeof stdout === 'string' ? stdout : '', code: typeof failure.code === 'number' ? failure.code : -1, capped: false });
  });
  if (options.input !== undefined) child.stdin?.end(options.input);
  });
}
