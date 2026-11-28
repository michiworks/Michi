import { lstat } from 'node:fs/promises';
import { AGENT_RUN_TERMINAL_STATUSES, MAX_RUN_TTL_MS, MIN_RUN_TTL_MS, type AgentRunDtoV1 } from 'michi-shared';
import type { AgentRunChangesRequestV1, AgentRunChangesV1 } from '../../services/agentRunActions';
import { log } from '../../services/logger';
import { isTerminalRunStatus } from './agentRunStateMachine';
import { ExecutionEnvironmentError } from './executionEnvironment';
import type { AgentRunRepositoryPort, AgentRunResourceCleaner } from './ports';

export const DEFAULT_DELEGATED_RUN_TTL_MS = 14 * 24 * 60 * 60 * 1_000;
const INITIAL_RETRY_MS = 60_000;
const MAX_RETRY_MS = 60 * INITIAL_RETRY_MS;
const PENDING_CHANGES_RECHECK_MS = 60 * 60_000;

interface RunChangesPort {
  changes(ownerUserId: string, runId: string, request: AgentRunChangesRequestV1): Promise<Pick<AgentRunChangesV1, 'status' | 'files'>>;
}

export function deriveRunExpiresAt(input: {
  now: number;
  invocationMode: 'delegated' | 'manual';
  requestedTtlMs: number | null;
  definitionDefaultTtlMs: number | null;
  platformMaxTtlMs: number;
}): number | null {
  const ceiling = Math.min(input.platformMaxTtlMs, MAX_RUN_TTL_MS);
  const baseline = input.definitionDefaultTtlMs;
  let ttl: number | null;
  if (input.invocationMode === 'manual') {
    ttl = input.requestedTtlMs ?? baseline;
  } else if (baseline === null) {
    ttl = input.requestedTtlMs ?? Math.min(DEFAULT_DELEGATED_RUN_TTL_MS, ceiling);
  } else {
    ttl = input.requestedTtlMs === null ? baseline : Math.min(baseline, input.requestedTtlMs);
  }
  if (ttl === null) return null;
  if (!Number.isSafeInteger(ttl) || ttl < MIN_RUN_TTL_MS || ttl > ceiling) throw new Error('Run TTL exceeds retention policy');
  return input.now + ttl;
}

export class AgentRunRetention {
  private readonly retries = new Map<string, { delayMs: number; retryAt: number }>();
  private readonly scanCursors = new Map<string, string | null>();
  private readonly activePasses = new Map<string, Promise<string[]>>();

  constructor(private readonly repository: AgentRunRepositoryPort, private readonly cleaner: AgentRunResourceCleaner,
    private readonly actions: RunChangesPort) {}

  private async canCleanWorktree(run: AgentRunDtoV1): Promise<boolean> {
    try {
      const { status, files } = await this.actions.changes(run.ownerUserId, run.id, { version: 1, workspaceId: run.workspaceId });
      return status === 'applied' || status === 'discarded' || files.length === 0;
    } catch (error) {
      if (error instanceof ExecutionEnvironmentError && error.code === 'worktree_missing') {
        const absent = await lstat(run.executionEnvironment.cwd).then(() => false, (err: NodeJS.ErrnoException) => err.code === 'ENOENT');
        if (absent) return true;
      }
      throw error;
    }
  }

  cleanupExpired(ownerUserId: string, workspaceId: string, now: number, limit = 100): Promise<string[]> {
    const scope = JSON.stringify([ownerUserId, workspaceId]);
    const active = this.activePasses.get(scope);
    if (active) return active;
    const pass = this.cleanupPage(scope, ownerUserId, workspaceId, now, Math.max(1, Math.min(limit, 100)))
      .finally(() => this.activePasses.delete(scope));
    this.activePasses.set(scope, pass);
    return pass;
  }

  private async cleanupPage(scope: string, ownerUserId: string, workspaceId: string, now: number, pageSize: number): Promise<string[]> {
    const cursor = this.scanCursors.get(scope);
    // A full page of retained worktrees or failed cleanups can stay at the front of the TTL query.
    // In that case visit one page of terminal Runs by id each pass until the workspace has been covered.
    const candidates = cursor === undefined
      ? this.repository.listTtlCandidates(ownerUserId, workspaceId, now, pageSize)
      : this.repository.listRuns(ownerUserId, { version: 1, workspaceId, statuses: [...AGENT_RUN_TERMINAL_STATUSES],
        includeArchived: true, cursor, limit: pageSize });
    const removed: string[] = [];
    for (const run of candidates) {
      if (!isTerminalRunStatus(run.status) || run.expiresAt == null || run.expiresAt > now) continue;
      // A pending wake renders the Run's result when it is delivered, however long after its TTL.
      if (this.repository.runHeldByPendingWake?.(run.id)) continue;
      const retry = this.retries.get(run.id);
      if (retry && now < retry.retryAt) continue;
      try {
        if (run.executionEnvironment.kind === 'git_worktree' && !await this.canCleanWorktree(run)) {
          this.retries.set(run.id, { delayMs: 0, retryAt: now + PENDING_CHANGES_RECHECK_MS });
          continue;
        }
        await this.cleaner.cleanup(run.id);
        this.repository.archiveRun(ownerUserId, run.id, now);
        if (this.repository.deleteRun(ownerUserId, run.id)) removed.push(run.id);
        this.retries.delete(run.id);
      } catch (error) {
        const delayMs = retry?.delayMs ? Math.min(2 * retry.delayMs, MAX_RETRY_MS) : INITIAL_RETRY_MS;
        const retryAt = now + delayMs;
        this.retries.set(run.id, { delayMs, retryAt });
        log.warn('chat', 'Agent Run retention cleanup failed', {
          runId: run.id, retryAt, error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    if (candidates.length === pageSize && (cursor !== undefined || removed.length === 0)) {
      this.scanCursors.set(scope, cursor === undefined ? null : candidates[candidates.length - 1].id);
    } else this.scanCursors.delete(scope);
    return removed;
  }
}
