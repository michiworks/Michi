/**
 * The permission profiles an Agent Run's thread runs under. Read-only and
 * scoped-write Runs extend Codex's `:read-only` profile; scoped Runs grant
 * writes to explicit roots. A Run that writes its workspace gets one when its
 * host gives it a private loopback (workspacePrivateLoopback) or denied
 * locations (a Run writing a workspace that holds them in place), and
 * otherwise keeps the legacy workspace-write sandbox. Each denied location stays hidden
 * from everything the thread runs (bwrap and seccomp on Linux, Seatbelt on
 * macOS). Codex keeps a profile and the legacy `sandbox` / `sandboxPolicy`
 * fields apart, so such a thread and its turns send neither. A denied path
 * must already have its symlinks resolved: bwrap refuses to start on a path
 * under a linked folder (it cannot create its mount point there).
 *
 * Its commands also get none of the variables whose names hold KEY, SECRET
 * or TOKEN (Codex's default excludes, off unless `ignore_default_excludes`
 * is false). Other variables pass as the user's config.toml says.
 */

/** The profile's name in the thread's config, as `activePermissionProfile` reports it. */
export const CODEX_RUN_PERMISSION_PROFILE = 'michi-run-read-only';
const SCOPED_PROFILE = 'michi-run-scoped-write';
const WRITE_PROFILE = 'michi-run-write';

/** What the host gave the Run beyond reading: folders it may write, and a loopback of its own. */
export interface CodexRunProfileOptions {
  writableRoots?: readonly string[];
  privateLoopback?: boolean;
  /** The Run writes its whole workspace (read_write access without writableRoots). */
  workspaceWrite?: boolean;
}

/**
 * A Run's profile: read-only and scoped-write Runs extend `:read-only` (a
 * scoped one with write grants for its roots); a Run that writes its whole
 * workspace extends `:workspace`, which writes the thread's cwd and the temp
 * directories, as its legacy sandbox did. Its deny entries hold inside the
 * cwd too: codex 0.171's sandbox refuses reads and writes below them
 * (.probe/codex-write-no-git, 2026-11-28).
 */
function runProfile({ writableRoots, privateLoopback, workspaceWrite }: CodexRunProfileOptions): { name: string; base: string; label: string } {
  if (writableRoots) return { name: SCOPED_PROFILE, base: ':read-only', label: 'scoped-write' };
  if (privateLoopback || workspaceWrite) return { name: WRITE_PROFILE, base: ':workspace', label: 'write' };
  return { name: CODEX_RUN_PERMISSION_PROFILE, base: ':read-only', label: 'read-only' };
}

/**
 * Thread `features` a Run with a private loopback needs. With the profile's
 * network enabled and no domain allowed, Codex starts its network proxy and,
 * on Linux, runs each command in a network namespace of its own: the command
 * can listen on and reach that loopback, while this machine's services and
 * the internet are refused (the proxy blocks local and private addresses).
 */
export const CODEX_PRIVATE_LOOPBACK_FEATURES = Object.freeze({ network_proxy: true });

/** thread/start and thread/resume share the same grants. */
export function codexRunPermissionsConfig(deniedPaths: readonly string[], options: CodexRunProfileOptions = {}): Record<string, unknown> {
  const { name, base } = runProfile(options);
  const filesystem = Object.fromEntries([
    ...(options.writableRoots ?? []).map((root) => [root, 'write']),
    ...deniedPaths.map((denied) => [denied, 'deny']),
  ]);
  const description = options.writableRoots ? 'Michi Agent Run with scoped writes'
    : options.privateLoopback || options.workspaceWrite ? 'Michi Agent Run that writes its workspace'
      : 'Michi read-only Agent Run: reads the machine but its credential stores and Michi\'s data; writes nothing';
  return {
    default_permissions: name,
    permissions: {
      [name]: {
        description: `${description}; ${options.privateLoopback ? 'its commands reach only their own loopback' : 'offline'}`,
        extends: base,
        ...(Object.keys(filesystem).length ? { filesystem } : {}),
        ...(options.privateLoopback ? { network: { enabled: true } } : {}),
      },
    },
    shell_environment_policy: { ignore_default_excludes: false },
  };
}

/**
 * Throws unless thread/start's or thread/resume's answer reports the Run's
 * profile active: an app-server that ignored it would run the thread with
 * its defaults, which read every credential store.
 */
export function assertCodexRunPermissionProfile(result: unknown, options: CodexRunProfileOptions = {}): void {
  const { name, base, label } = runProfile(options);
  const active = (result as { activePermissionProfile?: { id?: unknown; extends?: unknown } | null } | null)?.activePermissionProfile;
  if (active?.id === name && active.extends === base) return;
  throw new Error(`Codex did not apply the ${label} permission profile this Agent Run needs (codex 0.171 or later), so nothing ran: `
    + `it reported ${JSON.stringify(active ?? null)}.`);
}
