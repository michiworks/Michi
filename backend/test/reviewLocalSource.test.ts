/**
 * Local review sources against a temporary git repository: the working tree against HEAD, the index
 * and the upstream merge base, a commit, a branch, and an agent turn's paths; rename, binary and
 * untracked detection, blob ids, full-context file diffs, the size cap, and staying inside the
 * workspace when it is a subdirectory of a larger repository.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addedFileDiff, parseUnifiedDiff, REVIEW_MAX_DIFF_LINES } from 'michi-review';
import { localReviewFile, localReviewSource, ReviewError } from 'michi-review';
import { reviewGit } from '../src/services/review/host';
import { turnEditedPaths, workspaceRelative } from '../src/services/review/turnPaths';

function tmp(prefix = 'review-local-'): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function repo(): string {
  const root = tmp();
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.email', 'test@example.com');
  git(root, 'config', 'user.name', 'Test');
  git(root, 'config', 'commit.gpgsign', 'false');
  return root;
}

function write(root: string, file: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), content);
}

function commitAll(root: string, message: string): string {
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', message);
  return git(root, 'rev-parse', 'HEAD');
}

const lines = (count: number, prefix = 'line') => Array.from({ length: count }, (_, i) => `${prefix} ${i + 1}`).join('\n') + '\n';

/** main with a.ts, old.ts (renamed later), gone.ts (deleted later), then working-tree changes of every kind. */
function scenario() {
  const root = repo();
  write(root, 'a.ts', lines(10));
  write(root, 'old.ts', lines(30, 'stable'));
  write(root, 'gone.ts', 'bye\n');
  const first = commitAll(root, 'first');
  write(root, 'a.ts', lines(10).replace('line 5\n', 'line five\n'));
  git(root, 'mv', 'old.ts', 'renamed.ts');
  fs.unlinkSync(path.join(root, 'gone.ts'));
  write(root, 'staged.ts', 'staged\n');
  git(root, 'add', 'staged.ts', 'gone.ts');
  write(root, 'untracked dir/new file.ts', 'one\ntwo\nthree');
  write(root, 'logo.bin', Buffer.from([0x89, 0x50, 0x00, 0x01, 0x02]));
  write(root, '*.ts', 'a file literally named star\n');
  write(root, 'ignored.log', 'ignored\n');
  write(root, '.gitignore', 'ignored.log\n');
  return { root, first };
}

const wt = (against: 'HEAD' | 'staged' | 'upstream') => ({ kind: 'worktree' as const, workspaceId: 'ws1', against });

describe('local review source: working tree', () => {
  test('against HEAD: modified, renamed, deleted, staged, untracked and binary files with counts and blob ids', async () => {
    const { root } = scenario();
    const source = await localReviewSource(wt('HEAD'), { root, git: reviewGit });
    assert.deepEqual(source.threads, []);
    const byPath = new Map(source.files.map((file) => [file.path, file]));
    assert.deepEqual([...byPath.keys()], ['*.ts', '.gitignore', 'a.ts', 'gone.ts', 'logo.bin', 'renamed.ts', 'staged.ts', 'untracked dir/new file.ts']);
    assert.deepEqual(['M', 1, 1], [byPath.get('a.ts')!.status, byPath.get('a.ts')!.additions, byPath.get('a.ts')!.deletions]);
    const renamed = byPath.get('renamed.ts')!;
    assert.equal(renamed.status, 'R');
    assert.equal(renamed.oldPath, 'old.ts');
    assert.equal(renamed.similarity, 100);
    assert.equal(byPath.get('gone.ts')!.status, 'D');
    assert.equal(byPath.get('gone.ts')!.newBlobId, undefined);
    assert.ok(byPath.get('gone.ts')!.oldBlobId);
    assert.deepEqual([byPath.get('staged.ts')!.status, byPath.get('staged.ts')!.additions], ['A', 1]);
    assert.deepEqual([byPath.get('untracked dir/new file.ts')!.status, byPath.get('untracked dir/new file.ts')!.additions], ['A', 3]);
    assert.equal(byPath.get('logo.bin')!.binary, true);
    assert.equal(byPath.has('ignored.log'), false);
    // The new side's blob id is the working file's own hash, so "viewed" lapses when its bytes change.
    assert.equal(byPath.get('a.ts')!.newBlobId, git(root, 'hash-object', 'a.ts'));
    assert.equal(byPath.get('untracked dir/new file.ts')!.newBlobId, git(root, 'hash-object', 'untracked dir/new file.ts'));
    assert.equal(byPath.get('a.ts')!.oldBlobId, git(root, 'rev-parse', 'HEAD:a.ts'));
    assert.equal(source.partial, undefined);
  });

  test('a file diff is full context; renames, untracked and binary files read their own way', async () => {
    const { root } = scenario();
    const diff = await localReviewFile(wt('HEAD'), { root, git: reviewGit }, 'a.ts');
    assert.equal(diff.fullContext, true);
    assert.equal(diff.lines.length, 11);
    assert.deepEqual(diff.lines.slice(3, 7), [
      { t: ' ', o: 4, n: 4, s: 'line 4' },
      { t: '-', o: 5, s: 'line 5' },
      { t: '+', n: 5, s: 'line five' },
      { t: ' ', o: 6, n: 6, s: 'line 6' },
    ]);
    const renamed = await localReviewFile(wt('HEAD'), { root, git: reviewGit }, 'renamed.ts');
    assert.equal(renamed.lines.length, 30, 'the whole file as context, not a delete and an add');
    assert.ok(renamed.lines.every((line) => line.t === ' '));
    const untracked = await localReviewFile(wt('HEAD'), { root, git: reviewGit }, 'untracked dir/new file.ts');
    assert.deepEqual(untracked.lines, [{ t: '+', n: 1, s: 'one' }, { t: '+', n: 2, s: 'two' }, { t: '+', n: 3, s: 'three' }]);
    assert.deepEqual(await localReviewFile(wt('HEAD'), { root, git: reviewGit }, 'logo.bin'), { path: 'logo.bin', lines: [], fullContext: true });
    const star = await localReviewFile(wt('HEAD'), { root, git: reviewGit }, '*.ts');
    assert.deepEqual(star.lines, [{ t: '+', n: 1, s: 'a file literally named star' }], 'a pathspec is literal');
    const deleted = await localReviewFile(wt('HEAD'), { root, git: reviewGit }, 'gone.ts');
    assert.deepEqual(deleted.lines, [{ t: '-', o: 1, s: 'bye' }]);
  });

  test('a path the source does not list is not_found, whatever it names', async () => {
    const { root } = scenario();
    for (const name of ['../etc/passwd', 'ignored.log', 'old.ts', '/etc/passwd', 'missing.ts', ':(top)a.ts']) {
      await assert.rejects(localReviewFile(wt('HEAD'), { root, git: reviewGit }, name), (error: unknown) => error instanceof ReviewError && error.code === 'not_found', name);
    }
  });

  test('staged: the index against HEAD only', async () => {
    const { root } = scenario();
    const source = await localReviewSource(wt('staged'), { root, git: reviewGit });
    assert.deepEqual(source.files.map((file) => [file.path, file.status]), [['gone.ts', 'D'], ['renamed.ts', 'R'], ['staged.ts', 'A']]);
    assert.equal(source.files.find((file) => file.path === 'staged.ts')!.newBlobId, git(root, 'rev-parse', ':staged.ts'));
  });

  test('upstream: the working tree against the merge base with the tracked branch; none tracked is not_found', async () => {
    const { root, first } = scenario();
    await assert.rejects(localReviewSource(wt('upstream'), { root, git: reviewGit }), (error: unknown) => error instanceof ReviewError && error.code === 'not_found');
    git(root, 'stash', '-a', '-q');
    git(root, 'checkout', '-q', '-b', 'feature');
    git(root, 'branch', '-q', '--set-upstream-to', 'main');
    write(root, 'feature.ts', 'feature\n');
    commitAll(root, 'feature work');
    write(root, 'a.ts', 'rewritten\n');
    const source = await localReviewSource(wt('upstream'), { root, git: reviewGit });
    assert.deepEqual(source.files.map((file) => file.path), ['a.ts', 'feature.ts']);
    assert.equal(git(root, 'merge-base', 'HEAD', 'main'), first);
  });

  test('an unborn branch compares against the empty tree; a directory that is not a repository is not_found', async () => {
    const root = repo();
    write(root, 'first.ts', 'x\n');
    git(root, 'add', 'first.ts');
    const source = await localReviewSource(wt('HEAD'), { root, git: reviewGit });
    assert.deepEqual(source.files.map((file) => [file.path, file.status]), [['first.ts', 'A']]);
    await assert.rejects(localReviewSource(wt('HEAD'), { root: tmp(), git: reviewGit }), (error: unknown) => error instanceof ReviewError && error.code === 'not_found');
  });

  test('a workspace inside a larger repository sees only its own directory', async () => {
    const root = repo();
    write(root, 'outside.ts', 'secret\n');
    write(root, 'pkg/inside.ts', 'mine\n');
    commitAll(root, 'init');
    write(root, 'outside.ts', 'secret changed\n');
    write(root, 'pkg/inside.ts', 'mine changed\n');
    write(root, 'stray.ts', 'untracked outside\n');
    const workspace = path.join(root, 'pkg');
    const source = await localReviewSource(wt('HEAD'), { root: workspace, git: reviewGit });
    assert.deepEqual(source.files.map((file) => file.path), ['inside.ts']);
    await assert.rejects(localReviewFile(wt('HEAD'), { root: workspace, git: reviewGit }, '../outside.ts'), (error: unknown) => error instanceof ReviewError && error.code === 'not_found');
    const diff = await localReviewFile(wt('HEAD'), { root: workspace, git: reviewGit }, 'inside.ts');
    assert.deepEqual(diff.lines.map((line) => line.t + line.s), ['-mine', '+mine changed']);
  });
});

describe('local review source: commits, branches and turns', () => {
  test('a commit against its parent; a root commit against the empty tree; an unknown sha is not_found', async () => {
    const root = repo();
    write(root, 'a.ts', 'one\n');
    const first = commitAll(root, 'first');
    write(root, 'a.ts', 'one\ntwo\n');
    write(root, 'b.ts', 'b\n');
    const second = commitAll(root, 'second');
    write(root, 'a.ts', 'uncommitted\n');
    const source = await localReviewSource({ kind: 'commit', workspaceId: 'ws1', sha: second }, { root, git: reviewGit });
    assert.deepEqual(source.files.map((file) => [file.path, file.status, file.additions, file.deletions]), [['a.ts', 'M', 1, 0], ['b.ts', 'A', 1, 0]]);
    assert.equal(source.files[0].newBlobId, git(root, 'rev-parse', `${second}:a.ts`), 'a commit\'s blob ids are its own, not the working tree\'s');
    const diff = await localReviewFile({ kind: 'commit', workspaceId: 'ws1', sha: second.slice(0, 10) }, { root, git: reviewGit }, 'a.ts');
    assert.deepEqual(diff.lines.map((line) => line.t + line.s), [' one', '+two']);
    const root1 = await localReviewSource({ kind: 'commit', workspaceId: 'ws1', sha: first }, { root, git: reviewGit });
    assert.deepEqual(root1.files.map((file) => [file.path, file.status]), [['a.ts', 'A']]);
    await assert.rejects(localReviewSource({ kind: 'commit', workspaceId: 'ws1', sha: 'deadbeefdeadbeef' }, { root, git: reviewGit }), (error: unknown) => error instanceof ReviewError && error.code === 'not_found');
  });

  test('a branch against its merge base with the base, not the base\'s later commits', async () => {
    const root = repo();
    write(root, 'a.ts', 'a\n');
    commitAll(root, 'init');
    git(root, 'checkout', '-q', '-b', 'feature');
    write(root, 'feature.ts', 'f\n');
    commitAll(root, 'feature');
    git(root, 'checkout', '-q', 'main');
    write(root, 'main-only.ts', 'm\n');
    commitAll(root, 'main moves on');
    const source = await localReviewSource({ kind: 'branch', workspaceId: 'ws1', base: 'main', head: 'feature' }, { root, git: reviewGit });
    assert.deepEqual(source.files.map((file) => file.path), ['feature.ts']);
    await assert.rejects(localReviewSource({ kind: 'branch', workspaceId: 'ws1', base: 'main', head: 'nope' }, { root, git: reviewGit }), (error: unknown) => error instanceof ReviewError && error.code === 'not_found');
  });

  test('a turn: only the paths it edited, live; a path committed since falls back to the last commit', async () => {
    const root = repo();
    write(root, 'edited.ts', 'v1\n');
    write(root, 'committed.ts', 'c1\n');
    write(root, 'other.ts', 'o1\n');
    commitAll(root, 'init');
    write(root, 'committed.ts', 'c2\n');
    commitAll(root, 'agent committed its work');
    write(root, 'edited.ts', 'v2\n');
    write(root, 'other.ts', 'o2\n');
    write(root, 'created.ts', 'new\n');
    const turn = { kind: 'turn' as const, workspaceId: 'ws1', nodeId: 'node-1', turnId: 'turn-1' };
    const turnPaths = ['edited.ts', 'committed.ts', 'created.ts', 'untouched.ts'];
    const source = await localReviewSource(turn, { root, turnPaths, git: reviewGit });
    assert.deepEqual(source.files.map((file) => [file.path, file.status]), [['committed.ts', 'M'], ['created.ts', 'A'], ['edited.ts', 'M']]);
    const committed = await localReviewFile(turn, { root, turnPaths, git: reviewGit }, 'committed.ts');
    assert.deepEqual(committed.lines.map((line) => line.t + line.s), ['-c1', '+c2']);
    await assert.rejects(localReviewFile(turn, { root, turnPaths, git: reviewGit }, 'other.ts'), (error: unknown) => error instanceof ReviewError && error.code === 'not_found');
    assert.deepEqual((await localReviewSource(turn, { root, turnPaths: [], git: reviewGit })).files, []);
  });
});

describe('turn paths', () => {
  const root = '/work/space';
  test('write and edit calls count, from input, detail, output or title; failed ones and shell commands do not', () => {
    const calls = JSON.stringify([
      { title: 'Write', status: 'completed', inputJson: JSON.stringify({ file_path: '/work/space/src/a.ts', content: 'x' }) },
      { title: 'Edit', status: 'completed', inputJson: JSON.stringify({ path: 'src/b.ts', oldStr: 'a', newStr: 'b' }) },
      { title: 'Edit', status: 'completed', detail: 'Edit: /work/space/src/c.ts' },
      { title: 'edit', status: 'completed', output: 'The file /work/space/src/d.ts has been updated successfully.' },
      { title: 'Editing e.ts', status: 'completed' },
      { title: 'Edit 2 files', status: 'completed', inputJson: JSON.stringify({ changes: [{ path: '/work/space/f.ts' }, { path: 'g.ts' }] }) },
      { title: 'Write', status: 'failed', inputJson: JSON.stringify({ path: 'failed.ts' }) },
      { title: 'Edit', status: 'interrupted', inputJson: JSON.stringify({ path: 'interrupted.ts' }) },
      { title: 'bash', status: 'completed', inputJson: JSON.stringify({ command: 'rm -rf x', path: 'shell.ts' }) },
      { title: 'Write', status: 'completed', inputJson: JSON.stringify({ path: '/etc/passwd' }) },
      { title: 'Write', status: 'completed', inputJson: JSON.stringify({ path: '../escape.ts' }) },
      { title: 'Write', status: 'completed', inputJson: JSON.stringify({ path: 'src/a.ts' }) },
      'not a call',
    ]);
    assert.deepEqual(turnEditedPaths(calls, root), ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'e.ts', 'f.ts', 'g.ts']);
  });

  test('unreadable tool calls are no paths', () => {
    assert.deepEqual(turnEditedPaths(null, root), []);
    assert.deepEqual(turnEditedPaths('{', root), []);
    assert.deepEqual(turnEditedPaths('{}', root), []);
    assert.equal(workspaceRelative('/work/space', root), null);
    assert.equal(workspaceRelative('/work/spaceship/x', root), null);
  });
});

describe('diff rows', () => {
  test('a diff past the row cap is cut and marked truncated', () => {
    const body = Array.from({ length: REVIEW_MAX_DIFF_LINES + 10 }, (_, i) => `+${i}`).join('\n');
    const diff = parseUnifiedDiff('big.ts', `diff --git a/big.ts b/big.ts\n--- /dev/null\n+++ b/big.ts\n@@ -0,0 +1,${REVIEW_MAX_DIFF_LINES + 10} @@\n${body}\n`);
    assert.equal(diff.lines.length, REVIEW_MAX_DIFF_LINES);
    assert.equal(diff.truncated, true);
    assert.equal(diff.fullContext, false);
    assert.equal(addedFileDiff('big.ts', 'x\n'.repeat(REVIEW_MAX_DIFF_LINES + 1)).truncated, true);
  });

  test('several hunks or a hunk not from the top is not full context; no-newline markers are skipped', () => {
    assert.equal(parseUnifiedDiff('a', '@@ -3,2 +3,2 @@\n a\n-b\n+c\n').fullContext, false);
    assert.equal(parseUnifiedDiff('a', '@@ -1,1 +1,1 @@\n-a\n+b\n@@ -9,1 +9,1 @@\n-c\n+d\n').fullContext, false);
    assert.deepEqual(parseUnifiedDiff('a', '@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+b\n').lines, [{ t: '-', o: 1, s: 'a' }, { t: '+', n: 1, s: 'b' }]);
  });

  test('a large working-tree file comes back capped', async () => {
    const root = repo();
    write(root, 'big.txt', 'seed\n');
    commitAll(root, 'init');
    write(root, 'big.txt', lines(REVIEW_MAX_DIFF_LINES + 50));
    const diff = await localReviewFile(wt('HEAD'), { root, git: reviewGit }, 'big.txt');
    assert.equal(diff.truncated, true);
    assert.equal(diff.lines.length, REVIEW_MAX_DIFF_LINES);
  });
});
