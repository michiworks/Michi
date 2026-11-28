import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { isGitWorkspaceSync } from '../src/agents/gitWorkspace';

test('finds Git markers from real workspace folders and their parents', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'michi-git-workspace-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo');
  mkdirSync(path.join(repo, '.git'), { recursive: true });
  writeFileSync(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  const sub = path.join(repo, 'docs');
  mkdirSync(sub);
  assert.equal(isGitWorkspaceSync(repo), true);
  assert.equal(isGitWorkspaceSync(sub), true);
  const link = path.join(root, 'linked-docs');
  symlinkSync(sub, link, 'junction');
  assert.equal(isGitWorkspaceSync(link), true);
  const worktree = path.join(root, 'worktree');
  mkdirSync(worktree);
  writeFileSync(path.join(worktree, '.git'), 'gitdir: ../repo/.git/worktrees/worker');
  assert.equal(isGitWorkspaceSync(worktree), true);
  assert.equal(isGitWorkspaceSync(path.join(worktree, '.git')), false);
  // A temp directory can itself be under a Git checkout. Use a real plain folder for this case.
  const plain = path.join(root, 'plain');
  symlinkSync(path.parse(root).root, plain, 'junction');
  assert.equal(isGitWorkspaceSync(plain), false);
  assert.equal(isGitWorkspaceSync(path.join(repo, 'missing')), false);
  // An empty .git folder (one sits in /tmp on some machines) or a stray .git file is not a repository.
  const bare = path.join(root, 'bare');
  mkdirSync(path.join(bare, '.git'), { recursive: true });
  const stray = path.join(root, 'stray');
  mkdirSync(stray);
  writeFileSync(path.join(stray, '.git'), 'notes');
  assert.equal(isGitWorkspaceSync(bare), isGitWorkspaceSync(root));
  assert.equal(isGitWorkspaceSync(stray), isGitWorkspaceSync(root));
});
