import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, stat, symlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { DefaultExecutionEnvironmentProvider, type PrepareExecutionEnvironmentInput } from '../src/agents/runs/executionEnvironment';
import { GitWorktreeEnvironment } from '../src/agents/runs/gitWorktreeEnvironment';

let root: string;
let cwd: string;
let provider: DefaultExecutionEnvironmentProvider;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'run-folders-'));
  cwd = path.join(root, 'workspace');
  await mkdir(cwd);
  provider = new DefaultExecutionEnvironmentProvider({ worktrees: new GitWorktreeEnvironment({ dataRoot: root }) });
});
afterEach(() => rm(root, { recursive: true, force: true }));

function prepare(runId: string, request: PrepareExecutionEnvironmentInput['request'], preset: 'build' | 'research' = 'build') {
  return provider.prepare({ runId, workspaceId: 'workspace', workspaceCwd: cwd, request, permissionPolicy: {
    version: 1, preset, categories: {}, maxAttempts: 1, maxConcurrentRuns: 1, maxWallTimeMs: 1000, maxDelegationDepth: 0,
  } });
}
const scoped = (...writable: string[]) => ({ version: 1, kind: 'shared_workspace', access: 'read_write', writable } as const);

test('in-place preparation creates scoped folders and hashes their set', async () => {
  const first = await prepare('first', scoped('docs', 'e2e/specs'));
  assert.deepEqual(first.snapshot.writable, ['docs', 'e2e/specs']);
  for (const folder of first.snapshot.writable) assert.ok((await stat(path.join(cwd, folder))).isDirectory());
  await first.cleanup('first');
  const reversed = await prepare('reversed', scoped('e2e/specs', 'docs'));
  assert.equal(reversed.snapshot.snapshotHash, first.snapshot.snapshotHash);
  await reversed.cleanup('reversed');
  assert.notEqual((await prepare('one', scoped('docs'))).snapshot.snapshotHash, first.snapshot.snapshotHash);
});

test('folder creation checks traversal and the deepest existing ancestor before mkdir', async () => {
  await symlink(root, path.join(cwd, 'outside'));
  await assert.rejects(prepare('escape', scoped('../escaped')), { code: 'path_escape' });
  await assert.rejects(prepare('link', scoped('docs', 'outside/missing/deep')), { code: 'symlink_escape' });
  await assert.rejects(stat(path.join(root, 'missing')), { code: 'ENOENT' });
  await assert.rejects(stat(path.join(cwd, 'docs')), { code: 'ENOENT' });
});

test('overlapping live leases compare real paths and only the owning lease releases its folders', async () => {
  const first = await prepare('first', scoped('docs/reference'));
  first.bindRunId?.('run-a');
  await symlink('docs', path.join(cwd, 'alias'));
  await assert.rejects(first.cleanup('other'), { code: 'lease_owner_mismatch' });
  for (const folder of ['docs', 'docs/reference', 'alias/reference/topic']) {
    await assert.rejects(prepare('other', scoped(folder)), { code: 'folder_busy', message: /docs.*run-a/ });
  }
  await prepare('sibling', scoped('docs-other'));
  await first.cleanup('first');
  await prepare('other', scoped('docs'));
});

test('shared read-only and auto retain their access and write-policy requirements', async () => {
  const read = await prepare('read', { version: 1, kind: 'shared_workspace', access: 'read_only' });
  const auto = await prepare('auto', { version: 1, kind: 'auto' }, 'research');
  assert.equal(read.access, 'read_only');
  assert.equal(auto.snapshot.snapshotHash, read.snapshot.snapshotHash);
  assert.equal(auto.snapshot.writable, undefined);
  await assert.rejects(prepare('scoped', scoped('docs'), 'research'), { code: 'permission_denied' });
});

test('without Git a Run that writes holds the whole folder in place, and an explicit worktree still needs Git', async () => {
  const whole = { version: 1, kind: 'shared_workspace', access: 'read_write' } as const;
  const first = await prepare('first', { version: 1, kind: 'auto' });
  first.bindRunId?.('run-a');
  assert.deepEqual([first.snapshot.kind, first.access, first.snapshot.writable], ['shared_workspace', 'read_write', undefined]);
  assert.equal(first.snapshot.cwd, await realpath(cwd));
  for (const request of [whole, scoped('docs'), { version: 1, kind: 'auto' } as const]) {
    await assert.rejects(prepare('other', request), { code: 'folder_busy', message: /run-a/ });
  }
  await first.cleanup('first');
  const docs = await prepare('docs', scoped('docs'));
  await assert.rejects(prepare('whole', whole), { code: 'folder_busy' });
  await docs.cleanup('docs');
  assert.equal((await prepare('whole', whole)).snapshot.snapshotHash, first.snapshot.snapshotHash);
  await assert.rejects(prepare('worktree', { version: 1, kind: 'git_worktree' }), { code: 'git_required' });
});
