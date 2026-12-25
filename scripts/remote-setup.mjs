#!/usr/bin/env node
// Builds a remote backend checkout: packages, then shared, the backend and the
// frontend. `michi update` clones a new checkout for every revision and builds
// it while the running backend keeps serving, so this build is on the update's
// critical path.
//
// MICHI_REUSE_FROM names the checkout the update replaces (bin/michi
// remote_update and buildRemoteUpdateScript both set it). When that checkout
// was built from the same inputs, its work still holds:
//   - the same package-lock.json: its node_modules are hard-linked, not installed,
//     unless they lack node-pty
//   - the same sources for a part: its build output is copied, not rebuilt
// Everything that differs is built from source as usual. Without
// MICHI_REUSE_FROM (a first install) nothing is reused.
//
// The packages (about 850 MB) are needed to build, not to run: the backend
// bundles carry theirs. So a release checkout ends its build by moving them to
// the build cache beside `releases/` (MICHI_BUILD_CACHE names another place),
// keeping only node-pty, and the next update with the same lockfile moves
// them back in for its build. A release then holds about a fifth of what it did.

import { execFileSync, spawn } from 'node:child_process';
import {
  copyFileSync, cpSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, renameSync,
  rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { usePrivateGlibc } from './node-glibc.mjs';

export const REUSE_FROM_ENV = 'MICHI_REUSE_FROM';
export const BUILD_CACHE_ENV = 'MICHI_BUILD_CACHE';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Where npm can nest packages: the root and every workspace that has packages of its own.
const MODULE_DIRS = ['.', 'backend', 'shared', 'runtime', 'frontend', 'review'];
// What node-pty loads at run time (its lib/utils.js loadNativeModule). It is
// the one package the backend bundles leave to be loaded from node_modules
// (the `external` lists in backend/scripts/build.mjs).
const NODE_PTY_RUNTIME = ['package.json', 'lib', 'build/Release', `prebuilds/${process.platform}-${process.arch}`];
// Compiler intermediates node-gyp leaves in build/Release.
const BUILD_INTERMEDIATES = new Set(['obj.target', '.deps', 'obj']);

/** The tree hash git records for `path` at HEAD, or null outside a git checkout. */
function sourceTree(root, dir) {
  try {
    return execFileSync('git', ['rev-parse', `HEAD:${dir}`], {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim() || null;
  } catch { return null; }
}

/** Every directory's sources in `root` match `from`, which is a git checkout at
 *  the revision it was built from. A checkout that is not one rebuilds. */
export function sameSources(from, root, dirs) {
  return dirs.every((dir) => {
    const theirs = sourceTree(from, dir);
    return !!theirs && theirs === sourceTree(root, dir);
  });
}

/** Links every file of `src` into `dst`: only directories and entries are made,
 *  so a package tree is reused without copying its files. Reads through a link
 *  touch the same file, which is why a linked tree is never installed into (see
 *  reusePlan). Copies a file only where a hard link is impossible, such as
 *  across devices. */
export function linkTree(src, dst) {
  const stat = lstatSync(src);
  if (stat.isSymbolicLink()) {
    mkdirSync(dirname(dst), { recursive: true });
    symlinkSync(readlinkSync(src), dst);
    return;
  }
  if (stat.isDirectory()) {
    mkdirSync(dst, { recursive: true });
    for (const name of readdirSync(src)) linkTree(join(src, name), join(dst, name));
    return;
  }
  mkdirSync(dirname(dst), { recursive: true });
  try { linkSync(src, dst); } catch { copyFileSync(src, dst); }
}

/** Where the packages of the checkout at `root` are kept between builds, or
 *  null for a checkout that keeps its own, such as a development checkout. */
export function buildCacheDir(root, env = process.env) {
  if (env[BUILD_CACHE_ENV]) return resolve(env[BUILD_CACHE_ENV]);
  const releases = dirname(resolve(root));
  return basename(releases) === 'releases' ? join(dirname(releases), 'build-cache') : null;
}

/** The lockfile whose packages `cache` holds, or null for an empty cache. */
function cachedLockfile(cache) {
  try { return readFileSync(join(cache, 'lockfile'), 'utf8').trim() || null; } catch { return null; }
}

/**
 * What each step of the build can reuse from `from` and the build cache. Pure:
 * it reads the checkouts and runs no build.
 */
export function reusePlan({ root = ROOT, from, cache = null } = {}) {
  const reuse = from && existsSync(from) ? from : null;
  // Installing over a linked tree would write through the links into the tree
  // it was linked from, so packages are linked only when the same ones are
  // already installed. npm rewrites the lockfile it installed from, so the
  // committed lockfile is what names the installed packages.
  const lockfile = sourceTree(root, 'package-lock.json');
  const sameLockfile = !!reuse && !!lockfile && sourceTree(reuse, 'package-lock.json') === lockfile;
  const cached = !!cache && !!lockfile && cachedLockfile(cache) === lockfile ? join(cache, 'tree') : null;
  // A release from before the build cache still has its own packages.
  const installed = cached ?? (sameLockfile && existsSync(join(reuse, 'node_modules')) ? reuse : null);
  // npm drops node-pty when it cannot compile it. Reusing those packages would
  // leave every later release without terminals, so they are installed again.
  const modules = installed && installedNodePty(installed) ? installed : null;
  const unchanged = (dirs) => sameLockfile && !!modules && sameSources(reuse, root, dirs);
  return {
    from: reuse,
    modules,
    shared: unchanged(['shared']) && existsSync(join(reuse, 'shared/dist')),
    frontend: unchanged(['frontend', 'shared', 'review']) && existsSync(join(reuse, 'frontend/build')),
    // The backend's typecheck reads shared's declarations and its packages, so
    // it is skipped only when those and the backend sources are all the same.
    typecheck: unchanged(['backend', 'runtime', 'shared', 'review']),
  };
}

/** Runs a command to completion with its output where ours goes. */
function run(command, args, cwd, env = process.env) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { cwd, env, stdio: 'inherit' });
    child.on('error', fail);
    child.on('exit', (code, signal) => done({ command: args.join(' '), code, signal }));
  });
}

function requireOk(results) {
  const bad = results.find((result) => result.code !== 0 || result.signal);
  if (bad) throw new Error(`remote-setup: ${bad.command} failed (${bad.signal ?? `exit ${bad.code}`})`);
}

/** The bin `name` that `pkg` installs, resolved from the frontend's packages as npm runs it. */
function tool(root, pkg, name) {
  const from = createRequire(join(root, 'frontend', 'package.json'));
  const dir = dirname(from.resolve(`${pkg}/package.json`));
  const bin = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).bin;
  return join(dir, typeof bin === 'string' ? bin : bin[name]);
}

function copyDirectory(src, dst) {
  rmSync(dst, { recursive: true, force: true });
  mkdirSync(dst, { recursive: true });
  for (const name of readdirSync(src)) copyEntry(join(src, name), join(dst, name));
}
function copyEntry(src, dst) {
  const stat = lstatSync(src);
  if (stat.isSymbolicLink()) symlinkSync(readlinkSync(src), dst);
  else if (stat.isDirectory()) copyDirectory(src, dst);
  else copyFileSync(src, dst);
}

/** Where node-pty is installed in `root`, found the way the backend bundle
 *  resolves it from backend/dist, or null when it is not installed there. */
function installedNodePty(root) {
  for (const dir of ['backend', '.']) {
    const path = join(root, dir, 'node_modules', 'node-pty');
    if (existsSync(join(path, 'package.json'))) return join(dir, 'node_modules', 'node-pty');
  }
  return null;
}

/**
 * Moves the packages of the built checkout at `root` into `cache`, replacing
 * the ones it held, and leaves the checkout node-pty's run-time files, copied
 * so the cache never changes a release that serves. When a step fails the
 * packages go back where they were: the release then runs as before, only
 * larger.
 */
export function movePackagesToCache({ root = ROOT, cache, log = console.log }) {
  const lockfile = sourceTree(root, 'package-lock.json');
  if (!lockfile) return false;
  const next = `${cache}.next`;
  const pty = installedNodePty(root);
  const moved = [];
  try {
    rmSync(next, { recursive: true, force: true });
    for (const dir of MODULE_DIRS) {
      const from = join(root, dir, 'node_modules');
      if (!lstatSync(from, { throwIfNoEntry: false })?.isDirectory()) continue;
      const to = join(next, 'tree', dir, 'node_modules');
      mkdirSync(dirname(to), { recursive: true });
      renameSync(from, to);
      moved.push([from, to]);
    }
    if (pty) {
      for (const file of NODE_PTY_RUNTIME) {
        const src = join(next, 'tree', pty, file);
        if (!existsSync(src)) continue;
        cpSync(src, join(root, pty, file), {
          recursive: true, filter: (path) => !path.split(sep).some((part) => BUILD_INTERMEDIATES.has(part)),
        });
      }
    }
    writeFileSync(join(next, 'lockfile'), `${lockfile}\n`);
    rmSync(cache, { recursive: true, force: true });
    renameSync(next, cache);
    log(`remote-setup: moved the packages to ${cache}${pty ? '; this checkout keeps node-pty' : ''}`);
    return true;
  } catch (error) {
    for (const [from, to] of moved.reverse()) {
      try {
        rmSync(from, { recursive: true, force: true });
        renameSync(to, from);
      } catch { /* the release still has its bundles; node-pty may be missing */ }
    }
    rmSync(next, { recursive: true, force: true });
    log(`remote-setup: kept the packages in this checkout: ${error instanceof Error ? error.message : error}`);
    return false;
  }
}

/**
 * Moves the cached packages into the checkout at `root` for its build, which
 * hands them back with movePackagesToCache. Renaming costs nothing where
 * linking each file took seconds. The stamp goes first, so a build that never
 * hands them back leaves an empty cache, not a wrong one.
 */
export function takePackagesFromCache({ root = ROOT, cache }) {
  rmSync(join(cache, 'lockfile'), { force: true });
  for (const dir of MODULE_DIRS) {
    const from = join(cache, 'tree', dir, 'node_modules');
    const to = join(root, dir, 'node_modules');
    if (!existsSync(from) || existsSync(to)) continue;
    try { renameSync(from, to); } catch { linkTree(from, to); }
  }
}

export async function remoteSetup({ root = ROOT, env = process.env, log = console.log } = {}) {
  // First, so the build already runs on it.
  await usePrivateGlibc({ log });
  const cache = buildCacheDir(root, env);
  const plan = reusePlan({ root, from: env[REUSE_FROM_ENV], cache });

  if (plan.modules) {
    log(`remote-setup: reusing packages from ${plan.modules}`);
    if (cache && plan.modules === join(cache, 'tree')) takePackagesFromCache({ root, cache });
    else {
      for (const dir of MODULE_DIRS) {
        const from = join(plan.modules, dir, 'node_modules');
        const to = join(root, dir, 'node_modules');
        if (!existsSync(from) || existsSync(to)) continue;
        linkTree(from, to);
      }
    }
  } else {
    requireOk([await run('npm', ['run', 'remote:install'], root, env)]);
  }
  // From here the packages are complete, so they go to the cache even when the
  // build fails: the next attempt starts from them.
  try {
    await build(root, plan, env, log);
  } finally {
    if (cache) movePackagesToCache({ root, cache, log });
  }
}

async function build(root, plan, env, log) {
  // Resolved from the packages just put in place: a fresh checkout has none yet.
  const tsc = tool(root, 'typescript', 'tsc');

  // The backend's typecheck and bundle read shared's declarations, so shared is
  // built first. The frontend reads shared's sources directly and does not need
  // it, but the build ends with its slowest step either way.
  if (plan.shared) {
    log(`remote-setup: reusing shared's build from ${plan.from}`);
    copyDirectory(join(plan.from, 'shared/dist'), join(root, 'shared/dist'));
  } else {
    requireOk([await run(process.execPath, [tsc, '-b', 'tsconfig.json'], join(root, 'shared'), env)]);
  }

  const steps = [];
  if (plan.frontend) {
    log(`remote-setup: reusing the frontend build from ${plan.from}`);
    copyDirectory(join(plan.from, 'frontend/build'), join(root, 'frontend/build'));
  } else {
    steps.push(run(process.execPath, [tool(root, 'vite', 'vite'), 'build'], join(root, 'frontend'), env));
  }
  if (plan.typecheck) log('remote-setup: backend sources unchanged; keeping their typecheck');
  else steps.push(run(process.execPath, [tsc, '--noEmit'], join(root, 'backend'), env));
  // The bundle carries this checkout's revision, so it is always rebuilt.
  steps.push(run(process.execPath, ['scripts/build.mjs'], join(root, 'backend'), env));
  requireOk(await Promise.all(steps));
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  remoteSetup().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
