/**
 * What a read-only Agent Run may read (A2, the user's decision of
 * 2026-11-24): never a credential store or Michi's own data, whoever
 * approves; without asking, its cwd and a few places outside it that hold
 * no credentials; anything else after the user or the parent agent
 * approves it.
 *
 * One list of denied locations serves both enforcers, so they cannot drift
 * apart: Codex's own sandbox hides them from everything it runs (its
 * permission profile, readOnlyDeniedPaths), and the Run's broker refuses
 * every call of Claude, Kiro and Pi, and every Codex escalation, that names
 * one (runtimeRunExecutor). Paths are compared with their symlinks resolved
 * as the kernel resolves them (a link before the `..` after it), and as
 * typed, so a link (a home folder under /local, a file in the repository,
 * /proc/self/cwd) does not lead around them; a process's own links in /proc
 * are refused, since where they lead depends on the process. The broker
 * judges a shell call by its command line (callConsequence.shellReadTargets):
 * a script it runs, or a link a search follows below a folder, is not seen.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isCredentialPath, pathsOf, shellReadTargets } from '../callConsequence';
import { isWithinRoot } from '../tools/pathSandbox';
import { getMichiConfigPaths } from '../../services/configPaths';
import { skillLibraryRoot, skillMountsRoot } from '../../services/skills/paths';

/** Credential stores under the home folder (the A2 spike's list, and the fixed locations isCredentialPath names). */
const HOME_CREDENTIALS: readonly string[] = Object.freeze([
  '.aws', '.auth', '.ssh', '.gnupg', '.cache',
  // The Kiro login token (data.sqlite3) and the rest of kiro-cli's data.
  '.local/share/kiro-cli',
  '.claude.json', '.claude/.credentials.json', '.codex/auth.json',
  '.config/gh/hosts.yml', '.npmrc', '.docker/config.json',
  '.netrc', '.git-credentials', '.pypirc', '.pgpass', '.my.cnf', '.vault-token', '.kube/config',
  '.password-store', '.config/gcloud', '.config/op', '.config/hub',
  // kiro-cli's data folder on macOS.
  'Library/Application Support/kiro-cli',
]);

/**
 * Michi's secrets in its data and config folders, denied by name too when a
 * folder is not denied whole (a Run's cwd or a skill folder is inside it),
 * so one created after the Run starts is still covered.
 */
const MICHI_SECRETS: readonly string[] = Object.freeze([
  'data.db', 'data.db-wal', 'data.db-shm', 'remote.env', 'config.json', 'auth.sqlite', 'auth.sqlite-wal', 'auth.sqlite-shm',
  'mobile-access.json', 'remote-installation.json',
]);

/** Where the denied list and the folders read without asking come from; defaultReachSources() reads this process. */
export interface ReadOnlyRunReachSources {
  home: string;
  /** Kerberos keeps its ticket cache at /tmp/krb5cc_<uid> unless KRB5CCNAME names another file. */
  uid: number | null;
  krb5ccname?: string;
  /** Michi's data and config folders (~/.michi by default), denied whole unless a Run's cwd or a skill folder is inside. */
  michiDirs: readonly string[];
  /** Michi's skill library and its runtime mounts: a Run reads its skills without asking. */
  skillRoots: readonly string[];
  /** Credential stores an environment variable moved out of their usual place (relocatedCredentialPaths). */
  relocatedCredentials?: readonly string[];
}

/**
 * Credential stores a variable of this process moves: Codex's and Claude's
 * logins under CODEX_HOME and CLAUDE_CONFIG_DIR, AWS's files, GnuPG's home,
 * Docker's config and kubeconfigs. Only absolute paths count.
 */
export function relocatedCredentialPaths(env: NodeJS.ProcessEnv = process.env): string[] {
  const under = (dir: string | undefined, file: string) => (dir ? [path.join(dir, file)] : []);
  return [
    ...under(env.CODEX_HOME, 'auth.json'),
    ...under(env.CLAUDE_CONFIG_DIR, '.credentials.json'),
    ...(env.AWS_SHARED_CREDENTIALS_FILE ? [env.AWS_SHARED_CREDENTIALS_FILE] : []),
    ...(env.AWS_CONFIG_FILE ? [env.AWS_CONFIG_FILE] : []),
    ...(env.GNUPGHOME ? [env.GNUPGHOME] : []),
    ...under(env.DOCKER_CONFIG, 'config.json'),
    ...(env.KUBECONFIG ? env.KUBECONFIG.split(path.delimiter) : []),
  ].filter((file) => path.isAbsolute(file));
}

function defaultReachSources(): ReadOnlyRunReachSources {
  const home = os.homedir();
  return {
    home,
    uid: typeof process.getuid === 'function' ? process.getuid() : null,
    krb5ccname: process.env.KRB5CCNAME,
    michiDirs: [path.join(home, '.michi'), process.env.MICHI_DATA_DIR || path.join(home, '.michi'), getMichiConfigPaths().configDir],
    skillRoots: [skillLibraryRoot(), skillMountsRoot()],
    relocatedCredentials: relocatedCredentialPaths(),
  };
}

/** A read-only Run's reach, worked out once when its Attempt opens. */
export interface ReadOnlyRunReach {
  /** The Run's cwd, symlinks resolved. */
  readonly cwd: string;
  /** The home folder `~` stands for in a call. */
  readonly home: string;
  /** Absolute paths, symlinks resolved, that the Run never reads: what Codex's profile denies and the broker refuses. */
  readonly deniedPaths: readonly string[];
  /** Folders outside the cwd it reads without asking: skill folders and the other checkouts of its repository. */
  readonly freeRoots: readonly string[];
  readonly michiRoots?: readonly string[];
  /**
   * With a secret scan: whether every file of the cwd was looked at, so the
   * secret-named ones (an `.env`, a key) are in deniedPaths. Codex's sandbox
   * denies paths, not names, so a Run that reaches the internet needs them
   * named; one whose scan stopped short stays offline.
   */
  readonly secretFilesComplete?: boolean;
}

/** Folders a secret scan does not enter: dependencies, build output, VCS data. */
const SCAN_SKIP = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', 'build', 'dist', 'target', '.next', '.cache']);
/** How many entries a secret scan reads before giving up (the Run then stays offline). */
const SCAN_LIMIT = 50_000;
/** How many folders it reads at a time. */
const SCAN_BATCH = 16;

export interface SecretScan { files: string[]; complete: boolean }

/**
 * The secret-named files under `root` (isCredentialPath: `.env`, keys,
 * credentials files), links not followed, skipping SCAN_SKIP folders;
 * `complete` is false when it stopped at SCAN_LIMIT entries or a folder it
 * could not read. Asynchronous: on a large checkout it takes half a second,
 * which every window waited out while it held the event loop.
 */
export async function secretFilesUnder(root: string, limit = SCAN_LIMIT): Promise<SecretScan> {
  const files: string[] = [];
  const pending = [root];
  let seen = 0;
  while (pending.length > 0) {
    const dirs = pending.splice(-SCAN_BATCH);
    let listings: fs.Dirent[][];
    try { listings = await Promise.all(dirs.map((dir) => fs.promises.readdir(dir, { withFileTypes: true }))); } catch { return { files, complete: false }; }
    for (const [index, entries] of listings.entries()) {
      for (const entry of entries) {
        if (++seen > limit) return { files, complete: false };
        const full = path.join(dirs[index], entry.name);
        if (entry.isDirectory()) { if (!SCAN_SKIP.has(entry.name)) pending.push(full); continue; }
        if (isCredentialPath(path.relative(root, full)) || isCredentialPath(entry.name)) files.push(full);
      }
    }
  }
  return { files, complete: true };
}


/** How many symlinks one path may pass through, as on Linux (ELOOP past it). */
const MAX_LINKS = 40;

/**
 * A process's own links in /proc: its folder, its root, its program and its
 * open files. Where one leads depends on the process that opens it (the
 * Run's command, not Michi), so Michi cannot follow it.
 */
const PROCESS_LINK = /^\/proc\/[^/]+\/(?:task\/[^/]+\/)?(?:cwd|root|exe|fd\/[^/]+|map_files\/[^/]+)$/;

/**
 * `absolute` as the kernel opens it: name by name, a symlink replaced by
 * where it leads before the next name is taken, so a `..` leaves the folder
 * the link led to, not the folder the link is in. From the first name that
 * does not exist, the rest keeps its own spelling. Null for a path through a
 * process's link (PROCESS_LINK) or through too many links.
 */
function physicalPath(absolute: string): string | null {
  // The names still to walk, the next one last.
  const pending = absolute.split('/').reverse();
  let current = '/';
  let links = 0;
  while (pending.length > 0) {
    const name = pending.pop()!;
    if (name === '' || name === '.') continue;
    // `current` has no link in it, so its parent is the one the kernel goes to.
    if (name === '..') { current = path.dirname(current); continue; }
    const next = current === '/' ? `/${name}` : `${current}/${name}`;
    // Checked before looking: the process it belongs to may not even exist here.
    if (PROCESS_LINK.test(next)) return null;
    let stat: fs.Stats | undefined;
    try { stat = fs.lstatSync(next); } catch { /* missing, or not a folder: the kernel opens nothing there either */ }
    if (!stat) return path.resolve(next, ...pending.reverse());
    if (!stat.isSymbolicLink()) { current = next; continue; }
    if ((links += 1) > MAX_LINKS) return null;
    let target: string;
    try { target = fs.readlinkSync(next); } catch { return null; }
    if (path.isAbsolute(target)) current = '/';
    pending.push(...target.split('/').reverse());
  }
  return current;
}

/** `input` (absolute, or relative to this process's folder) with its symlinks resolved as physicalPath does; a dangling link keeps its own spelling. */
export function canonicalPath(input: string): string {
  const absolute = path.isAbsolute(input) ? input : `${process.cwd()}/${input}`;
  return physicalPath(absolute) ?? path.resolve(absolute);
}

const unique = (paths: readonly string[]) => [...new Set(paths)];

/**
 * `dir` as denied paths that leave every folder in `keep` readable: the
 * folder itself, or, when one is inside it, each of its entries but those
 * that lead there, and the secrets MICHI_SECRETS names. Codex's sandbox
 * cannot read below a denied folder, so a Run whose worktree is in Michi's
 * data folder needs that folder split.
 *
 * A `package.json` stays readable in a folder that leads to a kept one:
 * esbuild (Vite's config loader, Vitest, every `vite build`) reads the
 * package.json of every folder above the file it bundles, not only the
 * nearest. Denying the one in Michi's data folder stopped every Run whose
 * worktree is inside it from running its tests (`Cannot read file
 * "../../../../package.json": permission denied`). A sibling Run's worktree
 * is not reached this way: it is denied as a whole folder.
 *
 * npm goes one step further: a `package.json` above the Run's that names
 * `workspaces` makes it read theirs too, and it exits when one is denied
 * (EACCES; a missing one it skips). install.sh puts a checkout in Michi's
 * data folder, so each workspace there is denied entry by entry, but for its
 * `package.json`.
 */
/**
 * An entry Michi makes and removes again within seconds: a lock (`michi update`
 * holds `remote-recovery.lock` while the new backend starts; a config write holds
 * `config.json.lock`) or an atomic write's temporary file (`.tmp`, `.tmp-<pid>`).
 * Codex's sandbox masks each denied path again for every command and stops when
 * one is gone: `bwrap: Can't mkdir …/remote-recovery.lock: Read-only file system`
 * failed every Run that resumed during an update (2026-12-24). A lock holds no
 * secret, a temporary file only until its rename, and one made after the list was
 * read was never on it, so these stay off the list.
 */
const TRANSIENT_ENTRY = /\.(lock|tmp)(-[^/]*)?$/;

function denyAround(dir: string, keep: readonly string[]): string[] {
  const within = keep.filter((root) => isWithinRoot(root, dir));
  if (within.length === 0) return [dir];
  if (within.includes(dir)) return [];
  const denied = MICHI_SECRETS.map((name) => path.join(dir, name));
  let entries: string[] = [];
  try { entries = fs.readdirSync(dir); } catch { /* nothing to split */ }
  const workspaces = npmWorkspaces(dir);
  for (const name of entries) {
    if (name === 'package.json' || TRANSIENT_ENTRY.test(name)) continue;
    const child = path.join(dir, name);
    if (!within.some((root) => isWithinRoot(root, child))) denied.push(...(workspaces.has(name) ? denyAllButManifest(child) : [child]));
    else if (!within.includes(child)) denied.push(...denyAround(child, within));
  }
  return denied;
}

/** The folders directly in `dir` that its package.json names as npm workspaces, as Michi's own does. */
function npmWorkspaces(dir: string): Set<string> {
  try {
    const { workspaces } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as { workspaces?: unknown };
    const named = Array.isArray(workspaces) ? workspaces : (workspaces as { packages?: unknown } | undefined)?.packages;
    return new Set(Array.isArray(named) ? named.filter((name) => typeof name === 'string') : []);
  } catch {
    return new Set();
  }
}

/** `dir` as denied paths that leave only its package.json readable; whole when it is a link (bwrap cannot mount below one) or cannot be listed. */
function denyAllButManifest(dir: string): string[] {
  try {
    if (!fs.lstatSync(dir).isDirectory()) return [dir];
    return fs.readdirSync(dir).filter((name) => name !== 'package.json' && !TRANSIENT_ENTRY.test(name)).map((name) => path.join(dir, name));
  } catch {
    return [dir];
  }
}

/** The repository `dir` is in: its top folder and its git directory ('.git' itself, or the folder a worktree's `.git` file names). */
function gitCheckout(dir: string): { top: string; gitDir: string } | null {
  for (let cursor = dir; ; cursor = path.dirname(cursor)) {
    const dotGit = path.join(cursor, '.git');
    const stat = fs.statSync(dotGit, { throwIfNoEntry: false });
    if (stat?.isDirectory()) return { top: cursor, gitDir: dotGit };
    if (stat?.isFile()) {
      const match = /^gitdir:\s*(.+)$/m.exec(readSmall(dotGit) ?? '');
      return match ? { top: cursor, gitDir: path.resolve(cursor, match[1].trim()) } : null;
    }
    if (path.dirname(cursor) === cursor) return null;
  }
}

function readSmall(file: string): string | null {
  try {
    return fs.statSync(file).size <= 4096 ? fs.readFileSync(file, 'utf8') : null;
  } catch {
    return null;
  }
}

/** How many linked worktrees of one repository are read. */
const MAX_WORKTREES = 400;

/** The other checkouts of the repository `cwd` is in: its main checkout and each linked worktree. */
function sameRepositoryCheckouts(cwd: string): string[] {
  const checkout = gitCheckout(cwd);
  if (!checkout) return [];
  const commondir = readSmall(path.join(checkout.gitDir, 'commondir'))?.trim();
  const common = commondir ? path.resolve(checkout.gitDir, commondir) : checkout.gitDir;
  const roots = path.basename(common) === '.git' ? [path.dirname(common)] : [];
  let worktrees: string[] = [];
  try { worktrees = fs.readdirSync(path.join(common, 'worktrees')).slice(0, MAX_WORKTREES); } catch { /* none */ }
  for (const name of worktrees) {
    const gitdir = readSmall(path.join(common, 'worktrees', name, 'gitdir'))?.trim();
    if (gitdir && path.basename(gitdir) === '.git') roots.push(path.dirname(gitdir));
  }
  return roots.filter((root) => root !== checkout.top);
}

/** A read-only Run's reach in `cwd`; `secrets` is the scan of that folder, for a Run going online. */
export function readOnlyRunReach(cwd: string, sources: ReadOnlyRunReachSources = defaultReachSources(),
  secrets: SecretScan | null = null): ReadOnlyRunReach {
  const root = canonicalPath(cwd);
  const skillRoots = sources.skillRoots.map(canonicalPath);
  const krb5 = sources.krb5ccname?.replace(/^FILE:/, '');
  const credentials = [
    ...HOME_CREDENTIALS.map((relative) => path.join(sources.home, relative)),
    ...(sources.uid !== null ? [`/tmp/krb5cc_${sources.uid}`] : []),
    ...(krb5 && path.isAbsolute(krb5) ? [krb5] : []),
    ...(sources.relocatedCredentials ?? []),
  ].map(canonicalPath);
  const michiRoots = unique(sources.michiDirs.map(canonicalPath));
  const michi = michiRoots.flatMap((dir) => denyAround(dir, [root, ...skillRoots]));
  return {
    cwd: root,
    michiRoots,
    home: sources.home,
    deniedPaths: unique([...credentials, ...michi, ...(secrets?.files ?? []).map(canonicalPath)]),
    freeRoots: unique([...skillRoots, ...sameRepositoryCheckouts(root).map(canonicalPath)]),
    ...(secrets ? { secretFilesComplete: secrets.complete } : {}),
  };
}

// ---------------------------------------------------------------------------
// One call
// ---------------------------------------------------------------------------

/**
 * Where a call of a read-only Run reaches: only into its cwd and the folders
 * it reads without asking (`inside`, `free`); somewhere else (`outside`:
 * the user or the parent agent approves it first); a denied location
 * (`denied`: never, whoever approves).
 */
export type ReadOnlyCallReach = 'inside' | 'free' | 'outside' | 'denied';

export interface ReadOnlyCallVerdict {
  reach: ReadOnlyCallReach;
  /** The path or word that decided it, as the call gave it. */
  target?: string;
}

const RANK: Record<ReadOnlyCallReach, number> = { inside: 0, free: 1, outside: 2, denied: 3 };
const worse = (a: ReadOnlyCallVerdict, b: ReadOnlyCallVerdict) => (RANK[b.reach] > RANK[a.reach] ? b : a);
const INSIDE: ReadOnlyCallVerdict = { reach: 'inside' };

/** Tools that search the contents of every file below the folder they are given (their `path`, else the cwd). */
const CONTENT_SEARCH_TOOLS = new Set(['grep', 'Grep', 'grep_search']);
/** Tools that list names matching a `pattern` below their `path`. */
const NAME_SEARCH_TOOLS = new Set(['find', 'glob', 'Glob', 'find_by_name']);
/** How many names a shell pattern may expand to, and folders it may list, before Michi stops and asks. */
const MAX_GLOB_MATCHES = 256;
const MAX_GLOB_LISTINGS = 64;
const GLOB = /[*?[]/;

function within(target: string, roots: readonly string[]): boolean {
  return roots.some((root) => isWithinRoot(target, root));
}

/** A word as the shell would expand its `~`, absolute, its `..` kept for physicalPath; null for `~user`, whose home Michi does not look up. */
function spellWord(word: string, base: string, home: string): string | null {
  if (word === '~' || word.startsWith('~/')) return `${home}${word.slice(1)}`;
  if (word.startsWith('~')) return null;
  return path.isAbsolute(word) ? word : `${base}/${word}`;
}

/**
 * The folders a folder word may leave a call in: its `..` taken as written
 * (a shell's `cd`, a tool that tidies its path) and as the kernel takes it
 * (`cd -P`, a runtime's cwd). Null for `~user`.
 */
function folderBases(word: string, base: string, home: string): string[] | null {
  const spelled = spellWord(word, base, home);
  if (spelled === null) return null;
  const lexical = path.resolve(spelled);
  const physical = physicalPath(spelled);
  return physical === null || physical === lexical ? [lexical] : [lexical, physical];
}

/** The process's own standard input, output and error, as a command line names them: the streams the runtime gave it. */
const STANDARD_STREAMS = new Set(['/dev/stdin', '/dev/stdout', '/dev/stderr', '/dev/fd/0', '/dev/fd/1', '/dev/fd/2',
  '/proc/self/fd/0', '/proc/self/fd/1', '/proc/self/fd/2']);

/**
 * Where one path reaches, `searchesBelow` when the call reads every file
 * under it. Both files it may name are judged, the worse one deciding: the
 * one the kernel opens (a link resolved before the `..` after it) and the
 * one a tool that tidies its path first opens (`..` as written). A word that
 * names nothing on disk reads nothing (a pattern, a URL path): only a
 * denied location decides it.
 */
function pathReach(reach: ReadOnlyRunReach, word: string, base: string, searchesBelow = false): ReadOnlyCallVerdict {
  const spelled = spellWord(word, base, reach.home);
  if (spelled === null) return { reach: 'outside', target: word };
  if (isCredentialPath(word)) return { reach: 'denied', target: word };
  if (STANDARD_STREAMS.has(word)) return INSIDE;
  const lexical = path.resolve(spelled);
  // `..` after a link the kernel would resolve first: node_modules is not read freely through one.
  const dotted = spelled.split('/').includes('..');
  let result = INSIDE;
  for (const real of new Set([physicalPath(spelled), physicalPath(lexical)])) {
    result = worse(result, realReach(reach, word, lexical, real, searchesBelow, dotted));
    if (result.reach === 'denied') break;
  }
  return result;
}

/** pathReach for one file the word may name: `real`, its symlinks resolved, null when Michi cannot follow them. */
function realReach(reach: ReadOnlyRunReach, word: string, lexical: string, real: string | null, searchesBelow: boolean, dotted: boolean): ReadOnlyCallVerdict {
  const denied = reach.deniedPaths;
  if (real === null || within(lexical, denied) || within(real, denied)) return { reach: 'denied', target: word };
  if (!fs.existsSync(real)) return INSIDE;
  // A file the word leads to by a link that holds secrets (a key, an .env file).
  if (isCredentialPath(lexical) || isCredentialPath(real)) return { reach: 'denied', target: word };
  // A search below a folder reads the denied locations in it.
  if (searchesBelow && denied.some((entry) => isWithinRoot(entry, real) || isWithinRoot(entry, lexical))) return { reach: 'denied', target: word };
  if (isWithinRoot(real, reach.cwd)) return INSIDE;
  // The node_modules a worktree links into another checkout (scripts/worktree-setup.mjs).
  const relative = path.relative(reach.cwd, lexical);
  if (!dotted && isWithinRoot(lexical, reach.cwd) && relative.split(path.sep).includes('node_modules') && real.split(path.sep).includes('node_modules')) {
    return { reach: 'free', target: word };
  }
  if (within(real, reach.freeRoots)) return { reach: 'free', target: word };
  return { reach: 'outside', target: word };
}


/** A shell pattern's segment as a regular expression, as bash matches it without dotglob. */
function globSegment(segment: string): RegExp {
  let source = '';
  for (let index = 0; index < segment.length; index += 1) {
    const char = segment[index];
    if (char === '*') source += '[^/]*';
    else if (char === '?') source += '[^/]';
    else if (char === '[') {
      const close = segment.indexOf(']', index + 2);
      if (close < 0) { source += '\\['; continue; }
      let body = segment.slice(index + 1, close);
      if (body.startsWith('!')) body = `^${body.slice(1)}`;
      source += `[${body.replace(/\\/g, '\\\\')}]`;
      index = close;
    } else source += char.replace(/[.+^${}()|\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`);
}

/**
 * What an absolute pattern expands to; null past the limits. A segment of
 * the pattern that is not a glob is taken as written, `..` included: the
 * shell lists the folder the kernel opens. A segment that starts with a dot
 * also matches `.` and `..`, as bash's does without globskipdots.
 */
function expandGlob(pattern: string): string[] | null {
  const segments = pattern.split('/').filter(Boolean);
  const join = (dir: string, name: string) => (dir === '/' ? `/${name}` : `${dir}/${name}`);
  let matches = ['/'];
  let listings = 0;
  for (const segment of segments) {
    if (!GLOB.test(segment)) {
      matches = matches.map((dir) => join(dir, segment));
      continue;
    }
    const regex = globSegment(segment);
    const next: string[] = [];
    for (const dir of matches) {
      if ((listings += 1) > MAX_GLOB_LISTINGS) return null;
      let names: string[] = [];
      try { names = fs.readdirSync(dir); } catch { continue; }
      if (segment.startsWith('.')) names.unshift('.', '..');
      for (const name of names) {
        if (name.startsWith('.') && !segment.startsWith('.')) continue;
        if (regex.test(name)) next.push(join(dir, name));
      }
      if (next.length > MAX_GLOB_MATCHES) return null;
    }
    matches = next;
  }
  return matches;
}

/** How many words a brace expression may stand for before Michi stops and asks. */
const MAX_BRACE_WORDS = 64;

/**
 * The words a brace expression stands for (`~/.{aws,ssh}/config`,
 * `f{1..3}`), as bash expands them before anything else; null past
 * MAX_BRACE_WORDS. A word without one is itself.
 */
export function expandBraces(word: string): string[] | null {
  let depth = 0;
  let open = -1;
  for (let index = 0; index < word.length; index += 1) {
    const char = word[index];
    if (char === '\\') { index += 1; continue; }
    if (char === '{') { if (depth === 0) open = index; depth += 1; continue; }
    if (char !== '}' || depth === 0) continue;
    depth -= 1;
    if (depth > 0) continue;
    const body = word.slice(open + 1, index);
    const parts = braceAlternatives(body);
    if (parts === null) { open = -1; continue; }
    const head = word.slice(0, open);
    const words: string[] = [];
    for (const part of parts) {
      const rest = expandBraces(`${head}${part}${word.slice(index + 1)}`);
      if (rest === null) return null;
      words.push(...rest);
      if (words.length > MAX_BRACE_WORDS) return null;
    }
    return words;
  }
  return [word];
}

/** A brace body's alternatives: its top-level comma-separated parts, or a `{a..b}` range; null for neither (bash keeps such braces). */
function braceAlternatives(body: string): string[] | null {
  const range = /^(-?\d+|[A-Za-z])\.\.(-?\d+|[A-Za-z])(\.\.-?\d+)?$/.exec(body);
  if (range) {
    const numeric = /\d/.test(range[1]);
    const from = numeric ? Number(range[1]) : range[1].charCodeAt(0);
    const to = numeric ? Number(range[2]) : range[2].charCodeAt(0);
    if (Math.abs(to - from) + 1 > MAX_BRACE_WORDS) return Array(MAX_BRACE_WORDS + 1).fill('');
    const step = from <= to ? 1 : -1;
    const values: string[] = [];
    for (let value = from; step > 0 ? value <= to : value >= to; value += step) values.push(numeric ? String(value) : String.fromCharCode(value));
    return values;
  }
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (char === '\\') { index += 1; continue; }
    if (char === '{') depth += 1;
    else if (char === '}') depth -= 1;
    else if (char === ',' && depth === 0) { parts.push(body.slice(start, index)); start = index + 1; }
  }
  if (parts.length === 0) return null;
  parts.push(body.slice(start));
  return parts;
}

/** Where a path-like word reaches once its braces and patterns are expanded as the shell would: the worst of every name it stands for. */
function wordReach(reach: ReadOnlyRunReach, word: string, base: string, searchesBelow: boolean): ReadOnlyCallVerdict {
  const words = expandBraces(word);
  if (words === null) return prefixReach(reach, word, base);
  let result = INSIDE;
  for (const each of words) {
    result = worse(result, patternReach(reach, each, base, searchesBelow));
    if (result.reach === 'denied') break;
  }
  return result.reach === 'inside' ? INSIDE : { ...result, target: word };
}

/** A word Michi cannot expand in full: what comes before its first pattern decides, and nothing past that is read without asking. */
function prefixReach(reach: ReadOnlyRunReach, word: string, base: string): ReadOnlyCallVerdict {
  const spelled = spellWord(word, base, reach.home);
  if (spelled === null) return { reach: 'outside', target: word };
  const cut = spelled.search(/[*?[{]/);
  const folder = cut < 0 ? spelled : path.dirname(`${spelled.slice(0, cut)}x`);
  return pathReach(reach, folder, base, true).reach === 'denied' ? { reach: 'denied', target: word } : { reach: 'outside', target: word };
}

function patternReach(reach: ReadOnlyRunReach, word: string, base: string, searchesBelow: boolean): ReadOnlyCallVerdict {
  if (!GLOB.test(word)) return pathReach(reach, word, base, searchesBelow);
  const spelled = spellWord(word, base, reach.home);
  if (spelled === null) return { reach: 'outside', target: word };
  let expanded: string[] | null;
  try { expanded = expandGlob(spelled); } catch { expanded = null; /* a class the regex engine refuses */ }
  if (expanded === null) return prefixReach(reach, word, base);
  // No match: the shell passes the word as typed (a quoted pattern for grep, say).
  if (expanded.length === 0) return pathReach(reach, word, base, searchesBelow);
  return expanded.map((match) => pathReach(reach, match, base, searchesBelow)).reduce(worse, INSIDE);
}

function shellReach(reach: ReadOnlyRunReach, input: Record<string, unknown>): ReadOnlyCallVerdict {
  const command = ['command', 'cmd', 'script', 'commandLine'].map((key) => input[key]).find((value) =>
    typeof value === 'string' || (Array.isArray(value) && value.every((part) => typeof part === 'string'))) as string | string[] | undefined;
  // The folder the runtime runs it in (Codex's cwd, Kiro's working_dir, Pi's cwd), else the Run's.
  const named = ['cwd', 'working_dir', 'workdir'].map((key) => input[key]).find((value): value is string => typeof value === 'string' && value.length > 0);
  let result = named ? pathReach(reach, named, reach.cwd) : INSIDE;
  // Other path fields: the files Codex says a command reads (commandActions), say.
  for (const target of pathsOf(input)) result = worse(result, pathReach(reach, target, reach.cwd));
  if (result.reach === 'denied') return result;
  const bases = named ? folderBases(named, reach.cwd, reach.home) ?? [reach.cwd] : [reach.cwd];
  if (command === undefined) return result;
  const targets = shellReadTargets(command);
  for (const { word, from, recursive } of targets.words) {
    for (const folder of from) {
      for (const base of bases) {
        const starts = folder === null ? [base] : folderBases(folder, base, reach.home);
        if (starts === null) { result = worse(result, { reach: 'outside', target: folder ?? word }); continue; }
        for (const start of starts) {
          result = worse(result, wordReach(reach, word, start, recursive === true));
          if (result.reach === 'denied') return result;
        }
      }
    }
  }
  return targets.expands ? worse(result, { reach: 'outside', target: 'an expansion Michi does not resolve' }) : result;
}

/**
 * Where a read-only Run's call reaches. `canonical` is the broker's tool
 * name (bash, read, grep, find, ...): a shell call by the words of its
 * command line, a search tool by its folder and pattern, any other by the
 * path-like fields of its input (pathsOf).
 */
export function readOnlyCallReach(reach: ReadOnlyRunReach, canonical: string, input: unknown): ReadOnlyCallVerdict {
  const fields = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
  if (canonical === 'bash') return shellReach(reach, fields);
  let result = INSIDE;
  for (const target of pathsOf(fields)) {
    result = worse(result, pathReach(reach, target, reach.cwd));
    if (result.reach === 'denied') return result;
  }
  const folder = typeof fields.path === 'string' && fields.path ? fields.path : '.';
  if (CONTENT_SEARCH_TOOLS.has(canonical)) result = worse(result, pathReach(reach, folder, reach.cwd, true));
  if (NAME_SEARCH_TOOLS.has(canonical) && typeof fields.pattern === 'string') {
    // A pattern names below its folder; an absolute one stands alone. Only what comes before its first wildcard is a place.
    const pattern = fields.pattern;
    const start = pattern.search(GLOB);
    const fixed = start < 0 ? pattern : pattern.slice(0, start).replace(/[^/]*$/, '');
    if (fixed) {
      for (const base of folderBases(folder, reach.cwd, reach.home) ?? [reach.cwd]) result = worse(result, pathReach(reach, fixed, base));
    }
  }
  return result;
}
