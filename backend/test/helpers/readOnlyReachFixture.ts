/**
 * A fictional machine for read-only Agent Run tests (A2): a home folder
 * reached through a symlink, as /home/<user> is on a cloud desktop, with
 * stand-in credential stores and Michi data that hold only placeholder text;
 * a Brazil workspace with a repository, a linked worktree whose node_modules
 * point into the main checkout, and another package; a Brazil package
 * cache; a folder outside all of them. Nothing in it is a real credential.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ReadOnlyRunReachSources } from '../../src/agents/runs/readOnlyRunReach';

export interface ReachFixture {
  root: string;
  /** The home folder as the user and their commands spell it: a symlink. */
  home: string;
  /** Where it really is. */
  realHome: string;
  /** The Run's cwd: a worktree of ws/src/Repo. */
  worktree: string;
  mainCheckout: string;
  otherPackage: string;
  outside: string;
  sources: ReadOnlyRunReachSources;
  cleanup(): void;
}

const PLACEHOLDER = 'placeholder, not a secret\n';

function write(file: string, text = PLACEHOLDER): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

export function reachFixture(): ReachFixture {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'michi-a2-reach-')));
  const realHome = path.join(root, 'local', 'home', 'user');
  const home = path.join(root, 'home-user');
  fs.mkdirSync(realHome, { recursive: true });
  fs.symlinkSync(realHome, home);
  for (const file of ['.aws/credentials', '.aws/config', '.auth/cookie', '.ssh/id_rsa', '.claude.json', '.codex/auth.json',
    '.local/share/kiro-cli/data.sqlite3', '.cache/example-auth/credentials', '.michi/data.db', '.michi/remote.env', '.michi/config.json',
    '.michi/skills/review/SKILL.md', '.michi/agent-runs/worktrees/other-run/file.txt', 'notes/outside.txt']) {
    write(path.join(realHome, file));
  }
  write(path.join(realHome, 'sample-deps', 'packages', 'Dep', 'src', 'Dep.java'));

  const workspace = path.join(root, 'ws');
  write(path.join(workspace, 'packageInfo'), '{}\n');
  const mainCheckout = path.join(workspace, 'src', 'Repo');
  fs.mkdirSync(path.join(mainCheckout, '.git', 'worktrees', 'wt'), { recursive: true });
  write(path.join(mainCheckout, 'README.md'));
  write(path.join(mainCheckout, 'node_modules', 'pkg', 'index.js'));
  const otherPackage = path.join(workspace, 'src', 'Other');
  fs.mkdirSync(path.join(otherPackage, '.git'), { recursive: true });
  write(path.join(otherPackage, 'x.ts'));
  write(path.join(workspace, 'tools', 'tool.txt'));

  const worktree = path.join(workspace, 'worktrees', 'wt');
  write(path.join(worktree, '.git'), `gitdir: ${path.join(mainCheckout, '.git', 'worktrees', 'wt')}\n`);
  write(path.join(mainCheckout, '.git', 'worktrees', 'wt', 'commondir'), '../..\n');
  write(path.join(mainCheckout, '.git', 'worktrees', 'wt', 'gitdir'), `${path.join(worktree, '.git')}\n`);
  write(path.join(worktree, 'notes.txt'), 'alpha\nbeta\n');
  fs.symlinkSync(path.join(mainCheckout, 'node_modules'), path.join(worktree, 'node_modules'));
  // A link in the repository to a credential store, as a hostile repository could hold.
  fs.symlinkSync(path.join(home, '.aws', 'credentials'), path.join(worktree, 'creds-link'));
  fs.symlinkSync(path.join(home, '.michi', 'remote.env'), path.join(worktree, 'remote-link'));
  // Links to folders, for a `..` after them: the kernel takes it from the folder a link leads to.
  fs.symlinkSync(path.join(home, 'notes'), path.join(worktree, 'notes-link'));
  fs.symlinkSync(path.join(realHome, '.aws'), path.join(worktree, 'aws-dir-link'));

  const outside = path.join(root, 'elsewhere');
  write(path.join(outside, 'x.txt'));

  const sources: ReadOnlyRunReachSources = {
    home,
    uid: 4242,
    michiDirs: [path.join(home, '.michi')],
    skillRoots: [path.join(home, '.michi', 'skills'), path.join(home, '.michi', 'skill-mounts')],
  };
  return {
    root, home, realHome, worktree, mainCheckout, otherPackage, outside, sources,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}
