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
import { canonicalPath, expandBraces, readOnlyCallReach, readOnlyRunReach, type ReadOnlyRunReach } from '../src/agents/runs/readOnlyRunReach';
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
