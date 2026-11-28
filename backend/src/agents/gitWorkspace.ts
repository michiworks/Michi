import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * Whether `cwd` is inside a Git working tree: a parent holds a `.git`
 * directory with a HEAD file, or a `.git` file pointing to one ("gitdir:",
 * as linked worktrees have). A bare `.git` folder (an empty /tmp/.git, say)
 * is not a repository, and Git itself would refuse the worktree a write Run
 * needs. Synchronous and cheap, for spawn_agent and the delegation block;
 * the Run's environment still checks with Git before it starts.
 */
export function isGitWorkspaceSync(cwd: string): boolean {
  try {
    let folder = realpathSync(cwd);
    if (!statSync(folder).isDirectory()) return false;
    for (;;) {
      const marker = join(folder, '.git');
      const entry = statSync(marker, { throwIfNoEntry: false });
      if (entry?.isDirectory() && statSync(join(marker, 'HEAD'), { throwIfNoEntry: false })?.isFile()) return true;
      if (entry?.isFile() && readFileSync(marker, 'utf8').startsWith('gitdir:')) return true;
      const parent = dirname(folder);
      if (parent === folder) return false;
      folder = parent;
    }
  } catch {
    return false;
  }
}
