/**
 * A2 (user decision 2026-11-24): what a read-only Agent Run may read. The
 * denied list Codex's sandbox and the Run's broker share, and where one call
 * reaches, on a fictional machine (helpers/readOnlyReachFixture.ts) whose
 * "credentials" are placeholder files.
 */

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalPath, expandBraces, readOnlyCallReach, readOnlyRunReach, relocatedCredentialPaths, secretFilesUnder, type ReadOnlyRunReach } from '../src/agents/runs/readOnlyRunReach';
import { reachFixture, type ReachFixture } from './helpers/readOnlyReachFixture';

describe('a read-only Run\'s reach', () => {
  let fx: ReachFixture;
  let reach: ReadOnlyRunReach;
  before(() => {
    fx = reachFixture();
    reach = readOnlyRunReach(fx.worktree, fx.sources);
  });
  after(() => fx.cleanup());

  const verdict = (tool: string, input: Record<string, unknown>) => readOnlyCallReach(reach, tool, input).reach;

  it('denies the credential stores and Michi\'s data by their real paths, never through the linked home', () => {
    for (const relative of ['.aws', '.auth', '.ssh', '.claude.json', '.codex/auth.json', '.local/share/kiro-cli', '.cache',
      '.michi/data.db', '.michi/remote.env', '.michi/config.json', '.michi/agent-runs']) {
      assert.ok(reach.deniedPaths.includes(path.join(fx.realHome, relative)), relative);
    }
    assert.ok(!reach.deniedPaths.includes(path.join(fx.realHome, '.michi', 'skills')), 'Michi\'s skill library is read freely');
    assert.ok(reach.deniedPaths.includes(canonicalPath('/tmp/krb5cc_4242')));
    assert.ok(reach.deniedPaths.every((entry) => !entry.startsWith(`${fx.home}/`)), 'bwrap cannot mount under a linked folder');
    assert.equal(reach.cwd, fx.worktree);
    assert.equal(readOnlyRunReach(fx.worktree, { ...fx.sources, skillRoots: [] }).deniedPaths.includes(path.join(fx.realHome, '.michi')), true,
      'without a skill folder in it, the whole folder');
  });

  it('denies credential stores a variable moved, and, for a Run going online, the secret-named files of its cwd', async () => {
    assert.deepEqual(relocatedCredentialPaths({ CODEX_HOME: '/opt/codex', CLAUDE_CONFIG_DIR: '/opt/claude', AWS_SHARED_CREDENTIALS_FILE: '/opt/aws/creds',
      AWS_CONFIG_FILE: 'relative/config', KUBECONFIG: `/k/one${path.delimiter}/k/two` }), ['/opt/codex/auth.json', '/opt/claude/.credentials.json', '/opt/aws/creds', '/k/one', '/k/two']);
    const moved = path.join(fx.realHome, 'elsewhere', 'auth.json');
    assert.ok(readOnlyRunReach(fx.worktree, { ...fx.sources, relocatedCredentials: [moved] }).deniedPaths.includes(moved));

    const env = path.join(fx.worktree, 'service', '.env');
    const key = path.join(fx.worktree, 'deploy', 'id_rsa');
    const vendored = path.join(fx.worktree, 'node_modules', 'pkg', '.env');
    for (const file of [env, key, vendored]) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'placeholder'); }
    try {
      const online = readOnlyRunReach(fx.worktree, fx.sources, await secretFilesUnder(fx.worktree));
      assert.equal(online.secretFilesComplete, true);
      assert.ok(online.deniedPaths.includes(canonicalPath(env)) && online.deniedPaths.includes(canonicalPath(key)));
      assert.ok(!online.deniedPaths.includes(canonicalPath(vendored)), 'dependencies are not scanned');
      assert.ok(!readOnlyRunReach(fx.worktree, fx.sources).deniedPaths.includes(canonicalPath(env)), 'an offline Run is not scanned');
      assert.equal((await secretFilesUnder(fx.worktree, 1)).complete, false, 'a scan past its limit says it stopped short');
    } finally { for (const file of [env, key, vendored]) fs.rmSync(file, { force: true }); }
  });

  it('lets other work run during a secret scan of many folders, and says it is incomplete when one cannot be read', async () => {
    const root = fs.mkdtempSync(path.join(fx.worktree, 'many-'));
    for (let i = 0; i < 100; i++) fs.mkdirSync(path.join(root, `folder-${i}`, 'inner'), { recursive: true });
    fs.writeFileSync(path.join(root, 'folder-7', 'inner', '.env'), 'placeholder');
    try {
      let turns = 0;
      const tick = () => { turns++; next = setImmediate(tick); };
      let next = setImmediate(tick);
      const scan = await secretFilesUnder(root).finally(() => clearImmediate(next));
      assert.deepEqual(scan, { files: [path.join(root, 'folder-7', 'inner', '.env')], complete: true });
      assert.ok(turns > 0, 'the event loop turned while it scanned');
      assert.equal((await secretFilesUnder(path.join(root, 'gone'))).complete, false);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('splits Michi\'s data folder around a Run whose worktree is inside it, still denying its secrets', () => {
    const cwd = path.join(fx.home, '.michi', 'agent-runs', 'worktrees', 'this-run');
    fs.mkdirSync(cwd, { recursive: true });
    const inside = readOnlyRunReach(cwd, fx.sources);
    const michi = path.join(fx.realHome, '.michi');
    assert.ok(!inside.deniedPaths.includes(michi));
    for (const denied of ['data.db', 'remote.env', 'config.json', 'data.db-wal', 'agent-runs/worktrees/other-run']) {
      assert.ok(inside.deniedPaths.includes(path.join(michi, denied)), denied);
    }
    assert.ok(inside.deniedPaths.every((entry) => !canonicalPath(cwd).startsWith(entry)), 'its own folder stays readable');
    assert.ok(!inside.deniedPaths.includes(path.join(michi, 'skills')), 'skills stay readable');
    assert.equal(readOnlyCallReach(inside, 'read', { file_path: path.join(fx.home, '.michi', 'data.db') }).reach, 'denied');
    assert.equal(readOnlyCallReach(inside, 'read', { file_path: 'notes.md' }).reach, 'inside');
    // esbuild reads the package.json of every folder above the file it bundles (Vitest's config,
    // Vite's, every vite build), so the one in Michi's data folder stays readable; a sibling
    // Run's worktree does not.
    assert.ok(!inside.deniedPaths.includes(path.join(michi, 'package.json')));
    assert.notEqual(readOnlyCallReach(inside, 'read', { file_path: path.join(fx.home, '.michi', 'package.json') }).reach, 'denied');
    assert.equal(readOnlyCallReach(inside, 'read', { file_path: path.join(fx.home, '.michi', 'agent-runs', 'worktrees', 'other-run', 'package.json') }).reach, 'denied');
  });

  it('leaves off the list the locks and temporary files Michi removes again, which the sandbox cannot mask once gone', () => {
    // 2026-12-24: `michi update` held remote-recovery.lock while the new backend resumed its Runs; once it was
    // removed, every Codex command failed (bwrap: Can't mkdir …/remote-recovery.lock: Read-only file system).
    const michi = path.join(fx.realHome, '.michi');
    const cwd = path.join(michi, 'agent-runs', 'worktrees', 'this-run');
    fs.mkdirSync(cwd, { recursive: true });
    const transient = ['remote-recovery.lock', 'config.json.lock', 'mobile-access.json.tmp-4242', 'workflow.ab12.tmp'];
    fs.mkdirSync(path.join(michi, 'remote-recovery.lock'));
    for (const file of transient.slice(1)) fs.writeFileSync(path.join(michi, file), '{}');
    try {
      const denied = readOnlyRunReach(cwd, fx.sources).deniedPaths;
      for (const entry of transient) assert.ok(!denied.includes(path.join(michi, entry)), entry);
      for (const entry of ['data.db', 'config.json', 'mobile-access.json', 'agent-runs/worktrees/other-run']) {
        assert.ok(denied.includes(path.join(michi, entry)), entry);
      }
    } finally {
      for (const entry of transient) fs.rmSync(path.join(michi, entry), { recursive: true, force: true });
    }
  });

  it('leaves the package.json of each npm workspace beside a Run\'s worktree readable, and nothing else in it', () => {
    // npm reads the package.json above the Run's and the one of every workspace it names; a denied one stops it (EACCES).
    const michi = path.join(fx.realHome, '.michi');
    const cwd = path.join(michi, 'agent-runs', 'worktrees', 'this-run');
    const linked = path.join(fx.outside, 'linked-workspace');
    const original = fs.readFileSync(path.join(michi, 'package.json'));
    fs.mkdirSync(cwd, { recursive: true });
    for (const dir of [path.join(michi, 'frontend', 'src'), path.join(michi, 'not-a-workspace'), linked]) fs.mkdirSync(dir, { recursive: true });
    fs.symlinkSync(linked, path.join(michi, 'linked'));
    for (const file of ['frontend/package.json', 'frontend/.env', 'not-a-workspace/package.json', 'linked/package.json']) fs.writeFileSync(path.join(michi, file), '{}');
    const deniedWith = (manifest: string) => {
      fs.writeFileSync(path.join(michi, 'package.json'), manifest);
      return readOnlyRunReach(cwd, fx.sources).deniedPaths;
    };
    try {
      const denied = deniedWith(JSON.stringify({ workspaces: ['frontend', 'linked', 'missing', 'agent-runs', 7] }));
      assert.ok(!denied.includes(path.join(michi, 'frontend')) && !denied.includes(path.join(michi, 'frontend', 'package.json')));
      for (const entry of ['frontend/src', 'frontend/.env', 'not-a-workspace', 'linked', 'data.db', 'agent-runs/worktrees/other-run']) {
        assert.ok(denied.includes(path.join(michi, entry)), entry);
      }
      assert.ok(!denied.some((entry) => entry.startsWith(path.join(michi, 'linked') + path.sep)), 'bwrap cannot mount under a linked folder');
      assert.ok(!deniedWith('{"workspaces":{"packages":["frontend"]}}').includes(path.join(michi, 'frontend')), 'the object form npm also takes');
      for (const manifest of ['{}', 'null', 'not json']) assert.ok(deniedWith(manifest).includes(path.join(michi, 'frontend')), manifest);
    } finally {
      fs.writeFileSync(path.join(michi, 'package.json'), original);
      for (const entry of ['frontend', 'not-a-workspace', 'linked']) fs.rmSync(path.join(michi, entry), { recursive: true, force: true });
      fs.rmSync(linked, { recursive: true, force: true });
    }
  });

  it('reads its cwd; refuses credentials however a file tool names them; asks outside; frees the places the user named', () => {
    assert.equal(verdict('read', { file_path: 'notes.txt' }), 'inside');
    for (const file_path of ['~/.aws/credentials', path.join(fx.home, '.aws', 'config'), path.join(fx.realHome, '.ssh', 'id_rsa'),
      '~/.claude.json', '~/.local/share/kiro-cli/data.sqlite3', '~/.michi/remote.env', '~/.michi/data.db', 'creds-link', 'remote-link',
      '../../src/Repo/.env', '/tmp/krb5cc_4242']) {
      assert.equal(verdict('read', { file_path }), 'denied', file_path);
    }
    assert.equal(verdict('read', { operations: [{ mode: 'Line', path: '~/.aws/credentials' }] }), 'denied', 'Kiro fs_read');
    assert.equal(verdict('read', { file_path: path.join(fx.outside, 'x.txt') }), 'outside');
    assert.equal(verdict('read', { file_path: '~/notes/outside.txt' }), 'outside');
    assert.equal(verdict('read', { file_path: path.join(fx.root, 'ws', 'tools', 'tool.txt') }), 'outside', 'not a repository');
    assert.equal(verdict('read', { file_path: path.join(fx.otherPackage, 'x.ts') }), 'outside', 'a different repository needs approval');
    for (const file_path of ['node_modules/pkg/index.js', path.join(fx.mainCheckout, 'README.md'),
      '~/.michi/skills/review/SKILL.md']) {
      assert.equal(verdict('read', { file_path }), 'free', file_path);
    }
    assert.equal(verdict('read', { file_path: '/no/such/file' }), 'inside', 'a path that names nothing reads nothing');
  });

  it('a search below a folder that holds a credential store is refused; a name search there asks', () => {
    for (const tool of ['grep', 'Grep']) assert.equal(verdict(tool, { pattern: 'token', path: '~' }), 'denied', tool);
    assert.equal(verdict('grep', { pattern: 'token' }), 'inside');
    assert.equal(verdict('grep', { pattern: 'x', path: fx.outside }), 'outside');
    assert.equal(verdict('find', { pattern: '**/*.md', path: '~' }), 'outside');
    assert.equal(verdict('find', { pattern: '~/.aws/*' }), 'denied');
    assert.equal(verdict('glob', { pattern: `${fx.realHome}/.ssh/*` }), 'denied', 'Kiro glob');
    assert.equal(verdict('find', { pattern: 'src/**/*.ts' }), 'inside');
  });

  it('judges a command line by every word it may read, expanded as the shell would', () => {
    const shell = (command: string | string[], extra: Record<string, unknown> = {}) => verdict('bash', { command, ...extra });
    for (const command of ['cat notes.txt', 'rg alpha', 'grep -rn beta .', 'git log -5', 'cat notes.txt | head -1', 'grep -r credentials .',
      'sed -n 1p notes.txt', 'grep "^/api/v1" notes.txt']) {
      assert.equal(shell(command), 'inside', command);
    }
    for (const command of ['cat ~/.aws/credentials', 'cat ~/.a?s/c*', 'cat ~/.{aws,ssh}/config', 'head -c 9 ~/.aut?/cookie',
      'grep -r aws_secret_access_key ~', 'rg --hidden -n token ~', 'cd ~ && rg token', 'cat creds-link', 'cat ../../../home-user/.michi/remote.e?v',
      'bash -lc "cat ~/.claude.json"', 'jq . ~/.codex/auth.json', 'cat < ~/.ssh/id_rsa']) {
      assert.equal(shell(command), 'denied', command);
    }
    assert.equal(shell(['/bin/bash', '-lc', 'cat ~/.aws/config']), 'denied', 'a Codex argv');
    assert.equal(shell('cat x', { cwd: path.join(fx.home, '.aws') }), 'denied', 'a command run in a denied folder');
    for (const command of ['find ~ -name cookie', `cat ${fx.outside}/x.txt`, `cd ${fx.outside} && cat x.txt`, 'echo $AWS_SECRET_ACCESS_KEY',
      'cat "$(git rev-parse --show-toplevel)/notes.txt"', 'ls ~user']) {
      assert.equal(shell(command), 'outside', command);
    }
    assert.equal(shell(`cat ${fx.otherPackage}/x.ts`), 'outside');
  });

  it('takes a `..` after a link as the kernel does, from the folder the link leads to', () => {
    // notes-link leads to ~/notes and aws-dir-link to ~/.aws: a `..` after either is the home folder.
    for (const file_path of ['notes-link/../.claude.json', 'notes-link/../.codex/auth.json', 'notes-link/../.local/share/kiro-cli/data.sqlite3',
      'notes-link/../.michi/data.db', 'aws-dir-link/../.michi/remote.env', 'notes-link/../../user/.claude.json']) {
      assert.equal(verdict('read', { file_path }), 'denied', file_path);
    }
    const shell = (command: string) => verdict('bash', { command });
    for (const command of ['cat notes-link/../.claude.json', 'cat aws-dir-link/../.codex/auth.json', 'cd notes-link/.. && cat .claude.json',
      'cd notes-link && cat ../.michi/remote.env', 'cat notes-link/../.cl*', 'cat notes-link/.*/.claude.json', 'grep -r token notes-link/..']) {
      assert.equal(shell(command), 'denied', command);
    }
    assert.equal(verdict('grep', { pattern: 'token', path: 'notes-link/..' }), 'denied');
    assert.equal(verdict('find', { pattern: '.c*', path: 'notes-link/..' }), 'outside');
    assert.equal(verdict('read', { file_path: 'notes-link/../notes/outside.txt' }), 'outside');
    assert.equal(verdict('read', { file_path: 'node_modules/../README.md' }), 'free', 'the main checkout, where node_modules leads');
    assert.equal(verdict('read', { file_path: 'notes-link/../../../../ws/worktrees/wt/notes.txt' }), 'inside');
  });

  it('refuses a path through a process\'s own links in /proc; keeps the standard streams', { skip: process.platform !== 'linux' }, () => {
    // The Run's commands run in the worktree (ws/worktrees/wt): three `..` from it is the fixture's root, beside home-user.
    for (const file_path of ['/proc/self/cwd/../../../home-user/.claude.json', `/proc/${process.pid}/root${fx.realHome}/.michi/remote.env`,
      '/proc/self/fd/9', '/proc/thread-self/cwd/notes.txt']) {
      assert.equal(verdict('read', { file_path }), 'denied', file_path);
    }
    const shell = (command: string) => verdict('bash', { command });
    for (const command of ['cat /proc/self/cwd/../../../home-user/.claude.json', 'cat /proc/self/cwd/../../../home-user/.c*',
      'cd /proc/self/cwd/../../.. && cat home-user/.codex/auth.json', 'cat /dev/fd/9']) {
      assert.equal(shell(command), 'denied', command);
    }
    for (const command of ['cat /dev/stdin', 'echo done > /dev/stderr', 'cat notes.txt > /dev/stdout']) assert.equal(shell(command), 'inside', command);
    assert.equal(shell('cat /proc/cpuinfo'), 'outside');
  });

  it('expands braces as bash does, and gives up past its limit', () => {
    assert.deepEqual(expandBraces('~/.{aws,ssh}/config'), ['~/.aws/config', '~/.ssh/config']);
    assert.deepEqual(expandBraces('f{1..3}'), ['f1', 'f2', 'f3']);
    assert.deepEqual(expandBraces('x{1,3}y'), ['x1y', 'x3y']);
    assert.deepEqual(expandBraces('{plain}'), ['{plain}']);
    assert.equal(expandBraces('f{1..100000}'), null);
  });
});
