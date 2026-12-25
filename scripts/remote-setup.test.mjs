import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { buildCacheDir, linkTree, movePackagesToCache, reusePlan, takePackagesFromCache } from './remote-setup.mjs';

const rootPackage = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
const backendPackage = JSON.parse(await readFile(new URL('../backend/package.json', import.meta.url), 'utf8'));

test('remote setup installs web, backend, shared and runtime workspaces without Electron', () => {
  assert.equal(rootPackage.scripts?.['remote:setup'], 'node scripts/remote-setup.mjs');
  const command = rootPackage.scripts?.['remote:install'];
  assert.equal(typeof command, 'string');
  assert.match(command, /^node scripts\/native-install\.mjs npm install /);
  assert.match(command, /--workspace backend/);
  assert.match(command, /--workspace shared/);
  assert.match(command, /--workspace runtime/);
  assert.match(command, /--workspace frontend/);
  assert.match(command, /--include-workspace-root=false/);
});

test('remote setup moves Node off the sysroot glibc before it builds', async () => {
  const source = await readFile(new URL('./remote-setup.mjs', import.meta.url), 'utf8');
  assert.match(source, /export async function remoteSetup\([^\n]*\n(?:\s*\/\/[^\n]*\n)*\s*await usePrivateGlibc\(/);
});

test('backend links the runtime workspace by path, not by registry version', () => {
  assert.ok(rootPackage.workspaces?.includes('runtime'));
  assert.equal(backendPackage.dependencies?.['michi-runtime'], 'file:../runtime');
});

test('node-pty is optional, so remote setup never fails on building it', () => {
  // Backend terminals use it where it builds; elsewhere they report unavailable.
  assert.ok(rootPackage.optionalDependencies?.['node-pty']);
  assert.ok(backendPackage.optionalDependencies?.['node-pty']);
  for (const pkg of [rootPackage, backendPackage]) {
    assert.equal(pkg.dependencies?.['node-pty'], undefined);
    assert.equal(pkg.devDependencies?.['node-pty'], undefined);
  }
});

test('node-pty is the one package a release loads from node_modules', async () => {
  // A release keeps no other package (movePackagesToCache), so a bundle may
  // leave out only node-pty, Node's own modules and what is loaded another way.
  const build = await readFile(new URL('../backend/scripts/build.mjs', import.meta.url), 'utf8');
  const externals = [...build.matchAll(/external:\s*\[([^\]]*)\]/g)]
    .flatMap(([, list]) => [...list.matchAll(/"([^"]+)"/g)].map(([, name]) => name));
  const loadedOtherwise = new Set([
    'node:*',
    'quickjs-wasi/quickjs.wasm', // copied to backend/dist/quickjs.wasm
    '@anthropic-ai/claude-agent-sdk', // only source runs import it; bundles load dist/claude-sdk
  ]);
  assert.ok(externals.includes('node:*'), 'no external list was read from backend/scripts/build.mjs');
  assert.deepEqual(externals.filter((name) => !loadedOtherwise.has(name)), ['node-pty'],
    'A new external is loaded from node_modules at run time, which a release no longer has: bundle it, or keep its'
    + ' run-time files in the release as movePackagesToCache does for node-pty.');
});

// Two checkouts of the same remote build, the way an update has the running one
// and its successor side by side.
function checkouts(change) {
  const root = mkdtempSync(join(tmpdir(), 'michi-remote-setup-'));
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const write = (cwd, file, text) => {
    mkdirSync(join(cwd, file, '..'), { recursive: true });
    writeFileSync(join(cwd, file), text);
  };
  const commit = (cwd, message) => {
    git(cwd, 'add', '-A');
    git(cwd, '-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-qm', message);
  };
  const old = join(root, 'old');
  const next = join(root, 'next');
  git(root, 'init', '-q', '-b', 'dev', old);
  for (const file of ['package-lock.json', 'frontend/src/a.ts', 'shared/src/a.ts', 'backend/src/a.ts', 'runtime/src/a.ts', 'review/src/a.ts']) {
    write(old, file, `${file}\n`);
  }
  commit(old, 'first');
  // What npm install leaves behind, plus the build outputs of that revision.
  write(old, 'node_modules/pkg/index.js', 'module.exports = 1;\n');
  write(old, 'node_modules/node-pty/package.json', '{"name":"node-pty"}\n');
  write(old, 'shared/dist/index.js', 'exports.shared = 1;\n');
  write(old, 'frontend/build/index.html', '<html></html>\n');
  git(root, 'clone', '-q', '--branch', 'dev', old, next);
  for (const [file, text] of Object.entries(change)) write(next, file, text);
  commit(next, 'second');
  return { root, old, next, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test('an update reuses the packages and build outputs whose sources did not change', () => {
  const fixture = checkouts({ 'frontend/src/a.ts': 'changed\n' });
  try {
    const plan = reusePlan({ root: fixture.next, from: fixture.old });
    assert.equal(plan.modules, fixture.old, 'the same lockfile means the same installed packages');
    assert.equal(plan.shared, true, 'shared is untouched');
    assert.equal(plan.frontend, false, 'the frontend changed and is built again');
    assert.equal(plan.typecheck, true, 'the backend is untouched, so its typecheck is not run again');

    const backendOnly = checkouts({ 'backend/src/a.ts': 'changed\n' });
    try {
      const other = reusePlan({ root: backendOnly.next, from: backendOnly.old });
      assert.equal(other.frontend, true, 'an untouched frontend keeps its build');
      assert.equal(other.typecheck, false, 'the backend changed and is typechecked again');
      assert.equal(other.shared, true);
    } finally { backendOnly.cleanup(); }
  } finally { fixture.cleanup(); }
});

test('a changed lockfile or another checkout is never reused', () => {
  const fixture = checkouts({ 'package-lock.json': '{"lockfileVersion":3}\n' });
  try {
    const plan = reusePlan({ root: fixture.next, from: fixture.old });
    assert.equal(plan.modules, null, 'packages are installed again for a new lockfile');
    assert.equal(plan.shared, false, 'shared is built again against the new packages');
    assert.equal(plan.frontend, false);
    assert.equal(plan.typecheck, false);
    const fresh = reusePlan({ root: fixture.next });
    assert.deepEqual([fresh.modules, fresh.shared, fresh.frontend, fresh.typecheck], [null, false, false, false]);
  } finally { fixture.cleanup(); }
});

test('packages without node-pty are installed again, not reused', () => {
  const fixture = checkouts({ 'backend/src/a.ts': 'changed\n' });
  const cache = join(fixture.root, 'build-cache');
  try {
    installPackages(fixture.next);
    rmSync(join(fixture.next, 'node_modules/node-pty'), { recursive: true });
    assert.equal(movePackagesToCache({ root: fixture.next, cache, log: () => {} }), true);
    assert.equal(reusePlan({ root: fixture.next, from: fixture.old, cache }).modules, null, 'from the cache');
    rmSync(join(fixture.old, 'node_modules/node-pty'), { recursive: true });
    assert.equal(reusePlan({ root: fixture.next, from: fixture.old }).modules, null, 'from the release it replaces');
  } finally { fixture.cleanup(); }
});

test('linked packages share their files and keep the links of the source tree', () => {
  const root = mkdtempSync(join(tmpdir(), 'michi-link-tree-'));
  try {
    mkdirSync(join(root, 'from/nested'), { recursive: true });
    writeFileSync(join(root, 'from/nested/file.js'), 'shared\n');
    linkSync(join(root, 'from/nested/file.js'), join(root, 'same-device'));
    symlinkSync('../target', join(root, 'from/nested/link.js'));
    linkTree(join(root, 'from'), join(root, 'to'));

    assert.equal(statSync(join(root, 'to/nested/file.js')).ino, statSync(join(root, 'from/nested/file.js')).ino);
    assert.equal(lstatSync(join(root, 'to/nested/link.js')).isSymbolicLink(), true);
    assert.equal(readlinkSync(join(root, 'to/nested/link.js')), '../target');
    assert.equal(readFileSync(join(root, 'to/nested/file.js'), 'utf8'), 'shared\n');
    // A linked file outlives the directory it was linked from.
    rmSync(join(root, 'from'), { recursive: true, force: true });
    assert.equal(readFileSync(join(root, 'to/nested/file.js'), 'utf8'), 'shared\n');
    assert.equal(existsSync(join(root, 'to/nested/file.js')), true);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a release keeps its packages in the build cache beside releases/; other checkouts keep their own', () => {
  assert.equal(buildCacheDir('/r/devdesktop/releases/abc-1', {}), '/r/devdesktop/build-cache');
  assert.equal(buildCacheDir('/home/u/src/Michi', {}), null, 'a development checkout keeps its packages');
  assert.equal(buildCacheDir('/r/devdesktop/source', { MICHI_BUILD_CACHE: '/r/devdesktop/build-cache' }), '/r/devdesktop/build-cache');
});

const write = (file, text = '') => {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, text);
};
const lockfileOf = (root) => execFileSync('git', ['rev-parse', 'HEAD:package-lock.json'], { cwd: root, encoding: 'utf8' }).trim();
const platformPrebuild = `prebuilds/${process.platform}-${process.arch}`;

/** What `npm run remote:install` leaves in `root`, with node-pty built in place. */
function installPackages(root) {
  write(join(root, 'node_modules/pkg/index.js'), 'module.exports = 1;\n');
  write(join(root, 'frontend/node_modules/vite/index.js'), 'build tool\n');
  const pty = join(root, 'node_modules/node-pty');
  write(join(pty, 'package.json'), '{"name":"node-pty","main":"lib/index.js"}\n');
  write(join(pty, 'lib/index.js'), 'native\n');
  write(join(pty, 'src/unix/pty.cc'), 'source\n');
  write(join(pty, 'build/Release/pty.node'), 'binary\n');
  write(join(pty, 'build/Release/obj.target/pty/src/unix/pty.o'), 'object\n');
  write(join(pty, platformPrebuild, 'pty.node'), 'prebuild\n');
  write(join(pty, 'prebuilds/other-arch/pty.node'), 'another platform\n');
}

test('a built release moves its packages to the cache and keeps only what node-pty loads', () => {
  const fixture = checkouts({ 'backend/src/a.ts': 'changed\n' });
  const cache = join(fixture.root, 'build-cache');
  try {
    write(join(cache, 'tree/node_modules/stale/index.js'), 'from an older lockfile\n');
    write(join(cache, 'lockfile'), 'older\n');
    installPackages(fixture.next);
    const logs = [];

    assert.equal(movePackagesToCache({ root: fixture.next, cache, log: (line) => logs.push(line) }), true);

    assert.equal(readFileSync(join(cache, 'lockfile'), 'utf8').trim(), lockfileOf(fixture.next));
    assert.equal(existsSync(join(cache, 'tree/node_modules/stale')), false, 'the older packages are replaced');
    assert.equal(readFileSync(join(cache, 'tree/node_modules/pkg/index.js'), 'utf8'), 'module.exports = 1;\n');
    assert.equal(existsSync(join(cache, 'tree/frontend/node_modules/vite/index.js')), true);
    assert.equal(existsSync(join(fixture.next, 'frontend/node_modules')), false);
    assert.equal(existsSync(join(fixture.next, 'node_modules/pkg')), false);
    const pty = join(fixture.next, 'node_modules/node-pty');
    for (const file of ['package.json', 'lib/index.js', 'build/Release/pty.node', `${platformPrebuild}/pty.node`]) {
      assert.equal(existsSync(join(pty, file)), true, `node-pty keeps ${file}`);
    }
    for (const file of ['src', 'build/Release/obj.target', 'prebuilds/other-arch']) {
      assert.equal(existsSync(join(pty, file)), false, `node-pty drops ${file}`);
    }
    assert.notEqual(statSync(join(pty, 'lib/index.js')).ino, statSync(join(cache, 'tree/node_modules/node-pty/lib/index.js')).ino,
      'node-pty is copied, so the cache never changes a release that serves');
    assert.match(logs.join('\n'), /moved the packages to .*build-cache; this checkout keeps node-pty/);

    // The next update takes its packages from the cache, though the release it
    // replaces no longer has any, and still reuses that release's builds.
    rmSync(join(fixture.old, 'node_modules'), { recursive: true });
    const plan = reusePlan({ root: fixture.next, from: fixture.old, cache });
    assert.equal(plan.modules, join(cache, 'tree'));
    assert.equal(plan.frontend, true, 'the release it replaces was built from the same packages');
    assert.equal(reusePlan({ root: fixture.next, from: fixture.old, cache: join(fixture.root, 'empty') }).modules, null);

    // A build moves them in and hands them back; while they are out, no other build counts on the cache.
    const build = fixture.old;
    takePackagesFromCache({ root: build, cache });
    assert.equal(readFileSync(join(build, 'node_modules/pkg/index.js'), 'utf8'), 'module.exports = 1;\n');
    assert.equal(existsSync(join(build, 'frontend/node_modules/vite/index.js')), true);
    assert.equal(reusePlan({ root: fixture.next, cache }).modules, null);
    assert.equal(movePackagesToCache({ root: build, cache, log: () => {} }), true);
    assert.equal(reusePlan({ root: fixture.next, cache }).modules, join(cache, 'tree'));
    assert.equal(existsSync(join(build, 'node_modules/node-pty/build/Release/pty.node')), true);
  } finally { fixture.cleanup(); }
});

test('a release whose packages cannot move keeps them all', () => {
  const fixture = checkouts({ 'backend/src/a.ts': 'changed\n' });
  const cache = join(fixture.root, 'build-cache');
  try {
    installPackages(fixture.next);
    // A FIFO cannot be copied, so keeping node-pty fails after the packages moved.
    execFileSync('mkfifo', [join(fixture.next, 'node_modules/node-pty/lib/pipe')]);
    const logs = [];

    assert.equal(movePackagesToCache({ root: fixture.next, cache, log: (line) => logs.push(line) }), false);

    assert.equal(readFileSync(join(fixture.next, 'node_modules/pkg/index.js'), 'utf8'), 'module.exports = 1;\n');
    assert.equal(existsSync(join(fixture.next, 'frontend/node_modules/vite/index.js')), true);
    assert.equal(existsSync(join(fixture.next, 'node_modules/node-pty/src/unix/pty.cc')), true);
    assert.equal(existsSync(cache), false);
    assert.equal(existsSync(`${cache}.next`), false);
    assert.match(logs.join('\n'), /kept the packages in this checkout/);
  } finally { fixture.cleanup(); }
});
