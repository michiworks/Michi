#!/usr/bin/env node
// Every Michi install runs npm through here: `node scripts/native-install.mjs npm ci ...`.
//
// node-pty, which backend terminals need, is an optional dependency with no
// Linux prebuild, so npm compiles it with node-gyp at install time. node-gyp
// rejects the Python 3.7 some hosts default to, and npm drops an optional
// dependency whose build fails without failing the install. This points
// node-gyp at a newer Python it can find, then says so in the install log when
// node-pty still does not load, instead of leaving only an "Unavailable" row.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NEWER_PYTHONS = ['python3.13', 'python3.12', 'python3.11', 'python3.10', 'python3.9', 'python3.8'];

export function nodeGypEnvironment(env = process.env, pythonAtLeast38 = defaultPythonAtLeast38, findExecutable = findPython) {
  if (process.platform === 'win32' || env.npm_config_python || env.PYTHON || pythonAtLeast38(env)) return env;
  for (const name of NEWER_PYTHONS) {
    const found = findExecutable(name, env);
    if (found) return { ...env, npm_config_python: found };
  }
  return env;
}

function defaultPythonAtLeast38(env) {
  const result = spawnSync('python3', ['-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)'], { env, stdio: 'ignore' });
  return result.status === 0;
}

/**
 * Where a newer Python lives when PATH does not name it. The desktop app
 * updates a remote machine over a non-interactive SSH shell, whose PATH held
 * only Python 3.7 on 2026-12-21 while uv had a 3.12.
 */
function pythonDirsOffPath(env) {
  const uv = env.HOME ? path.join(env.HOME, '.local/share/uv/python') : null;
  let versions = [];
  try { if (uv) versions = readdirSync(uv); } catch { /* no uv Pythons */ }
  return versions.map((version) => path.join(uv, version, 'bin'));
}

export function findPython(name, env) {
  for (const dir of [...(env.PATH ?? '').split(path.delimiter), ...pythonDirsOffPath(env)]) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** Loads node-pty the way backend/dist/server.js resolves it; null when it loads. */
export function nodePtyLoadError(root = REPO_ROOT) {
  const result = spawnSync(process.execPath, ['-e', "require('node-pty')"], {
    cwd: path.join(root, 'backend'),
    encoding: 'utf8',
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  if (result.error) return result.error.message;
  if (result.status === 0) return null;
  return result.stderr.split('\n').find((line) => /^\w*Error:/.test(line.trim()))?.trim() || `exit ${result.status}`;
}

export function nodePtyWarning(error, env) {
  if (!error) return null;
  const python = env.npm_config_python || env.PYTHON || 'python3 on PATH';
  return [
    `Michi: terminals will be unavailable, node-pty did not load after install (${error}).`,
    `Michi: node-gyp used ${python}; it needs Python 3.8 or newer and a C++ compiler.`,
    'Michi: install them, then run npm run remote:install here and restart Michi.',
  ].join('\n');
}

// The Claude Agent SDK lists a native Claude Code build for every platform as
// an optional dependency, about 400 MB each, and npm installs the glibc and
// musl Linux builds side by side. Michi never starts them: every query passes
// the user's installed claude as pathToClaudeCodeExecutable
// (runtime/src/adapters/claude/claudeBinary.ts), and the backend build copies
// only the SDK's JavaScript (backend/scripts/build.mjs).
const UNUSED_SDK_BINARY = /^claude-agent-sdk-(?:darwin|linux|win32)-/;

/** Removes the SDK's native Claude Code packages from `root`; returns their names. */
export function removeUnusedSdkBinaries(root = REPO_ROOT) {
  const scope = path.join(root, 'node_modules', '@anthropic-ai');
  let names;
  try { names = readdirSync(scope); } catch { return []; }
  const removed = names.filter((name) => UNUSED_SDK_BINARY.test(name));
  for (const name of removed) rmSync(path.join(scope, name), { recursive: true, force: true });
  return removed;
}

/**
 * `env` less NODE_ENV: under NODE_ENV=production npm leaves out every
 * devDependency, and each Michi install builds from source with them (tsc,
 * vite). A remote backend runs in production mode, so a shell it started
 * passed that on: on 2026-12-15 `michi update` from Michi's Terminal
 * installed none of the lockfile's 575 dev packages and the build found no tsc.
 */
export function installEnvironment(env = process.env) {
  const { NODE_ENV: _mode, ...rest } = env;
  return rest;
}

export function runInstall(argv, { env = process.env, run = spawnSync, loadError = nodePtyLoadError, warn = console.warn, removeBinaries = removeUnusedSdkBinaries } = {}) {
  if (argv.length === 0) throw new Error('usage: node scripts/native-install.mjs <npm command...>');
  const installEnv = nodeGypEnvironment(installEnvironment(env));
  const result = run(argv[0], argv.slice(1), { env: installEnv, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) return result.status ?? 1;
  removeBinaries();
  const warning = nodePtyWarning(loadError(), installEnv);
  if (warning) warn(warning);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = runInstall(process.argv.slice(2));
}
