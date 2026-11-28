import { afterEach, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AgentPolicyCategory, AgentPolicyDecision } from 'michi-shared';
import {
  DefaultExecutionEnvironmentProvider,
  ExecutionEnvironmentError,
  type PrepareExecutionEnvironmentInput,
} from '../src/agents/runs/executionEnvironment';
import { GitWorktreeEnvironment, type GitCommandRunner } from '../src/agents/runs/gitWorktreeEnvironment';

let root: string;
let repo: string;
let dataRoot: string;

function git(cwd: string, ...args: string[]): Buffer {
  return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
}

function write(relativePath: string, content: string | Buffer): void {
  const absolute = path.join(repo, relativePath);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, content);
}

function initRepository(): void {
  fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'michi-test@example.com');
  git(repo, 'config', 'user.name', 'Michi Test');
  write('.gitignore', 'ignored.txt\n.env\n*.pem\n');
  write('staged.txt', 'base staged\n');
  write('unstaged.txt', 'base unstaged\n');
  write('binary.bin', Buffer.from([0, 1, 2, 3, 4]));
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'base');
}

const readPolicy = {
  version: 1 as const, preset: 'research' as const,
  categories: { [AgentPolicyCategory.FilesystemWrite]: AgentPolicyDecision.Deny, [AgentPolicyCategory.ShellExec]: AgentPolicyDecision.Deny },
  maxDelegationDepth: 0, maxConcurrentRuns: 1, maxWallTimeMs: 60_000, maxAttempts: 1,
};
const writePolicy = {
  ...readPolicy, preset: 'build' as const,
  categories: { [AgentPolicyCategory.FilesystemWrite]: AgentPolicyDecision.Allow, [AgentPolicyCategory.ShellExec]: AgentPolicyDecision.Allow },
};

function input(runId: string, request: PrepareExecutionEnvironmentInput['request'] = { version: 1, kind: 'git_worktree' }): PrepareExecutionEnvironmentInput {
  return { runId, workspaceId: 'workspace-1', workspaceCwd: repo, request, permissionPolicy: writePolicy };
}

function environment(ids = ['lease-1']): { worktrees: GitWorktreeEnvironment; provider: DefaultExecutionEnvironmentProvider } {
  let index = 0;
  const worktrees = new GitWorktreeEnvironment({ dataRoot, now: () => 1234, nextId: () => ids[index++] ?? `lease-${index}` });
  return { worktrees, provider: new DefaultExecutionEnvironmentProvider({ worktrees, now: () => 1234 }) };
}

function errorCode(error: unknown): string | undefined {
  return error instanceof ExecutionEnvironmentError ? error.code : undefined;
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'michi-worktree-test-')));
  repo = path.join(root, 'source');
  dataRoot = path.join(root, 'michi-data');
  initRepository();
});

afterEach(() => {
  try { git(repo, 'worktree', 'prune'); } catch { /* repository may be intentionally conflicted or absent */ }
  fs.rmSync(root, { recursive: true, force: true });
});

describe('GitWorktreeEnvironment', () => {
  test('nested workspace scopes govern both live and persisted worktree changes', async () => {
    write('pkg/README', 'base');
    const { provider, worktrees } = environment();
    const lease = await provider.prepare({ ...input('scoped', { version: 1, kind: 'git_worktree', writable: ['docs'] }),
      workspaceCwd: path.join(repo, 'pkg') });
    const cwd = lease.snapshot.cwd;
    assert.deepEqual(lease.snapshot.writable, ['pkg/docs']);
    assert.ok(fs.statSync(path.join(cwd, 'pkg/docs')).isDirectory());
    writeIn(cwd, 'pkg/docs/index.md', 'change');
    assert.deepEqual((await lease.buildChangeSet())?.changedFiles, ['pkg/docs/index.md']);
    fs.unlinkSync(path.join(cwd, 'staged.txt'));
    for (const collect of [lease.buildChangeSet, () => worktrees.buildChangeSet(lease.snapshot)]) {
      await assert.rejects(collect, { code: 'unsupported_change', message: /staged\.txt/ });
    }
  });

  test('the handoff cherry-picks exactly the Run delta onto a clean integration worktree', async () => {
    const initial = Array.from({ length: 24 }, (_, i) => `line ${i}\n`).join('');
    write('unstaged.txt', initial);
    git(repo, 'commit', '-am', 'multiline base');
    write('staged.txt', 'inherited staged\n');
    git(repo, 'add', 'staged.txt');
    write('unstaged.txt', initial.replace('line 0\n', 'inherited edit\n'));
    write('draft.txt', 'inherited untracked\n');
    const { provider, worktrees } = environment();
    const lease = await provider.prepare(input('run-result'));
    const cwd = lease.snapshot.cwd;
    const target = { worktreePath: cwd, baseCommit: lease.snapshot.baseCommit!, targetCwd: repo };
    writeIn(cwd, 'committed.txt', 'Run commit\n');
    git(cwd, 'add', '-A'); // The worker accidentally committed the checkout's inherited changes too.
    git(cwd, 'commit', '-m', 'worker checkpoint');
    writeIn(cwd, 'unstaged.txt', fs.readFileSync(path.join(cwd, 'unstaged.txt'), 'utf8').replace('line 20\n', 'Run edit\n'));
    writeIn(cwd, 'staged-output.txt', 'initial staged contents\n');
    git(cwd, 'add', 'staged-output.txt');
    writeIn(cwd, 'staged-output.txt', 'final contents\n');
    fs.writeFileSync(path.join(cwd, 'new.bin'), Buffer.from([0, 255, 2]));
    fs.unlinkSync(path.join(cwd, 'binary.bin'));
    const indexBytes = (checkout: string) => fs.readFileSync(git(checkout, 'rev-parse', '--path-format=absolute', '--git-path', 'index').toString().trim());
    const heads = [git(repo, 'rev-parse', 'HEAD'), git(cwd, 'rev-parse', 'HEAD')];
    const indexes = [indexBytes(repo), indexBytes(cwd)];
    const result = await worktrees.gitHandoff(target, 'run-result', null);
    assert.equal(result.status, 'ready');
    assert.deepEqual([git(repo, 'rev-parse', 'HEAD'), git(cwd, 'rev-parse', 'HEAD')], heads);
    assert.deepEqual([indexBytes(repo), indexBytes(cwd)], indexes);
    assert.deepEqual(split(git(repo, 'diff-tree', '-r', '--no-commit-id', '--name-only', '-z', result.commitId)),
      ['binary.bin', 'committed.txt', 'new.bin', 'staged-output.txt', 'unstaged.txt']);
    writeIn(cwd, 'late.txt', 'after completion\n');
    assert.deepEqual(await environment().worktrees.gitHandoff(target, 'run-result', null), result);
    git(repo, 'gc', '--prune=now'); // The result must stay reachable for as long as the lease exists.
    const integration = path.join(root, 'integration');
    git(repo, 'worktree', 'add', '--detach', integration, target.baseCommit);
    git(integration, 'cherry-pick', result.commitId);
    assert.equal(fs.readFileSync(path.join(integration, 'staged.txt'), 'utf8'), 'base staged\n');
    assert.equal(fs.readFileSync(path.join(integration, 'unstaged.txt'), 'utf8'), initial.replace('line 20\n', 'Run edit\n'));
    assert.equal(fs.readFileSync(path.join(integration, 'staged-output.txt'), 'utf8'), 'final contents\n');
    assert.deepEqual(fs.readFileSync(path.join(integration, 'new.bin')), Buffer.from([0, 255, 2]));
    assert.equal(fs.existsSync(path.join(integration, 'draft.txt')), false);
    await lease.cleanup('run-result');
    assert.deepEqual(await worktrees.gitHandoff(target, 'run-result', null),
      { status: 'unavailable', reason: 'The Run worktree has been removed.' });
    git(repo, 'gc', '--prune=now');
    assert.throws(() => git(repo, 'cat-file', '-e', result.commitId), 'no permanent handoff ref after cleanup');
  });

  test('unchanged, unrecorded, and review-only worktrees never publish a commit', async () => {
    write('draft.txt', 'inherited draft');
    const { provider, worktrees } = environment(['none', 'legacy']);
    const lease = await provider.prepare(input('run-a'));
    const target = { worktreePath: lease.snapshot.cwd, baseCommit: lease.snapshot.baseCommit!, targetCwd: repo };
    assert.deepEqual(await worktrees.gitHandoff(target, 'run-a', null), { status: 'no_changes' });
    assert.equal(git(repo, 'for-each-ref', 'refs/michi/agent-runs').length, 0);
    const legacy = await provider.prepare(input('run-b'));
    target.worktreePath = legacy.snapshot.cwd;
    fs.unlinkSync(path.join(dataRoot, 'agent-runs', 'environment-leases', legacy.leaseId, 'baseline.commit'));
    writeIn(target.worktreePath, 'output.txt', 'result');
    assert.deepEqual(await worktrees.gitHandoff(target, 'run-b', 'partial'),
      { status: 'review_only', reason: 'partial', worktreePath: target.worktreePath });
    const unavailable = await worktrees.gitHandoff(target, 'run-b', null);
    assert.equal(unavailable.status, 'unavailable');
    assert.equal(unavailable.worktreePath, target.worktreePath);
    assert.match(unavailable.reason, /starting files/);
    assert.equal(git(repo, 'for-each-ref', 'refs/michi/agent-runs').length, 0);
  });

  test('handoff enforces the same symlink and gitlink checks as Apply before pinning any commit', async () => {
    const { provider, worktrees } = environment();
    const lease = await provider.prepare(input('run-unsupported'));
    const cwd = lease.snapshot.cwd;
    const target = { worktreePath: cwd, baseCommit: lease.snapshot.baseCommit!, targetCwd: repo };
    fs.symlinkSync('../outside', path.join(cwd, 'link'));
    const symlink = await worktrees.gitHandoff(target, 'run-unsupported', null);
    assert.equal(symlink.status, 'unavailable');
    assert.match(symlink.reason, /symlink/);
    fs.unlinkSync(path.join(cwd, 'link'));
    git(cwd, 'clone', '-q', '--local', repo, 'nested');
    const gitlink = await worktrees.gitHandoff(target, 'run-unsupported', null);
    assert.equal(gitlink.status, 'unavailable');
    assert.match(gitlink.reason, /nested Git repository/);
    assert.equal(git(repo, 'for-each-ref', 'refs/michi/agent-runs').length, 0);
    assert.equal(git(repo, 'status', '--porcelain').length, 0);
  });

  test('a named branch, annotated tag and commit start clean at the same commit', async () => {
    const commit = git(repo, 'rev-parse', 'HEAD').toString().trim();
    git(repo, 'branch', 'feat/review');
    git(repo, 'tag', '-a', 'v1', '-m', 'release');
    write('staged.txt', 'later commit');
    git(repo, 'commit', '-am', 'advance main');
    write('staged.txt', 'staged edit');
    git(repo, 'add', 'staged.txt');
    write('unstaged.txt', 'unstaged edit');
    write('draft.txt', 'untracked edit');

    const { provider } = environment();
    const hashes = new Set<string>();
    for (const baseRef of ['feat/review', 'v1', commit]) {
      const lease = await provider.prepare(input('run-ref', { version: 1, kind: 'git_worktree', baseRef }));
      for (const metadata of [lease.snapshot, lease.provenance]) {
        assert.equal(metadata.base, 'head');
        assert.equal(metadata.baseRef, baseRef);
        assert.equal(metadata.baseCommit, commit);
      }
      assert.equal(git(lease.snapshot.cwd, 'rev-parse', 'HEAD').toString().trim(), commit);
      assert.equal(git(lease.snapshot.cwd, 'status', '--porcelain').length, 0);
      hashes.add(lease.snapshot.snapshotHash);
      await lease.cleanup('run-ref');
    }
    assert.equal(hashes.size, 1);
  });

  test('unknown and invalid refs fail before a worktree is created', async () => {
    const { provider } = environment();
    const before = git(repo, 'worktree', 'list', '--porcelain');
    const prepare = (baseRef: string) => provider.prepare(input('run-ref', { version: 1, kind: 'git_worktree', baseRef }));
    await assert.rejects(() => prepare('feat/missing'), {
      code: 'base_ref_not_found', message: 'no branch, tag or commit named feat/missing in this repository',
    });
    for (const baseRef of ['-x', 'a..b']) await assert.rejects(() => prepare(baseRef), /invalid worktree baseRef/);
    assert.deepEqual(git(repo, 'worktree', 'list', '--porcelain'), before);
    assert.deepEqual(fs.readdirSync(path.join(dataRoot, 'agent-runs', 'worktrees')), []);
  });

  test('a head worktree excludes checkout edits and applies only its own change', async () => {
    write('staged.txt', 'other staged edit');
    git(repo, 'add', 'staged.txt');
    write('unstaged.txt', 'other unstaged edit');
    write('untracked.txt', 'other untracked file');
    const before = git(repo, 'status', '--porcelain');
    const { provider, worktrees } = environment();
    const lease = await provider.prepare(input('run-head', { version: 1, kind: 'git_worktree', base: 'head' }));
    const worktreePath = lease.snapshot.cwd;
    assert.equal(lease.snapshot.base, 'head');
    assert.equal(lease.provenance.base, 'head');
    assert.equal(git(worktreePath, 'status', '--porcelain').length, 0);
    assert.equal(fs.readFileSync(path.join(worktreePath, 'staged.txt'), 'utf8'), 'base staged\n');
    assert.equal(fs.readFileSync(path.join(worktreePath, 'unstaged.txt'), 'utf8'), 'base unstaged\n');
    assert.equal(fs.existsSync(path.join(worktreePath, 'untracked.txt')), false);
    const baseline = fs.readFileSync(path.join(dataRoot, 'agent-runs', 'environment-leases', lease.leaseId, 'baseline.commit'), 'utf8');
    assert.deepEqual(git(repo, 'rev-parse', `${baseline}^{tree}`), git(repo, 'rev-parse', 'HEAD^{tree}'));
    const target = { worktreePath, baseCommit: lease.snapshot.baseCommit!, targetCwd: repo };
    assert.deepEqual(await worktrees.listChanges(target), []);
    fs.writeFileSync(path.join(worktreePath, 'own.txt'), 'own change');
    assert.equal((await worktrees.applyChanges(target)).status, 'applied');
    assert.equal(fs.readFileSync(path.join(repo, 'own.txt'), 'utf8'), 'own change');
    assert.deepEqual(git(repo, 'status', '--porcelain', '--', ':!own.txt'), before);
  });

  test('pins the starting tree when an inherited binary patch exceeds the Git output limit', async () => {
    const maxOutputBytes = 4096;
    const binary = randomBytes(maxOutputBytes);
    binary[0] = 0;
    write('inherited.bin', binary);
    const worktrees = new GitWorktreeEnvironment({ dataRoot, maxOutputBytes });
    const lease = await worktrees.prepareWorktree(input('run-binary'));
    const worktreePath = lease.snapshot.cwd;
    const baseCommit = lease.snapshot.baseCommit!;
    const metadataPath = path.join(dataRoot, 'agent-runs', 'environment-leases', lease.leaseId);
    const commit = fs.readFileSync(path.join(metadataPath, 'baseline.commit'), 'utf8');
    const ref = `refs/michi/agent-run-baselines/${createHash('sha256').update(worktreePath).digest('hex')}`;
    assert.equal(git(repo, 'rev-parse', '--verify', ref).toString().trim(), commit);
    assert.equal(git(repo, 'rev-parse', `${commit}^`).toString().trim(), baseCommit);
    assert.ok(git(repo, 'diff-tree', '-r', '-p', '--binary', '--full-index', baseCommit, `${commit}^{tree}`).length > maxOutputBytes);
    assert.equal(fs.existsSync(path.join(metadataPath, 'baseline.patch')), false);
    writeIn(worktreePath, 'result.txt', 'Run edit\n');
    assert.deepEqual(await worktrees.listChanges({ worktreePath, baseCommit, targetCwd: repo }),
      [{ path: 'result.txt', added: 1, removed: 0 }]);
    assert.deepEqual(await worktrees.discardWorktree(worktreePath), { removed: true });
    assert.equal(git(repo, 'for-each-ref', ref).length, 0);
  });

  test('reads a legacy checkout baseline patch and reports a missing baseline', async () => {
    write('draft.txt', 'inherited draft\n');
    const { worktrees } = environment();
    const lease = await worktrees.prepareWorktree(input('run-legacy'));
    const target = { worktreePath: lease.snapshot.cwd, baseCommit: lease.snapshot.baseCommit!, targetCwd: repo };
    const metadataPath = path.join(dataRoot, 'agent-runs', 'environment-leases', lease.leaseId);
    const commitPath = path.join(metadataPath, 'baseline.commit');
    const patchPath = path.join(metadataPath, 'baseline.patch');
    const commit = fs.readFileSync(commitPath, 'utf8');
    fs.writeFileSync(patchPath, git(repo, 'diff-tree', '-r', '-p', '--binary', '--full-index', target.baseCommit, `${commit}^{tree}`));
    fs.unlinkSync(commitPath);
    writeIn(target.worktreePath, 'result.txt', 'Run edit\n');
    assert.deepEqual(await worktrees.listChanges(target), [{ path: 'result.txt', added: 1, removed: 0 }]);
    fs.unlinkSync(patchPath);
    await assert.rejects(worktrees.listChanges(target), (error) => errorCode(error) === 'baseline_missing');
  });

  test('reproduces staged, unstaged, binary, and safe untracked state outside the Parent repository', async () => {
    write('staged.txt', 'staged change\n');
    git(repo, 'add', 'staged.txt');
    write('unstaged.txt', 'unstaged change\n');
    write('binary.bin', Buffer.from([9, 8, 0, 7, 6, 5]));
    write('nested/untracked.txt', 'untracked\n');
    write('ignored.txt', 'ignored\n');
    write('.env', 'TOKEN=secret\n');
    write('id_rsa', 'also secret\n');
    const parentStatus = git(repo, 'status', '--porcelain=v1', '-z').toString('hex');
    const { provider } = environment();

    const lease = await provider.prepare(input('run-1'));
    assert.equal(lease.snapshot.kind, 'git_worktree');
    assert.ok(path.relative(repo, lease.snapshot.cwd).startsWith('..'));
    assert.equal(fs.readFileSync(path.join(lease.snapshot.cwd, 'staged.txt'), 'utf8'), 'staged change\n');
    assert.equal(fs.readFileSync(path.join(lease.snapshot.cwd, 'unstaged.txt'), 'utf8'), 'unstaged change\n');
    assert.deepEqual(fs.readFileSync(path.join(lease.snapshot.cwd, 'binary.bin')), Buffer.from([9, 8, 0, 7, 6, 5]));
    assert.equal(fs.readFileSync(path.join(lease.snapshot.cwd, 'nested/untracked.txt'), 'utf8'), 'untracked\n');
    assert.equal(fs.existsSync(path.join(lease.snapshot.cwd, 'ignored.txt')), false);
    assert.equal(fs.existsSync(path.join(lease.snapshot.cwd, '.env')), false);
    assert.equal(fs.existsSync(path.join(lease.snapshot.cwd, 'id_rsa')), false);
    assert.ok(lease.provenance.skippedSensitivePaths.includes('id_rsa'));
    assert.match(lease.provenance.stagedPatchHash!, /^[a-f0-9]{64}$/);
    assert.match(lease.provenance.unstagedPatchHash!, /^[a-f0-9]{64}$/);
    assert.match(lease.snapshot.snapshotHash, /^[a-f0-9]{64}$/);
    assert.ok(split(git(lease.snapshot.cwd, 'diff', '--cached', '--name-only', '-z')).includes('staged.txt'));
    assert.ok(split(git(lease.snapshot.cwd, 'diff', '--name-only', '-z')).includes('unstaged.txt'));
    assert.equal(git(repo, 'status', '--porcelain=v1', '-z').toString('hex'), parentStatus);

    writeIn(lease.snapshot.cwd, 'agent-output.txt', 'result\n');
    const changeSet = await lease.buildChangeSet();
    assert.ok(changeSet?.changedFiles.includes('agent-output.txt'));
    assert.equal(changeSet?.worktreeId, lease.leaseId);
    assert.match(changeSet?.snapshotHash ?? '', /^[a-f0-9]{64}$/);
    assert.deepEqual(await lease.cleanup('run-1'), { removed: true });
    assert.deepEqual(await lease.cleanup('run-1'), { removed: false });
    assert.equal(git(repo, 'status', '--porcelain=v1', '-z').toString('hex'), parentStatus);
  });

  test('creates unique concurrent leases and ownership-checked cleanup', async () => {
    const { provider } = environment(['lease-a', 'lease-b']);
    const [first, second] = await Promise.all([provider.prepare(input('run-a')), provider.prepare(input('run-b'))]);
    assert.notEqual(first.snapshot.cwd, second.snapshot.cwd);
    writeIn(first.snapshot.cwd, 'only-a.txt', 'a');
    assert.equal(fs.existsSync(path.join(second.snapshot.cwd, 'only-a.txt')), false);
    await assert.rejects(first.cleanup('run-b'), (error) => errorCode(error) === 'lease_owner_mismatch');
    assert.equal(fs.existsSync(first.snapshot.cwd), true);
    await first.cleanup('run-a');
    await second.cleanup('run-b');
  });

  test('uses a worktree for Git writes and writes in place only for a writable non-Git workspace', async () => {
    const { provider } = environment(['lease-auto']);
    const readLease = await provider.prepare({ ...input('read-run', { version: 1, kind: 'auto' }), permissionPolicy: readPolicy });
    assert.equal(readLease.snapshot.kind, 'shared_workspace');
    assert.equal(readLease.access, 'read_only');
    assert.equal(readLease.snapshot.access, 'read_only', 'the snapshot keeps it for recovery');
    const writeLease = await provider.prepare(input('write-run', { version: 1, kind: 'auto' }));
    assert.equal(writeLease.snapshot.kind, 'git_worktree');
    assert.equal(writeLease.snapshot.access, 'read_write');
    await writeLease.cleanup('write-run');

    const nonGit = path.join(root, 'plain');
    fs.mkdirSync(nonGit);
    const plain = await provider.prepare({ ...input('non-git', { version: 1, kind: 'auto' }), workspaceCwd: nonGit });
    assert.equal(plain.snapshot.kind, 'shared_workspace');
    assert.equal(plain.access, 'read_write');
    assert.equal(plain.snapshot.cwd, fs.realpathSync(nonGit));
    await assert.rejects(provider.prepare({ ...input('denied', { version: 1, kind: 'shared_workspace', access: 'read_write' }), permissionPolicy: readPolicy }), (error) => errorCode(error) === 'permission_denied');
    const explicit = await provider.prepare(input('explicit', { version: 1, kind: 'shared_workspace', access: 'read_write' }));
    assert.equal(explicit.snapshot.kind, 'shared_workspace');
    assert.equal(explicit.access, 'read_write');
    assert.equal(explicit.snapshot.access, 'read_write');
  });

  test('rejects unresolved merges, path IDs, and symlink escapes', async () => {
    git(repo, 'checkout', '-q', '-b', 'side');
    write('staged.txt', 'side\n'); git(repo, 'add', 'staged.txt'); git(repo, 'commit', '-q', '-m', 'side');
    git(repo, 'checkout', '-q', 'main');
    write('staged.txt', 'main\n'); git(repo, 'add', 'staged.txt'); git(repo, 'commit', '-q', '-m', 'main');
    assert.throws(() => git(repo, 'merge', 'side'), /Command failed/);
    const { provider } = environment();
    await assert.rejects(provider.prepare(input('conflict')), (error) => errorCode(error) === 'unresolved_merge');
    git(repo, 'merge', '--abort');

    const outside = path.join(root, 'outside.txt'); fs.writeFileSync(outside, 'outside');
    fs.symlinkSync(outside, path.join(repo, 'escape-link'));
    await assert.rejects(provider.prepare(input('symlink')), (error) => errorCode(error) === 'symlink_escape');
    fs.unlinkSync(path.join(repo, 'escape-link'));
    const bad = new GitWorktreeEnvironment({ dataRoot, nextId: () => '../escape' });
    await assert.rejects(bad.prepareWorktree(input('safe-run')), (error) => errorCode(error) === 'path_escape');
    const inRepository = new GitWorktreeEnvironment({ dataRoot: path.join(repo, '.michi'), nextId: () => 'lease-inside' });
    await assert.rejects(inRepository.prepareWorktree(input('inside-run')), (error) => errorCode(error) === 'path_escape');
    assert.equal(fs.existsSync(path.join(repo, '.michi')), false);
  });

  for (const failure of ['commit-tree', 'baseline.commit']) {
    test(`cleans up a failed baseline snapshot at ${failure}`, async () => {
      const leaseId = 'lease-fail';
      const metadataPath = path.join(dataRoot, 'agent-runs', 'environment-leases', leaseId);
      const runner: GitCommandRunner = async (cwd, args, env) => {
        if (args[0] === 'commit-tree') {
          if (failure === 'commit-tree') throw new Error('synthetic commit failure');
          fs.mkdirSync(path.join(metadataPath, 'baseline.commit'));
        }
        return execFileSync('git', args, { cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
      };
      const worktrees = new GitWorktreeEnvironment({ dataRoot, nextId: () => leaseId, git: runner });
      const registrations = git(repo, 'worktree', 'list', '--porcelain');
      await assert.rejects(worktrees.prepareWorktree(input('run-fail')), {
        code: 'snapshot_failed', message: "could not record the Run's starting files",
      });
      assert.deepEqual(git(repo, 'worktree', 'list', '--porcelain'), registrations);
      assert.deepEqual(fs.readdirSync(path.join(dataRoot, 'agent-runs', 'worktrees')), []);
      assert.equal(fs.existsSync(metadataPath), false);
      assert.equal(git(repo, 'for-each-ref', 'refs/michi/agent-run-baselines').length, 0);
    });
  }

  test('turns patch application failure into a structured error and removes partial resources', async () => {
    write('unstaged.txt', 'will fail\n');
    const runner: GitCommandRunner = async (cwd, args) => {
      if (args[0] === 'apply') throw new Error('synthetic patch failure');
      return git(cwd, ...args);
    };
    const worktrees = new GitWorktreeEnvironment({ dataRoot, nextId: () => 'lease-fail', git: runner });
    const provider = new DefaultExecutionEnvironmentProvider({ worktrees });
    const parentStatus = git(repo, 'status', '--porcelain=v1', '-z').toString('hex');
    await assert.rejects(provider.prepare(input('run-fail')), (error) => errorCode(error) === 'patch_failed');
    assert.equal(fs.existsSync(path.join(dataRoot, 'agent-runs', 'worktrees', 'run-fail-lease-fail')), false);
    assert.equal(fs.existsSync(path.join(dataRoot, 'agent-runs', 'environment-leases', 'lease-fail')), false);
    assert.equal(git(repo, 'status', '--porcelain=v1', '-z').toString('hex'), parentStatus);
    const bounded = new GitWorktreeEnvironment({ dataRoot, nextId: () => 'lease-bounded', git: runner, maxOutputBytes: 8 });
    await assert.rejects(bounded.prepareWorktree(input('run-bounded')), (error) => errorCode(error) === 'snapshot_failed');
  });
});

function split(buffer: Buffer): string[] { return buffer.toString('utf8').split('\0').filter(Boolean); }
function writeIn(cwd: string, relativePath: string, content: string): void {
  const absolute = path.join(cwd, relativePath); fs.mkdirSync(path.dirname(absolute), { recursive: true }); fs.writeFileSync(absolute, content);
}
