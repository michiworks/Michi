import fs from 'node:fs';
import path from 'node:path';
import { log } from './logger';

/**
 * Why this backend could not start, in its data directory, for the launcher that
 * forked it (electron/main.ts reads it when its child exits before answering).
 * The record names this process, so a launcher never shows another boot's error.
 */
function startupErrorFile(dataDir: string): string {
  return path.join(dataDir, 'startup-error.json');
}

/** Before the process dies of `error`: written synchronously, so the exit cannot lose it. */
export function recordBootFailure(dataDir: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  const rawCode = (error as { code?: unknown } | null)?.code;
  const code = typeof rawCode === 'string' ? rawCode : null;
  log.errorNow('boot', 'backend cannot start', { code, error: message });
  try {
    const record = { code, message, pid: process.pid, at: Date.now() };
    fs.writeFileSync(startupErrorFile(dataDir), `${JSON.stringify(record)}\n`, { mode: 0o600 });
  } catch { /* backend.log and stderr still have it */ }
}

/** Once boot is past the step that can fail, an earlier record is stale. */
export function clearBootFailure(dataDir: string): void {
  try {
    fs.rmSync(startupErrorFile(dataDir), { force: true });
  } catch { /* nothing to clear */ }
}
