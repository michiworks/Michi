import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { findPython, nodeGypEnvironment, nodePtyWarning, removeUnusedSdkBinaries, runInstall } from './native-install.mjs';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

test('installs point node-gyp at a Python it accepts', () => {
  const env = { PATH: '/usr/bin:/opt/py/bin' };
  const found = (name) => (name === 'python3.12' ? '/opt/py/bin/python3.12' : null);
  assert.equal(nodeGypEnvironment(env, () => false, found).npm_config_python, '/opt/py/bin/python3.12');
  // A usable default, an explicit choice, or no newer Python leaves npm alone.
  assert.equal(nodeGypEnvironment(env, () => true, found), env);
  assert.equal(nodeGypEnvironment({ ...env, npm_config_python: '/x' }, () => false, found).npm_config_python, '/x');
  assert.equal(nodeGypEnvironment(env, () => false, () => null), env);
});

test('a Python that uv installed is found when PATH does not name it', (t) => {
  const home = mkdtempSync(path.join(tmpdir(), 'michi-native-install-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = path.join(home, '.local/share/uv/python/cpython-3.12.12-linux-x86_64-gnu/bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, 'python3.12'), '');
  assert.equal(findPython('python3.12', { PATH: '/nowhere', HOME: home }), path.join(bin, 'python3.12'));
  assert.equal(findPython('python3.0', { PATH: '/nowhere', HOME: home }), null);
});

test('an install whose node-pty does not load says why in its log', () => {
  const warnings = [];
  const calls = [];
  const status = runInstall(['npm', 'ci'], {
    env: { PATH: '', npm_config_python: '/opt/py/bin/python3.12' },
    run: (command, args, options) => { calls.push([command, args, options.env.npm_config_python]); return { status: 0 }; },
    loadError: () => "Error: Cannot find module 'node-pty'",
    warn: (line) => warnings.push(line),
    removeBinaries: () => [],
  });
  assert.equal(status, 0);
  assert.deepEqual(calls, [['npm', ['ci'], '/opt/py/bin/python3.12']]);
  assert.deepEqual(warnings, [[
    "Michi: terminals will be unavailable, node-pty did not load after install (Error: Cannot find module 'node-pty').",
    'Michi: node-gyp used /opt/py/bin/python3.12; it needs Python 3.8 or newer and a C++ compiler.',
    'Michi: install them, then run npm run remote:install here and restart Michi.',
  ].join('\n')]);
});

test("npm installs without the caller's NODE_ENV, so it keeps the build's devDependencies", () => {
  const seen = [];
  const run = (_command, _args, options) => { seen.push(options.env); return { status: 0 }; };
  const quiet = { loadError: () => null, warn: () => {}, removeBinaries: () => {}, run };
  assert.equal(runInstall(['npm', 'install'], { ...quiet, env: { PATH: '', PYTHON: '/py', NODE_ENV: 'production' } }), 0);
  assert.deepEqual(seen[0], { PATH: '', PYTHON: '/py' });
});

test('a failed npm keeps its status and a loading node-pty stays quiet', () => {
  let removals = 0;
  const quiet = { env: { PATH: '', PYTHON: '/py' }, loadError: () => null, warn: () => assert.fail('no warning expected'), removeBinaries: () => { removals += 1; } };
  assert.equal(runInstall(['npm', 'ci'], { ...quiet, run: () => ({ status: 7 }) }), 7);
  assert.equal(removals, 0, 'a failed install is left as npm left it');
  assert.equal(runInstall(['npm', 'ci'], { ...quiet, run: () => ({ status: 0 }) }), 0);
  assert.equal(removals, 1, 'a finished install drops the SDK binaries');
  assert.equal(nodePtyWarning(null, {}), null);
});

test('an install drops the SDK\'s native Claude Code builds and keeps the SDK', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'michi-native-install-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const scope = path.join(root, 'node_modules', '@anthropic-ai');
  const names = ['claude-agent-sdk', 'claude-agent-sdk-linux-x64', 'claude-agent-sdk-linux-x64-musl', 'claude-agent-sdk-darwin-arm64', 'claude-agent-sdk-win32-x64', 'sdk'];
  for (const name of names) {
    mkdirSync(path.join(scope, name), { recursive: true });
    writeFileSync(path.join(scope, name, 'package.json'), '{}');
  }
  assert.deepEqual(removeUnusedSdkBinaries(root).sort(), ['claude-agent-sdk-darwin-arm64', 'claude-agent-sdk-linux-x64', 'claude-agent-sdk-linux-x64-musl', 'claude-agent-sdk-win32-x64']);
  assert.deepEqual(readdirSync(scope).sort(), ['claude-agent-sdk', 'sdk']);
  assert.deepEqual(removeUnusedSdkBinaries(path.join(root, 'missing')), [], 'a tree without the SDK is left alone');
});

// An npm install or ci that skips the helper drops node-pty on hosts whose
// python3 is 3.7, with nothing in the log (2026-11-30, three releases in a row).
const COMMAND_POSITION_NPM_INSTALL = /(?:^|&&|\|\||;|\(|\bif !?)\s*npm\s+(?:ci|install)\b/;

test('every Michi install runs npm through scripts/native-install.mjs', () => {
  const scripts = Object.entries(JSON.parse(read('package.json')).scripts).map(([name, value]) => [`package.json ${name}`, value]);
  const shellLines = ['install.sh', 'bin/michi', 'backend/src/services/remoteDesktopSetup.ts', 'scripts/remote-control.mjs']
    .flatMap((file) => read(file).split('\n').map((line, index) => [`${file}:${index + 1}`, line]))
    .filter(([, line]) => !line.trim().startsWith('#') && !line.trim().startsWith('//'));
  const bypasses = [...scripts, ...shellLines]
    .filter(([, line]) => COMMAND_POSITION_NPM_INSTALL.test(line))
    .map(([where]) => where);
  assert.deepEqual(bypasses, [], 'run these through node scripts/native-install.mjs');
  // The remote build installs through the same helper.
  assert.equal(JSON.parse(read('package.json')).scripts['remote:setup'], 'node scripts/remote-setup.mjs');
  assert.match(read('scripts/remote-setup.mjs'), /run\('npm', \['run', 'remote:install'\]/, 'remote:setup installs through remote:install');
});
