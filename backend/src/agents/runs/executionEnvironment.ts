import { createHash } from 'node:crypto';
import path from 'node:path';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import type {
  AgentPermissionPolicyV1,
  ExecutionEnvironmentAccessV1,
  ExecutionEnvironmentRequestV1,
  ExecutionEnvironmentSnapshotV1,
  GitChangeSetRefV1,
  JsonValue,
  WorktreeBase,
} from 'michi-shared';
import { AgentPolicyCategory, AgentPolicyDecision, executionEnvironmentAccess, normalizeWritableFolder, readWritableFolders } from 'michi-shared';

import { isWithinRoot } from '../tools/pathSandbox';

export type ExecutionEnvironmentAccess = ExecutionEnvironmentAccessV1;

export interface ExecutionEnvironmentProvenanceV1 {
  version: 1;
  sourceRepositoryRoot: string | null;
  base?: WorktreeBase;
  baseRef?: string;
  baseCommit: string | null;
  stagedPatchHash: string | null;
  unstagedPatchHash: string | null;
  untrackedFiles: Array<{ path: string; sha256: string; size: number; mode: number }>;
  skippedSensitivePaths: string[];
}

export interface ExecutionEnvironmentLease {
  readonly leaseId: string;
  readonly ownerRunId: string;
  readonly access: ExecutionEnvironmentAccess;
  readonly snapshot: ExecutionEnvironmentSnapshotV1;
  readonly provenance: ExecutionEnvironmentProvenanceV1;
  bindRunId?(runId: string): void;
  buildChangeSet(): Promise<GitChangeSetRefV1 | null>;
  cleanup(requestingRunId: string): Promise<{ removed: boolean }>;
}

export interface PrepareExecutionEnvironmentInput {
  runId: string;
  workspaceId: string;
  workspaceCwd: string;
  request: ExecutionEnvironmentRequestV1;
  permissionPolicy: AgentPermissionPolicyV1;
}

export interface ExecutionEnvironmentProvider {
  prepare(input: PrepareExecutionEnvironmentInput): Promise<ExecutionEnvironmentLease>;
  /** Release an in-place lock when another coordinator settles the Run. */
  releaseInPlace?(runId: string): void;
  /** Collect from the persisted worktree when a different coordinator owns the Attempt. */
  buildChangeSet?(snapshot: ExecutionEnvironmentSnapshotV1): Promise<GitChangeSetRefV1 | null>;
}

export interface GitWorktreeEnvironmentPort {
  isGitRepository(cwd: string): Promise<boolean>;
  prepareWorktree(input: PrepareExecutionEnvironmentInput): Promise<ExecutionEnvironmentLease>;
  buildChangeSet(snapshot: ExecutionEnvironmentSnapshotV1): Promise<GitChangeSetRefV1>;
}

export class ExecutionEnvironmentError extends Error {
  constructor(
    public readonly code:
      | 'invalid_workspace'
      | 'permission_denied'
      | 'git_required'
      | 'base_ref_not_found'
      | 'unresolved_merge'
      | 'folder_busy'
      | 'path_escape'
      | 'symlink_escape'
      | 'snapshot_failed'
      | 'patch_failed'
      | 'lease_owner_mismatch'
      | 'cleanup_failed'
      | 'worktree_missing'
      | 'baseline_missing'
      | 'target_mismatch'
      | 'unsupported_change',
    message: string,
    public readonly details: JsonValue | undefined = undefined,
  ) {
    super(message);
    this.name = 'ExecutionEnvironmentError';
  }
}

function decision(policy: AgentPermissionPolicyV1, category: AgentPolicyCategory): AgentPolicyDecision | undefined {
  return policy.categories[category];
}

/** Whether the effective policy can mutate or execute against workspace files. */
export function policyNeedsFilesystemWrite(policy: AgentPermissionPolicyV1): boolean {
  const fileWrite = decision(policy, AgentPolicyCategory.FilesystemWrite);
  const shell = decision(policy, AgentPolicyCategory.ShellExec);
  if (fileWrite === AgentPolicyDecision.Allow || fileWrite === AgentPolicyDecision.Ask) return true;
  if (shell === AgentPolicyDecision.Allow || shell === AgentPolicyDecision.Ask) return true;
  return policy.preset === 'build'
    && fileWrite !== AgentPolicyDecision.Deny
    && shell !== AgentPolicyDecision.Deny;
}

/**
 * Whether a Run may only read: its environment is read-only, or its policy
 * denies filesystem writes (an effective policy names every category). Its
 * broker then holds it to the read-only rule (runtimeRunExecutor), and
 * Codex runs it in a read-only sandbox.
 */
export function runIsReadOnly(snapshot: ExecutionEnvironmentSnapshotV1, policy: AgentPermissionPolicyV1): boolean {
  return executionEnvironmentAccess(snapshot) === 'read_only'
    || decision(policy, AgentPolicyCategory.FilesystemWrite) === AgentPolicyDecision.Deny;
}

/**
 * Whether a Run writes in the workspace folder itself, not a worktree of its
 * own: its writable folders, or the whole folder (a Run that writes in a
 * workspace without Git, the user's decision of 2026-11-28). One such Run
 * holds a folder at a time, and it never writes a credential store or
 * Michi's data (its broker and Codex's sandbox, runtimeRunExecutor).
 */
export function runWritesInPlace(snapshot: ExecutionEnvironmentSnapshotV1): boolean {
  return snapshot.kind === 'shared_workspace' && executionEnvironmentAccess(snapshot) === 'read_write';
}

/** Resolve before creating anything, including the missing tail below the last existing directory. */
export async function writableFolderRoot(cwd: string, folder: string): Promise<string> {
  const normalized = normalizeWritableFolder(folder);
  if (!normalized.ok) throw new ExecutionEnvironmentError('path_escape', normalized.message);
  const target = path.join(cwd, normalized.folder);
  let cursor = target;
  for (;;) {
    try {
      await lstat(cursor);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || cursor === cwd) throw error;
      cursor = path.dirname(cursor);
      continue;
    }
    const ancestor = await realpath(cursor).catch(() => null);
    if (!ancestor || !isWithinRoot(ancestor, cwd)) {
      throw new ExecutionEnvironmentError('symlink_escape', `writable folder resolves outside the workspace: ${folder}`);
    }
    const root = path.join(ancestor, path.relative(cursor, target));
    if (root === cwd) throw new ExecutionEnvironmentError('symlink_escape', `writable folder resolves to the whole workspace: ${folder}`);
    return root;
  }
}

class SharedWorkspaceLease implements ExecutionEnvironmentLease {
  readonly leaseId: string;
  readonly provenance: ExecutionEnvironmentProvenanceV1;

  constructor(
    readonly ownerRunId: string,
    readonly access: ExecutionEnvironmentAccess,
    readonly snapshot: ExecutionEnvironmentSnapshotV1,
    private readonly release?: () => void,
    readonly bindRunId?: (runId: string) => void,
  ) {
    this.leaseId = `shared:${ownerRunId}`;
    this.provenance = {
      version: 1,
      sourceRepositoryRoot: null,
      baseCommit: null,
      stagedPatchHash: null,
      unstagedPatchHash: null,
      untrackedFiles: [],
      skippedSensitivePaths: [],
    };
  }

  async buildChangeSet(): Promise<null> { return null; }

  async cleanup(requestingRunId: string): Promise<{ removed: boolean }> {
    if (requestingRunId !== this.ownerRunId) {
      throw new ExecutionEnvironmentError('lease_owner_mismatch', 'shared environment lease belongs to another Run');
    }
    this.release?.();
    return { removed: false };
  }
}

export interface DefaultExecutionEnvironmentProviderDeps {
  worktrees: GitWorktreeEnvironmentPort;
  now?: () => number;
}

export class DefaultExecutionEnvironmentProvider implements ExecutionEnvironmentProvider {
  private readonly inPlace = new Set<{ workspaceId: string; operationId: string; runId: string; roots: string[] }>();
  private readonly now: () => number;

  constructor(private readonly deps: DefaultExecutionEnvironmentProviderDeps) {
    this.now = deps.now ?? Date.now;
  }

  releaseInPlace(runId: string): void {
    for (const lease of this.inPlace) if (lease.runId === runId) this.inPlace.delete(lease);
  }

  async buildChangeSet(snapshot: ExecutionEnvironmentSnapshotV1): Promise<GitChangeSetRefV1 | null> {
    return snapshot.kind === 'git_worktree' ? this.deps.worktrees.buildChangeSet(snapshot) : null;
  }

  async prepare(input: PrepareExecutionEnvironmentInput): Promise<ExecutionEnvironmentLease> {
    let cwd: string;
    try {
      cwd = await realpath(input.workspaceCwd);
    } catch {
      throw new ExecutionEnvironmentError('invalid_workspace', 'workspace cwd does not exist');
    }
    const normalized = { ...input, workspaceCwd: cwd };
    const needsWrite = policyNeedsFilesystemWrite(input.permissionPolicy);

    if (input.request.kind === 'shared_workspace') {
      if (input.request.access === 'read_write' && !needsWrite) {
        throw new ExecutionEnvironmentError('permission_denied', 'shared read-write requires an effective write permission');
      }
      const access = input.request.access;
      let writable = access === 'read_write' ? input.request.writable : undefined;
      const hash = createHash('sha256').update(`shared\0${cwd}\0${access}`);
      let release: (() => void) | undefined;
      let bindRunId: ((id: string) => void) | undefined;
      if (access === 'read_write') {
        // Without writable folders the Run writes the whole folder.
        let roots = [cwd];
        if (writable) {
          roots = await Promise.all(writable.map((folder) => writableFolderRoot(cwd, folder)));
          const checked = readWritableFolders(roots.map((root) => path.relative(cwd, root).split(path.sep).join('/')));
          if (!checked.ok) throw new ExecutionEnvironmentError('path_escape', checked.message);
          writable = checked.folders;
        }
        for (const lease of this.inPlace) {
          if (lease.workspaceId === input.workspaceId && lease.operationId === input.runId) continue;
          const overlap = roots.find((root) => lease.roots.some((other) => isWithinRoot(root, other) || isWithinRoot(other, root)));
          if (overlap) throw new ExecutionEnvironmentError('folder_busy', `writable folder ${overlap} is held by Run ${lease.runId}`);
        }
        const lease = { workspaceId: input.workspaceId, operationId: input.runId, runId: input.runId, roots };
        this.inPlace.add(lease);
        release = () => { this.inPlace.delete(lease); };
        bindRunId = (id) => { lease.runId = id; };
        if (writable) {
          try {
            for (const root of roots) await mkdir(root, { recursive: true });
          } catch (error) {
            release();
            throw error;
          }
          hash.update('\0').update(JSON.stringify([...writable].sort()));
        }
      }
      const snapshotHash = hash.digest('hex');
      return new SharedWorkspaceLease(input.runId, access, {
        version: 1,
        kind: 'shared_workspace',
        access,
        ...(writable && { writable }),
        cwd,
        sourceWorkspaceId: input.workspaceId,
        snapshotHash,
        createdAt: this.now(),
      }, release, bindRunId);
    }

    if (input.request.kind === 'git_worktree') {
      if (!await this.deps.worktrees.isGitRepository(cwd)) {
        throw new ExecutionEnvironmentError('git_required', 'git_worktree requires a Git repository');
      }
      return this.deps.worktrees.prepareWorktree(normalized);
    }

    if (!needsWrite) {
      const snapshotHash = createHash('sha256').update(`shared\0${cwd}\0read_only`).digest('hex');
      return new SharedWorkspaceLease(input.runId, 'read_only', {
        version: 1,
        kind: 'shared_workspace',
        access: 'read_only',
        cwd,
        sourceWorkspaceId: input.workspaceId,
        snapshotHash,
        createdAt: this.now(),
      });
    }

    if (!await this.deps.worktrees.isGitRepository(cwd)) {
      // Without Git it writes in the workspace folder (runWritesInPlace).
      return this.prepare({ ...normalized, request: { version: 1, kind: 'shared_workspace', access: 'read_write' } });
    }
    return this.deps.worktrees.prepareWorktree(normalized);
  }
}
