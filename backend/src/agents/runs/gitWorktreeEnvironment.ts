import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import * as path from 'node:path';
import {
  chmod, copyFile, link, lstat, mkdir, readdir, readFile, realpath, rm, writeFile,
} from 'node:fs/promises';
import { folderWithin, isWorktreeBaseRef, readWritableFolders, type ExecutionEnvironmentSnapshotV1, type GitChangeSetRefV1 } from 'michi-shared';
import {
  type ExecutionEnvironmentLease,
  type ExecutionEnvironmentProvenanceV1,
  ExecutionEnvironmentError,
  writableFolderRoot,
  type GitWorktreeEnvironmentPort,
  type PrepareExecutionEnvironmentInput,
} from './executionEnvironment';
import { isWithinRoot } from '../tools/pathSandbox';
import type { RunGitHandoff } from './runGitHandoff';

const DEFAULT_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_OUTPUT_BYTES = 32 * 1024 * 1024;
const SAFE_ID = /^[A-Za-z0-9_-]{1,160}$/;
const SENSITIVE_PATH = /(^|\/)(?:\.env(?:\..*)?|id_rsa|id_dsa|id_ecdsa|id_ed25519|credentials?(?:\.[^/]*)?|secrets?(?:\.[^/]*)?)(?:$|\/)|\.(?:pem|key|p12|pfx)$/i;
const OBJECT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const BASELINE_COMMIT = 'baseline.commit';
/** Older leases recorded the starting files as a binary patch against the base commit. */
const BASELINE_PATCH = 'baseline.patch';
const HANDOFF_RECEIPT = 'git-handoff';
const RELEASING = 'releasing';
const SYMLINK_MODE = '120000';
const GITLINK_MODE = '160000';

/** `env` adds to the backend's environment for this one command (a scratch GIT_INDEX_FILE). */
export type GitCommandRunner = (cwd: string, args: readonly string[], env?: Readonly<Record<string, string>>) => Promise<Buffer>;

export interface WorktreeChangedFile { path: string; added: number; removed: number }

export interface WorktreeChangesInput {
  /** The Run's worktree: its environment snapshot's cwd. */
  worktreePath: string;
  /** The commit the worktree was made from: its environment snapshot's baseCommit. */
  baseCommit: string;
  /** The checkout to apply into: the workspace folder as the database has it, never a path read from the worktree. */
  targetCwd: string;
}

export type WorktreeApplyResult =
  | { status: 'applied'; files: WorktreeChangedFile[] }
  | { status: 'conflict'; files: WorktreeChangedFile[]; conflicts: string[] };

export interface GitWorktreeEnvironmentDeps {
  dataRoot: string;
  now?: () => number;
  nextId?: () => string;
  git?: GitCommandRunner;
  timeoutMs?: number;
  maxOutputBytes?: number;
}

interface CapturedFile { relativePath: string; bytes: Buffer; sha256: string; size: number; mode: number }
interface LeaseMarker { version: 1; leaseId: string; ownerRunId: string; sourceRepositoryRoot: string; worktreePath: string; writable?: string[] }
interface OpenLease { marker: LeaseMarker; metadataPath: string }

function hash(data: Buffer | string): string { return createHash('sha256').update(data).digest('hex'); }
function splitNull(data: Buffer): string[] { return data.toString('utf8').split('\0').filter(Boolean); }

/** A repository-wide ref so GC in any checkout keeps the result until Michi releases the lease. */
function handoffRef(marker: LeaseMarker): string { return `refs/michi/agent-runs/${hash(marker.worktreePath)}`; }

function baselineRef(marker: LeaseMarker): string { return `refs/michi/agent-run-baselines/${hash(marker.worktreePath)}`; }

async function readHandoffReceipt(metadataPath: string): Promise<string | null> {
  return readFile(path.join(metadataPath, HANDOFF_RECEIPT), 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
}

function updateRef(git: GitCommandRunner, repositoryRoot: string, directory: string, args: string[]) {
  return git(repositoryRoot, ['-c', `core.hooksPath=${path.join(directory, 'no-hooks')}`, 'update-ref', '--no-deref', ...args]);
}

function defaultGitRunner(timeoutMs: number, maxOutputBytes: number): GitCommandRunner {
  return (cwd, args, env) => new Promise<Buffer>((resolve, reject) => {
    // Building a private index must not run the checkout's post-index-change hook as the backend.
    const options = env?.GIT_INDEX_FILE ? ['-c', `core.hooksPath=${path.join(path.dirname(env.GIT_INDEX_FILE), 'no-hooks')}`] : [];
    execFile('git', [...options, ...args], {
      cwd,
      encoding: 'buffer',
      timeout: timeoutMs,
      maxBuffer: maxOutputBytes,
      windowsHide: true,
      shell: false,
      ...(env ? { env: { ...process.env, ...env } } : {}),
    }, (error, stdout, stderr) => {
      if (!error) { resolve(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout)); return; }
      const wrapped = new Error(`git ${args[0] ?? ''} failed: ${(Buffer.isBuffer(stderr) ? stderr.toString('utf8') : stderr).slice(0, 4_096)}`);
      Object.assign(wrapped, { cause: error, code: (error as NodeJS.ErrnoException).code });
      reject(wrapped);
    });
  });
}

async function exists(filePath: string): Promise<boolean> {
  try { await lstat(filePath); return true; } catch { return false; }
}

async function removeLeasedWorktree(git: GitCommandRunner, marker: LeaseMarker, metadataPath: string): Promise<{ removed: boolean }> {
  try {
    if (await exists(marker.worktreePath)) {
      await git(marker.sourceRepositoryRoot, ['worktree', 'remove', '--force', marker.worktreePath]);
      await rm(marker.worktreePath, { recursive: true, force: true });
    }
    await writeFile(path.join(metadataPath, RELEASING), '', { mode: 0o600 });
    const commit = await readHandoffReceipt(metadataPath);
    if (commit && OBJECT_ID.test(commit)) await updateRef(git, marker.sourceRepositoryRoot, metadataPath, ['-d', handoffRef(marker)]);
    await updateRef(git, marker.sourceRepositoryRoot, metadataPath, ['-d', baselineRef(marker)]);
    await rm(metadataPath, { recursive: true, force: true });
    return { removed: true };
  } catch (error) {
    throw new ExecutionEnvironmentError('cleanup_failed', 'failed to clean up Git worktree', { message: error instanceof Error ? error.message : String(error) });
  }
}

function trimmed(output: Buffer): string { return output.toString('utf8').trim(); }

async function lstatOrNull(filePath: string) {
  return lstat(filePath).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
}

/**
 * Walks a checkout path's existing parent directories down from the root with
 * lstat, so a symlinked parent is seen rather than followed. git apply --index
 * looks only at the index for symlinks, and writes through one that is ignored
 * or untracked in the working tree. A parent that is a file makes the path a conflict.
 */
async function parentsAreDirectories(targetRoot: string, relativePath: string): Promise<boolean> {
  const parts = relativePath.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) {
    throw new ExecutionEnvironmentError('path_escape', `the Run's path ${relativePath} escapes the checkout`);
  }
  let cursor = targetRoot;
  for (const part of parts.slice(0, -1)) {
    cursor = path.join(cursor, part);
    const metadata = await lstatOrNull(cursor);
    if (!metadata) return true;
    if (metadata.isSymbolicLink()) throw new ExecutionEnvironmentError('symlink_escape', `the Run's path ${relativePath} is under a symlink in the checkout`);
    if (!metadata.isDirectory()) return false;
  }
  return true;
}

/** A path compared the way a case- and normalization-insensitive file system (macOS) would. */
function foldPath(relativePath: string): string { return relativePath.normalize('NFC').toLowerCase(); }

/**
 * Whether a symlink the Run made points inside the checkout. Its target is read
 * as written: only leading `..` segments, which climb the link's own parent
 * directories (real ones, see parentsAreDirectories), and then no symlink in
 * the checkout or among the Run's own (`runSymlinks`, folded), so the path resolves where it reads.
 */
async function symlinkStaysInside(targetRoot: string, linkPath: string, target: string, runSymlinks: ReadonlySet<string>): Promise<boolean> {
  if (target === '' || target.includes('\0') || path.isAbsolute(target)) return false;
  let climbing = true;
  for (const segment of target.split(/[\\/]/)) {
    if (segment === '..') { if (!climbing) return false; continue; }
    if (segment !== '' && segment !== '.') climbing = false;
  }
  const resolved = path.resolve(targetRoot, path.dirname(linkPath), target);
  if (!isWithinRoot(resolved, targetRoot)) return false;
  const parts = path.relative(targetRoot, resolved).split(path.sep).filter(Boolean);
  let inCheckout = true;
  for (let index = 0; index < parts.length; index += 1) {
    if (runSymlinks.has(foldPath(parts.slice(0, index + 1).join('/')))) return false;
    if (!inCheckout) continue;
    const metadata = await lstatOrNull(path.join(targetRoot, ...parts.slice(0, index + 1)));
    if (metadata?.isSymbolicLink()) return false;
    inCheckout = metadata?.isDirectory() ?? false;
  }
  return true;
}

export class GitWorktreeEnvironment implements GitWorktreeEnvironmentPort {
  private readonly now: () => number;
  private readonly nextId: () => string;
  private readonly git: GitCommandRunner;
  private readonly worktreesRoot: string;
  private readonly leasesRoot: string;
  private readonly dataRoot: string;
  private readonly maxSnapshotBytes: number;

  constructor(deps: GitWorktreeEnvironmentDeps) {
    this.now = deps.now ?? Date.now;
    this.nextId = deps.nextId ?? (() => createHash('sha256').update(`${Date.now()}:${Math.random()}`).digest('hex').slice(0, 20));
    this.git = deps.git ?? defaultGitRunner(deps.timeoutMs ?? DEFAULT_TIMEOUT_MS, deps.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES);
    this.maxSnapshotBytes = deps.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    this.dataRoot = path.resolve(deps.dataRoot);
    this.worktreesRoot = path.join(this.dataRoot, 'agent-runs', 'worktrees');
    this.leasesRoot = path.join(this.dataRoot, 'agent-runs', 'environment-leases');
  }

  async isGitRepository(cwd: string): Promise<boolean> {
    try { return (await this.git(cwd, ['rev-parse', '--is-inside-work-tree'])).toString('utf8').trim() === 'true'; }
    catch { return false; }
  }

  private async repositoryRoot(cwd: string): Promise<string> {
    try {
      const root = (await this.git(cwd, ['rev-parse', '--show-toplevel'])).toString('utf8').trim();
      return await realpath(root);
    } catch {
      throw new ExecutionEnvironmentError('git_required', 'workspace is not a Git repository');
    }
  }

  private async assertNoSymlinkEscape(repositoryRoot: string): Promise<void> {
    const tracked = splitNull(await this.git(repositoryRoot, ['ls-files', '-z']));
    for (const relativePath of tracked) {
      const absolute = path.resolve(repositoryRoot, relativePath);
      if (!isWithinRoot(absolute, repositoryRoot)) throw new ExecutionEnvironmentError('path_escape', `tracked path escapes repository: ${relativePath}`);
      const metadata = await lstat(absolute).catch(() => null);
      if (!metadata?.isSymbolicLink()) continue;
      const target = await realpath(absolute).catch(() => null);
      if (!target || !isWithinRoot(target, repositoryRoot)) {
        throw new ExecutionEnvironmentError('symlink_escape', `tracked symlink escapes repository: ${relativePath}`);
      }
    }
  }

  private async captureUntracked(repositoryRoot: string): Promise<{ files: CapturedFile[]; skippedSensitivePaths: string[] }> {
    const relativePaths = splitNull(await this.git(repositoryRoot, ['ls-files', '--others', '--exclude-standard', '-z']));
    const files: CapturedFile[] = [];
    const skippedSensitivePaths: string[] = [];
    let totalBytes = 0;
    for (const relativePath of relativePaths) {
      if (SENSITIVE_PATH.test(relativePath)) { skippedSensitivePaths.push(relativePath); continue; }
      if (path.isAbsolute(relativePath) || relativePath.split(/[\\/]/).includes('..')) {
        throw new ExecutionEnvironmentError('path_escape', `untracked path escapes repository: ${relativePath}`);
      }
      const absolute = path.resolve(repositoryRoot, relativePath);
      if (!isWithinRoot(absolute, repositoryRoot)) throw new ExecutionEnvironmentError('path_escape', `untracked path escapes repository: ${relativePath}`);
      const metadata = await lstat(absolute);
      if (metadata.isSymbolicLink()) throw new ExecutionEnvironmentError('symlink_escape', `untracked symlinks are not snapshotted: ${relativePath}`);
      if (!metadata.isFile()) continue;
      const canonical = await realpath(absolute);
      if (!isWithinRoot(canonical, repositoryRoot)) throw new ExecutionEnvironmentError('symlink_escape', `untracked file resolves outside repository: ${relativePath}`);
      const bytes = await readFile(canonical);
      totalBytes += bytes.byteLength;
      if (totalBytes > this.maxSnapshotBytes) throw new ExecutionEnvironmentError('snapshot_failed', 'untracked snapshot exceeds the configured byte limit');
      files.push({ relativePath, bytes, sha256: hash(bytes), size: bytes.byteLength, mode: metadata.mode & 0o777 });
    }
    return { files, skippedSensitivePaths };
  }

  private async assertSafeDestination(worktreeRoot: string, relativePath: string): Promise<string> {
    const destination = path.resolve(worktreeRoot, relativePath);
    if (!isWithinRoot(destination, worktreeRoot)) throw new ExecutionEnvironmentError('path_escape', `destination escapes worktree: ${relativePath}`);
    let cursor = path.dirname(destination);
    while (cursor !== worktreeRoot) {
      if (await exists(cursor)) {
        const metadata = await lstat(cursor);
        if (metadata.isSymbolicLink()) throw new ExecutionEnvironmentError('symlink_escape', `destination parent is a symlink: ${relativePath}`);
      }
      const parent = path.dirname(cursor);
      if (parent === cursor || !isWithinRoot(parent, worktreeRoot)) throw new ExecutionEnvironmentError('path_escape', `destination parent escapes worktree: ${relativePath}`);
      cursor = parent;
    }
    await mkdir(path.dirname(destination), { recursive: true });
    const canonicalParent = await realpath(path.dirname(destination));
    if (!isWithinRoot(canonicalParent, worktreeRoot)) throw new ExecutionEnvironmentError('symlink_escape', `destination parent resolves outside worktree: ${relativePath}`);
    return destination;
  }

  async prepareWorktree(input: PrepareExecutionEnvironmentInput): Promise<ExecutionEnvironmentLease> {
    const repositoryRoot = await this.repositoryRoot(input.workspaceCwd);
    if (isWithinRoot(this.dataRoot, repositoryRoot)) throw new ExecutionEnvironmentError('path_escape', 'Michi data root must be outside the source repository');
    await mkdir(this.dataRoot, { recursive: true });
    const realDataRoot = await realpath(this.dataRoot);
    if (isWithinRoot(realDataRoot, repositoryRoot)) throw new ExecutionEnvironmentError('path_escape', 'Michi data root resolves inside the source repository');
    await mkdir(this.worktreesRoot, { recursive: true });
    await mkdir(this.leasesRoot, { recursive: true });
    const realWorktreesRoot = await realpath(this.worktreesRoot);
    const realLeasesRoot = await realpath(this.leasesRoot);
    if (isWithinRoot(realWorktreesRoot, repositoryRoot) || isWithinRoot(realLeasesRoot, repositoryRoot)) {
      throw new ExecutionEnvironmentError('path_escape', 'Michi data root must be outside the source repository');
    }

    const request = input.request.kind === 'git_worktree' ? input.request : undefined;
    const baseRef = request?.baseRef;
    const base = baseRef !== undefined ? 'head' : request?.base ?? 'checkout';
    let baseCommit: string;
    let stagedPatch: Buffer = Buffer.alloc(0);
    let unstagedPatch: Buffer = Buffer.alloc(0);
    let untracked: { files: CapturedFile[]; skippedSensitivePaths: string[] } = { files: [], skippedSensitivePaths: [] };
    if (base === 'checkout') {
      const unresolved = splitNull(await this.git(repositoryRoot, ['diff', '--name-only', '--diff-filter=U', '-z']));
      if (unresolved.length > 0) throw new ExecutionEnvironmentError('unresolved_merge', 'cannot snapshot a repository with unresolved merges', unresolved);
      await this.assertNoSymlinkEscape(repositoryRoot);

      const sourceStatusBefore = await this.git(repositoryRoot, ['status', '--porcelain=v2', '-z', '--untracked-files=all']);
      baseCommit = (await this.git(repositoryRoot, ['rev-parse', 'HEAD'])).toString('utf8').trim();
      stagedPatch = await this.git(repositoryRoot, ['diff', '--cached', '--binary', '--full-index', 'HEAD']);
      unstagedPatch = await this.git(repositoryRoot, ['diff', '--binary', '--full-index']);
      if (stagedPatch.byteLength + unstagedPatch.byteLength > this.maxSnapshotBytes) throw new ExecutionEnvironmentError('snapshot_failed', 'tracked snapshot exceeds the configured byte limit');
      untracked = await this.captureUntracked(repositoryRoot);
      const sourceStatusAfter = await this.git(repositoryRoot, ['status', '--porcelain=v2', '-z', '--untracked-files=all']);
      if (!sourceStatusBefore.equals(sourceStatusAfter)) throw new ExecutionEnvironmentError('snapshot_failed', 'source repository changed while its snapshot was being captured');
    } else if (baseRef !== undefined) {
      if (!isWorktreeBaseRef(baseRef)) throw new ExecutionEnvironmentError('snapshot_failed', 'invalid worktree baseRef');
      try {
        baseCommit = trimmed(await this.git(repositoryRoot, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${baseRef}^{commit}`]));
      } catch {
        throw new ExecutionEnvironmentError('base_ref_not_found', `no branch, tag or commit named ${baseRef} in this repository`);
      }
    } else {
      baseCommit = (await this.git(repositoryRoot, ['rev-parse', 'HEAD'])).toString('utf8').trim();
    }
    const leaseId = this.nextId();
    if (!SAFE_ID.test(leaseId) || !SAFE_ID.test(input.runId)) throw new ExecutionEnvironmentError('path_escape', 'Run and lease IDs must be path-safe');
    const worktreePath = path.join(realWorktreesRoot, `${input.runId}-${leaseId}`);
    const metadataPath = path.join(realLeasesRoot, leaseId);
    if (!isWithinRoot(worktreePath, realWorktreesRoot) || !isWithinRoot(metadataPath, realLeasesRoot)) throw new ExecutionEnvironmentError('path_escape', 'generated worktree path escaped its root');
    if (await exists(worktreePath) || await exists(metadataPath)) throw new ExecutionEnvironmentError('snapshot_failed', 'generated worktree lease already exists');
    await mkdir(metadataPath, { recursive: false });

    const stagedPath = path.join(metadataPath, 'staged.patch');
    const unstagedPath = path.join(metadataPath, 'unstaged.patch');
    let worktreeAdded = false;
    let pinnedBaselineRef: string | undefined;
    try {
      if (base === 'checkout') {
        await writeFile(stagedPath, stagedPatch);
        await writeFile(unstagedPath, unstagedPatch);
      }
      await this.git(repositoryRoot, ['worktree', 'add', '--detach', worktreePath, baseCommit]);
      worktreeAdded = true;
      const canonicalWorktree = await realpath(worktreePath);
      if (!isWithinRoot(canonicalWorktree, realWorktreesRoot) || isWithinRoot(canonicalWorktree, repositoryRoot)) {
        throw new ExecutionEnvironmentError('path_escape', 'created worktree is not under the configured data root');
      }
      try {
        if (stagedPatch.byteLength > 0) await this.git(canonicalWorktree, ['apply', '--binary', '--index', stagedPath]);
        if (unstagedPatch.byteLength > 0) await this.git(canonicalWorktree, ['apply', '--binary', unstagedPath]);
      } catch (error) {
        throw new ExecutionEnvironmentError('patch_failed', 'failed to apply the captured Git patch', { message: error instanceof Error ? error.message : String(error) });
      }
      for (const file of untracked.files) {
        const destination = await this.assertSafeDestination(canonicalWorktree, file.relativePath);
        await writeFile(destination, file.bytes, { flag: 'wx' });
        await chmod(destination, file.mode);
      }
      let writable: string[] | undefined;
      if (request?.writable) {
        const prefix = path.relative(repositoryRoot, await realpath(input.workspaceCwd));
        const workspaceRoot = prefix ? await writableFolderRoot(canonicalWorktree, prefix) : canonicalWorktree;
        await mkdir(workspaceRoot, { recursive: true });
        const roots = await Promise.all(request.writable.map((folder) => writableFolderRoot(workspaceRoot, folder)));
        const relative = roots.map((root) => path.relative(canonicalWorktree, root).split(path.sep).join('/'));
        const checked = readWritableFolders(relative);
        if (!checked.ok) throw new ExecutionEnvironmentError('path_escape', checked.message);
        writable = checked.folders;
        for (const root of roots) await mkdir(root, { recursive: true });
      }
      const marker: LeaseMarker = { version: 1, leaseId, ownerRunId: input.runId, sourceRepositoryRoot: repositoryRoot, worktreePath: canonicalWorktree, ...(writable && { writable }) };
      if (base === 'head') await this.assertNoSymlinkEscape(canonicalWorktree);
      try {
        const baselineTree = base === 'head'
          ? trimmed(await this.git(canonicalWorktree, ['rev-parse', `${baseCommit}^{tree}`]))
          : await this.treeOf(canonicalWorktree, metadataPath);
        const commit = await this.makeCommit(canonicalWorktree, baselineTree, baseCommit, `Starting files for Agent Run ${input.runId}`);
        const ref = baselineRef(marker);
        await updateRef(this.git, repositoryRoot, metadataPath, [ref, commit]);
        pinnedBaselineRef = ref;
        await writeFile(path.join(metadataPath, BASELINE_COMMIT), commit, { flag: 'wx', mode: 0o600 });
      } catch (error) {
        throw new ExecutionEnvironmentError('snapshot_failed', "could not record the Run's starting files", { message: error instanceof Error ? error.message : String(error) });
      }

      // A HEAD-only start is told apart from a checkout snapshot of a clean tree; a checkout one hashes as before.
      const snapshotHash = createHash('sha256')
        .update(base === 'head' ? 'head\0' : '').update(baseCommit).update('\0').update(hash(stagedPatch)).update('\0').update(hash(unstagedPatch))
        .update('\0').update(JSON.stringify(untracked.files.map(({ relativePath, sha256, size, mode }) => ({ relativePath, sha256, size, mode }))))
        .update(writable ? `\0${JSON.stringify([...writable].sort())}` : '').digest('hex');
      await writeFile(path.join(metadataPath, 'lease.json'), JSON.stringify(marker), { flag: 'wx', mode: 0o600 });
      const provenance: ExecutionEnvironmentProvenanceV1 = {
        version: 1,
        sourceRepositoryRoot: repositoryRoot,
        base,
        ...(baseRef !== undefined ? { baseRef } : {}),
        baseCommit,
        stagedPatchHash: hash(stagedPatch),
        unstagedPatchHash: hash(unstagedPatch),
        untrackedFiles: untracked.files.map(({ relativePath: filePath, sha256, size, mode }) => ({ path: filePath, sha256, size, mode })),
        skippedSensitivePaths: untracked.skippedSensitivePaths,
      };
      return new GitWorktreeLease(this.git, marker, metadataPath, realWorktreesRoot, realLeasesRoot, snapshotHash, input.workspaceId, this.now(), provenance,
        () => this.leaseChangeSet({ marker, metadataPath }, baseCommit));
    } catch (error) {
      if (pinnedBaselineRef) await updateRef(this.git, repositoryRoot, metadataPath, ['-d', pinnedBaselineRef]).catch(() => undefined);
      if (worktreeAdded) await this.git(repositoryRoot, ['worktree', 'remove', '--force', worktreePath]).catch(() => undefined);
      await rm(worktreePath, { recursive: true, force: true }).catch(() => undefined);
      await rm(metadataPath, { recursive: true, force: true }).catch(() => undefined);
      if (error instanceof ExecutionEnvironmentError) throw error;
      throw new ExecutionEnvironmentError('snapshot_failed', 'failed to create isolated Git worktree', { message: error instanceof Error ? error.message : String(error) });
    }
  }

  /** The files a Run changed in its worktree since it started, with line counts (0 for binary files). */
  async listChanges(input: WorktreeChangesInput): Promise<WorktreeChangedFile[]> {
    const lease = await this.requireLease(input);
    return (await this.changes(lease, input.baseCommit, await this.checkTarget(lease, input.targetCwd))).files;
  }

  /** Freeze the Run's tree relative to its starting files without moving HEAD or writing either checkout's index. */
  async gitHandoff(input: WorktreeChangesInput, runId: string, reviewOnlyReason: string | null): Promise<RunGitHandoff> {
    let worktreePath: string | undefined;
    try {
      const lease = await this.leaseOf(input.worktreePath);
      if (!lease) {
        return { status: 'unavailable', reason: 'The Run worktree has been removed.' };
      }
      const cwd = lease.marker.worktreePath;
      if (await exists(path.join(lease.metadataPath, RELEASING))) return { status: 'unavailable', reason: 'The Run lease is being released.' };
      let recorded = await readHandoffReceipt(lease.metadataPath);
      if (!reviewOnlyReason && recorded !== null && await this.repositoryRoot(input.targetCwd) === lease.marker.sourceRepositoryRoot) {
        if (recorded === 'no_changes') return { status: 'no_changes' };
        if (!OBJECT_ID.test(recorded)) throw new Error('invalid handoff receipt');
        // Ordinary parent reads only verify the host's receipt against the pinned commit.
        const pinned = await this.git(input.targetCwd, ['rev-parse', '--verify', `${handoffRef(lease.marker)}^{commit}`]).catch(() => null);
        if (pinned && trimmed(pinned) === recorded) return { status: 'ready', commitId: recorded };
      }
      if (!await exists(cwd)) {
        return { status: 'unavailable', reason: 'The Run worktree has been removed.' };
      }
      const targetRoot = await this.checkTarget(lease, input.targetCwd);
      // A worker could replace .git with a pointer to a sibling's admin directory.
      const gitDir = trimmed(await this.git(cwd, ['rev-parse', '--absolute-git-dir']));
      const backPointer = (await readFile(path.join(gitDir, 'gitdir'), 'utf8')).trimEnd();
      if (path.resolve(gitDir, backPointer) !== path.join(cwd, '.git') || await realpath(cwd) !== cwd) {
        throw new ExecutionEnvironmentError('lease_owner_mismatch', 'the Git worktree registration no longer matches the Run lease');
      }
      worktreePath = cwd;
      if (reviewOnlyReason) {
        // Partial results never publish a commit. Conflicts and unreadable deltas still need a reviewable worktree.
        try {
          if (!(await this.git(cwd, ['ls-files', '-u', '-z'])).length) {
            const { from, to } = await this.changes(lease, input.baseCommit, targetRoot);
            if (from === to) return { status: 'no_changes' };
          }
        } catch { /* Keep partial work for inspection. */ }
        return { status: 'review_only', reason: reviewOnlyReason, worktreePath };
      }
      if (recorded === null) {
        const commit = await this.handoffCommit(lease, input.baseCommit, targetRoot, runId);
        // Only the first publisher wins, including across backend processes.
        const temp = path.join(lease.metadataPath, `handoff-${randomUUID()}`);
        try {
          await writeFile(temp, commit, { flag: 'wx', mode: 0o600 });
          await link(temp, path.join(lease.metadataPath, HANDOFF_RECEIPT))
            .catch((error: NodeJS.ErrnoException) => { if (error.code !== 'EEXIST') throw error; });
        } finally {
          await rm(temp, { force: true });
        }
        recorded = await readHandoffReceipt(lease.metadataPath);
      }
      if (recorded === 'no_changes') return { status: 'no_changes' };
      if (!recorded || !OBJECT_ID.test(recorded)) throw new Error('invalid handoff receipt');
      // Also repairs a crash between recording the commit and pinning it. Never follow a symbolic ref or invoke a worker's hook.
      await updateRef(this.git, lease.marker.sourceRepositoryRoot, lease.metadataPath, [handoffRef(lease.marker), recorded]);
      // Retention or resource deletion can run concurrently with a parent read.
      if (await readHandoffReceipt(lease.metadataPath) !== recorded || await exists(path.join(lease.metadataPath, RELEASING))) {
        await updateRef(this.git, lease.marker.sourceRepositoryRoot, lease.metadataPath, ['-d', handoffRef(lease.marker), recorded]);
        return { status: 'unavailable', reason: 'The Run lease has been released.' };
      }
      return { status: 'ready', commitId: recorded };
    } catch (error) {
      return {
        status: 'unavailable',
        reason: error instanceof ExecutionEnvironmentError ? error.message : 'Git could not verify or publish the Run snapshot.',
        ...(worktreePath ? { worktreePath } : {}),
      };
    }
  }

  private async makeCommit(cwd: string, tree: string, parent: string, message: string): Promise<string> {
    const identity = {
      GIT_AUTHOR_NAME: 'Michi Agent Run', GIT_COMMITTER_NAME: 'Michi Agent Run',
      GIT_AUTHOR_EMAIL: 'agent-run@michi.local', GIT_COMMITTER_EMAIL: 'agent-run@michi.local',
    };
    return trimmed(await this.git(cwd, ['commit-tree', '--no-gpg-sign', tree, '-p', parent, '-m', message], identity));
  }

  private async handoffCommit(lease: OpenLease, baseCommit: string, targetRoot: string, runId: string): Promise<string> {
    const cwd = lease.marker.worktreePath;
    if (!OBJECT_ID.test(baseCommit)) throw new ExecutionEnvironmentError('baseline_missing', 'The Run has no recorded base commit.');
    if ((await this.git(cwd, ['ls-files', '-u', '-z'])).length) {
      throw new ExecutionEnvironmentError('unresolved_merge', 'The Run ended with unresolved Git conflicts.');
    }
    const { from, to } = await this.changes(lease, baseCommit, targetRoot);
    if (from === to) return 'no_changes';
    const baseTree = trimmed(await this.git(cwd, ['rev-parse', `${baseCommit}^{tree}`]));
    const parent = from === baseTree ? baseCommit : await this.makeCommit(cwd, from, baseCommit, `Starting checkout snapshot for Agent Run ${runId}`);
    return this.makeCommit(cwd, to, parent, `Changes from Agent Run ${runId}`);
  }

  async buildChangeSet(snapshot: ExecutionEnvironmentSnapshotV1): Promise<GitChangeSetRefV1> {
    const baseCommit = snapshot.baseCommit ?? '';
    const lease = await this.requireLease({ worktreePath: snapshot.cwd, baseCommit });
    return this.leaseChangeSet(lease, baseCommit, snapshot.writable);
  }

  private async leaseChangeSet(lease: OpenLease, baseCommit: string, writable = lease.marker.writable): Promise<GitChangeSetRefV1> {
    const { files, from, to } = await this.changes(lease, baseCommit, lease.marker.sourceRepositoryRoot, writable);
    const changedFiles = files.map((file) => file.path).sort();
    return {
      baseCommit, snapshotHash: hash(`${from}\0${to}`), worktreeId: lease.marker.leaseId, changedFiles,
      summary: changedFiles.length === 1 ? '1 file changed' : `${changedFiles.length} files changed`,
      diffArtifactId: null,
    };
  }

  /**
   * Applies a Run's own changes into the checkout with `git apply --3way`, which
   * stages them, then removes the worktree. The Run's files with local changes
   * in the checkout are conflicts, and a scratch copy of the checkout's index
   * takes the patch before the checkout does, so a conflict leaves the checkout
   * as it was: the result lists the files that do not apply and keeps the worktree.
   */
  async applyChanges(input: WorktreeChangesInput): Promise<WorktreeApplyResult> {
    const lease = await this.requireLease(input);
    const targetRoot = await this.checkTarget(lease, input.targetCwd);
    if (splitNull(await this.git(targetRoot, ['ls-files', '-u', '-z'])).length > 0) {
      throw new ExecutionEnvironmentError('unresolved_merge', 'finish the merge in progress in this checkout before applying a Run');
    }
    const change = await this.changes(lease, input.baseCommit, targetRoot);
    if (change.files.length === 0) {
      await this.removeQuietly(lease);
      return { status: 'applied', files: [] };
    }
    const worktree = lease.marker.worktreePath;
    // git apply --3way checks out again from the index a touched file missing from
    // the working tree, --check included, so the checkout's git apply runs only
    // once none of the Run's files has local changes there.
    const local = await this.locallyChanged(targetRoot, change);
    const targetIndex = path.resolve(targetRoot, trimmed(await this.git(targetRoot, ['rev-parse', '--git-path', 'index'])));
    const patchPath = path.join(lease.metadataPath, 'changes.patch');
    const diff = ['diff-tree', '-r', '-p', '--binary', '--full-index', change.from, change.to];
    try {
      await writeFile(patchPath, await this.git(worktree, diff));
      if (local.size === 0 && await this.appliesCleanly(targetRoot, targetIndex, lease.metadataPath, patchPath)) {
        try {
          await this.git(targetRoot, ['apply', '--3way', '--binary', patchPath]);
          await this.removeQuietly(lease);
          return { status: 'applied', files: change.files };
        } catch {
          // The checkout changed since the checks above; git refuses before writing,
          // and the per-file checks below name the file when they can.
        }
      }
      const conflicts: string[] = [];
      for (const file of change.files) {
        if (local.has(file.path)) { conflicts.push(file.path); continue; }
        await writeFile(patchPath, await this.git(worktree, ['--literal-pathspecs', ...diff, '--', file.path]));
        if (!await this.appliesCleanly(targetRoot, targetIndex, lease.metadataPath, patchPath)) conflicts.push(file.path);
      }
      return { status: 'conflict', files: change.files, conflicts: conflicts.length > 0 ? conflicts : change.files.map((file) => file.path) };
    } finally {
      await rm(patchPath, { force: true });
    }
  }

  /** Removes a Run's worktree and its lease without applying anything; `removed` is false once both are gone. */
  async discardWorktree(worktreePath: string): Promise<{ removed: boolean }> {
    const lease = await this.leaseOf(worktreePath);
    return lease ? removeLeasedWorktree(this.git, lease.marker, lease.metadataPath) : { removed: false };
  }

  /** The lease whose marker names this worktree, found the way FileSystemRunCleaner finds it; null once both are gone. */
  private async leaseOf(worktreePath: string): Promise<OpenLease | null> {
    const worktree = path.resolve(worktreePath);
    const worktreesRoot = await realpath(this.worktreesRoot).catch(() => null);
    const leasesRoot = await realpath(this.leasesRoot).catch(() => null);
    if (!worktreesRoot) return null;
    if (path.dirname(worktree) !== worktreesRoot) throw new ExecutionEnvironmentError('path_escape', 'Run worktree is not under the Michi data directory');
    for (const name of leasesRoot ? await readdir(leasesRoot) : []) {
      if (!SAFE_ID.test(name)) continue;
      const metadataPath = path.join(leasesRoot!, name);
      let marker: LeaseMarker;
      try { marker = JSON.parse(await readFile(path.join(metadataPath, 'lease.json'), 'utf8')) as LeaseMarker; } catch { continue; }
      if (marker.version !== 1 || marker.leaseId !== name || marker.worktreePath !== worktree) continue;
      if (!(await lstat(metadataPath)).isDirectory()) throw new ExecutionEnvironmentError('symlink_escape', 'Run worktree lease is not a directory');
      return { marker, metadataPath };
    }
    if (await exists(worktree)) throw new ExecutionEnvironmentError('lease_owner_mismatch', 'worktree exists without its ownership marker');
    return null;
  }

  private async requireLease(input: Pick<WorktreeChangesInput, 'worktreePath' | 'baseCommit'>): Promise<OpenLease> {
    // The base commit is passed to git as an argument: only an object id, never an option.
    if (!OBJECT_ID.test(input.baseCommit)) throw new ExecutionEnvironmentError('baseline_missing', 'the Run has no recorded base commit');
    const lease = await this.leaseOf(input.worktreePath);
    if (!lease || !await exists(lease.marker.worktreePath)) throw new ExecutionEnvironmentError('worktree_missing', 'the Run worktree is gone');
    return lease;
  }

  /**
   * The checkout's repository root, which must be the one the worktree was made
   * from and share its object store, so the patch's blobs are there for --3way.
   */
  private async checkTarget(lease: OpenLease, targetCwd: string): Promise<string> {
    const targetRoot = await this.repositoryRoot(targetCwd);
    if (targetRoot !== lease.marker.sourceRepositoryRoot) {
      throw new ExecutionEnvironmentError('target_mismatch', 'the workspace folder is no longer the checkout this Run started from');
    }
    const commonDir = async (cwd: string) => realpath(path.resolve(cwd, trimmed(await this.git(cwd, ['rev-parse', '--git-common-dir']))));
    const [own, target] = await Promise.all([commonDir(lease.marker.worktreePath), commonDir(targetRoot)]);
    if (own !== target) throw new ExecutionEnvironmentError('target_mismatch', 'the Run worktree no longer belongs to this checkout');
    return targetRoot;
  }

  private async startingTree(lease: OpenLease, baseCommit: string): Promise<string> {
    const worktree = lease.marker.worktreePath;
    const commitPath = path.join(lease.metadataPath, BASELINE_COMMIT);
    if (await lstatOrNull(commitPath)) {
      const commit = (await readFile(commitPath, 'utf8')).trim();
      if (!OBJECT_ID.test(commit)) throw new ExecutionEnvironmentError('baseline_missing', 'the Run has an invalid baseline commit');
      return trimmed(await this.git(worktree, ['rev-parse', '--verify', `${commit}^{tree}`]));
    }
    const baselinePatch = path.join(lease.metadataPath, BASELINE_PATCH);
    const baseline = await readFile(baselinePatch).catch(() => null);
    if (!baseline) throw new ExecutionEnvironmentError('baseline_missing', 'this Run worktree has no record of its starting files; review its changes by hand or discard it');
    return this.withScratchIndex(lease.metadataPath, null, async (env) => {
      await this.git(worktree, ['read-tree', baseCommit], env);
      if (baseline.byteLength > 0) await this.git(worktree, ['apply', '--cached', '--binary', '--whitespace=nowarn', baselinePatch], env);
      return trimmed(await this.git(worktree, ['write-tree'], env));
    });
  }

  /**
   * The Run's starting tree (from its pinned commit or legacy patch) and its tree now,
   * the files between them, the ones it created, and the ones under a file in
   * the checkout. Refuses a Run that would write through or point a symlink
   * outside the checkout.
   */
  private async changes(lease: OpenLease, baseCommit: string, targetRoot: string, writable = lease.marker.writable): Promise<{ from: string; to: string; files: WorktreeChangedFile[]; created: string[]; blocked: string[] }> {
    const worktree = lease.marker.worktreePath;
    const from = await this.startingTree(lease, baseCommit);
    const to = await this.treeOf(worktree, lease.metadataPath);
    const raw = splitNull(await this.git(worktree, ['diff-tree', '--no-renames', '-r', '-z', from, to]));
    if (writable) {
      const outside = raw.filter((file, index) => index % 2 === 1 && !writable.some((folder) => folderWithin(file, folder))).slice(0, 10);
      if (outside.length) throw new ExecutionEnvironmentError('unsupported_change', `changes outside writable folders: ${outside.join(', ')}`, outside);
    }
    const created: string[] = [];
    const blocked: string[] = [];
    const symlinks = new Map<string, string>();
    for (let index = 0; index + 1 < raw.length; index += 2) {
      // ":<old mode> <new mode> <old id> <new id> <status>", then the path.
      const [, newMode, , newId, status] = raw[index].slice(1).split(' ');
      const filePath = raw[index + 1];
      if (!await parentsAreDirectories(targetRoot, filePath)) blocked.push(filePath);
      if (status === 'A') created.push(filePath);
      if (newMode === GITLINK_MODE) throw new ExecutionEnvironmentError('unsupported_change', `the Run added a nested Git repository at ${filePath}`);
      if (newMode === SYMLINK_MODE) symlinks.set(filePath, (await this.git(worktree, ['cat-file', 'blob', newId])).toString('utf8'));
    }
    const runSymlinks = new Set([...symlinks.keys()].map(foldPath));
    for (const [filePath, target] of symlinks) {
      if (!await symlinkStaysInside(targetRoot, filePath, target, runSymlinks)) {
        throw new ExecutionEnvironmentError('symlink_escape', `the Run's symlink ${filePath} points outside the checkout or through another symlink`);
      }
    }
    const files = splitNull(await this.git(worktree, ['diff-tree', '--no-renames', '-r', '-z', '--numstat', from, to])).map((entry) => {
      const [added, removed, ...name] = entry.split('\t');
      return { path: name.join('\t'), added: Number(added) || 0, removed: Number(removed) || 0 };
    });
    return { from, to, files, created, blocked };
  }

  /**
   * The Run's files that the checkout has changed outside its index: edited,
   * deleted or of another type in the working tree, already in the checkout
   * (untracked or ignored, say) where the Run creates them, or under a file there.
   */
  private async locallyChanged(targetRoot: string, change: { files: WorktreeChangedFile[]; created: string[]; blocked: string[] }): Promise<Set<string>> {
    const touched = new Set(change.files.map((file) => file.path));
    const local = new Set<string>(change.blocked);
    // "XY path", then the original path when X or Y is a rename or copy; Y is the working tree against the index.
    const entries = splitNull(await this.git(targetRoot, ['status', '--porcelain=v1', '-z', '--untracked-files=no']));
    for (let index = 0; index < entries.length; index += 1) {
      const [x, y] = entries[index];
      const paths = [entries[index].slice(3)];
      const original = 'RC'.includes(x) || 'RC'.includes(y) ? entries[index += 1] : undefined;
      if (y === ' ') continue;
      if (y === 'R' && original !== undefined) paths.push(original);
      for (const filePath of paths) if (touched.has(filePath)) local.add(filePath);
    }
    for (const filePath of change.created) {
      const absolute = path.resolve(targetRoot, filePath);
      if (!isWithinRoot(absolute, targetRoot)) throw new ExecutionEnvironmentError('path_escape', `the Run's path ${filePath} escapes the checkout`);
      if (await exists(absolute)) local.add(filePath);
    }
    return local;
  }

  /** Whether a patch takes on a scratch copy of the checkout's index: there --3way reports a conflict by its exit status and leaves the checkout alone. */
  private async appliesCleanly(targetRoot: string, targetIndex: string, scratchDirectory: string, patchPath: string): Promise<boolean> {
    return this.withScratchIndex(scratchDirectory, targetIndex,
      (env) => this.git(targetRoot, ['apply', '--3way', '--cached', '--binary', patchPath], env).then(() => true, () => false));
  }

  /** A worktree's files as they are now, tracked or not, as a tree; a scratch index keeps the worktree's own index as it is. */
  private async treeOf(worktree: string, scratchDirectory: string): Promise<string> {
    const index = path.resolve(worktree, trimmed(await this.git(worktree, ['rev-parse', '--git-path', 'index'])));
    return this.withScratchIndex(scratchDirectory, index, async (env) => {
      await this.git(worktree, ['add', '-A'], env);
      return trimmed(await this.git(worktree, ['write-tree'], env));
    });
  }

  private async withScratchIndex<T>(directory: string, seed: string | null, run: (env: Record<string, string>) => Promise<T>): Promise<T> {
    const file = path.join(directory, `scratch-${randomUUID()}.index`);
    try {
      if (seed) await copyFile(seed, file).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
      return await run({ GIT_INDEX_FILE: file });
    } finally {
      await rm(file, { force: true });
      await rm(`${file}.lock`, { force: true });
    }
  }

  /** Once the changes are in, the worktree goes; failing that does not undo Apply, and it stays until the Run's resources are cleaned up. */
  private async removeQuietly(lease: OpenLease): Promise<void> {
    await removeLeasedWorktree(this.git, lease.marker, lease.metadataPath).catch(() => undefined);
  }
}

class GitWorktreeLease implements ExecutionEnvironmentLease {
  readonly access = 'read_write' as const;
  readonly snapshot;

  constructor(
    private readonly git: GitCommandRunner,
    private readonly marker: LeaseMarker,
    private readonly metadataPath: string,
    private readonly worktreesRoot: string,
    private readonly leasesRoot: string,
    snapshotHash: string,
    workspaceId: string,
    createdAt: number,
    readonly provenance: ExecutionEnvironmentProvenanceV1,
    readonly buildChangeSet: () => Promise<GitChangeSetRefV1>,
  ) {
    this.snapshot = { version: 1 as const, kind: 'git_worktree' as const, access: this.access, cwd: marker.worktreePath, ...(marker.writable && { writable: marker.writable }), sourceWorkspaceId: workspaceId, ...(provenance.base === 'head' ? { base: provenance.base } : {}), ...(provenance.baseRef ? { baseRef: provenance.baseRef } : {}), baseCommit: provenance.baseCommit!, snapshotHash, createdAt };
  }

  get leaseId(): string { return this.marker.leaseId; }
  get ownerRunId(): string { return this.marker.ownerRunId; }

  async cleanup(requestingRunId: string): Promise<{ removed: boolean }> {
    if (requestingRunId !== this.ownerRunId) throw new ExecutionEnvironmentError('lease_owner_mismatch', 'worktree lease belongs to another Run');
    const metadataCanonicalParent = await realpath(path.dirname(this.metadataPath));
    if (!isWithinRoot(metadataCanonicalParent, this.leasesRoot) || !isWithinRoot(this.marker.worktreePath, this.worktreesRoot)) throw new ExecutionEnvironmentError('path_escape', 'lease cleanup path escaped its configured root');
    const markerPath = path.join(this.metadataPath, 'lease.json');
    if (!await exists(markerPath)) {
      if (!await exists(this.marker.worktreePath)) return { removed: false };
      throw new ExecutionEnvironmentError('lease_owner_mismatch', 'worktree exists without its ownership marker');
    }
    let persisted: LeaseMarker;
    try { persisted = JSON.parse(await readFile(markerPath, 'utf8')) as LeaseMarker; }
    catch { throw new ExecutionEnvironmentError('lease_owner_mismatch', 'worktree ownership marker is invalid'); }
    if (persisted.version !== 1 || persisted.leaseId !== this.leaseId || persisted.ownerRunId !== requestingRunId || persisted.worktreePath !== this.marker.worktreePath) {
      throw new ExecutionEnvironmentError('lease_owner_mismatch', 'worktree ownership marker does not match the cleanup request');
    }
    return removeLeasedWorktree(this.git, this.marker, this.metadataPath);
  }
}
