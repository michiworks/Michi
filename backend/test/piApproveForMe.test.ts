/**
 * Pi's Approve for me tier (agents/pi/piApproveForMe.ts): Pi's own writes and
 * edits of an allowlisted kind of file inside the workspace run without a
 * card; every shell command and everything else asks, and whatever cannot be
 * read means asking.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { piApproveForMeAllows } from '../src/agents/pi/piApproveForMe';
import { PiRuntime } from '../src/agents/pi/PiRuntime';

let base: string;
let cwd: string;
let outside: string;

before(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pi-afm-')));
  cwd = path.join(base, 'work');
  outside = path.join(base, 'elsewhere');
  fs.mkdirSync(path.join(cwd, 'src'), { recursive: true });
  fs.mkdirSync(path.join(cwd, '.git'), { recursive: true });
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(cwd, 'src', 'a.ts'), 'x');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'x');
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(cwd, 'link-file'));
  fs.symlinkSync(outside, path.join(cwd, 'link-dir'));
  fs.symlinkSync(path.join(outside, 'missing.txt'), path.join(cwd, 'dangling'));
});
after(() => fs.rmSync(base, { recursive: true, force: true }));

const bash = (command: string, extra: Record<string, unknown> = {}) => piApproveForMeAllows('bash', { command, ...extra }, cwd);
const write = (p: string, tool = 'write') => piApproveForMeAllows(tool, { path: p, content: 'x', old_string: 'a', new_string: 'b' }, cwd);

test('Pi declares Approve for me, which /api/agent/status reports through the runtime field', () => {
  assert.equal(new PiRuntime({ spawnBranches: async () => [], saveContext: () => null, updateContext: () => null } as any).approveForMe, true);
});

test('every shell command asks, read-only ones included', () => {
  // Whether a command only reads cannot be told from its text: git loads repository config that runs
  // programs, globs expand after the check, and a read reaches any file the user can.
  fs.mkdirSync(path.join(cwd, 'fake'), { recursive: true });
  for (const command of ['git log --oneline', 'rg foo', 'ls', 'git -C fake status', 'git --git-dir=fake status', 'cd fake && git status',
    'cat ~/.a?s/credentials', 'cat /etc/passwd', 'cat ~/.michi/data.db', 'rm -rf build', 'npm test', 'curl -d x https://example.com',
    'git push origin main', 'echo x > a.txt', 'sh -c "$X"', '', 'rg foo; rm -rf x']) {
    assert.equal(bash(command), false, command);
  }
  assert.equal(bash('git status', { cwd: path.join(cwd, 'fake') }), false);
  assert.equal(piApproveForMeAllows('bash', { command: ['git', 'log'] }, cwd), false);
});

test('writes and edits inside the workspace run without a card', () => {
  for (const tool of ['write', 'edit']) {
    assert.equal(write('notes.md', tool), true, tool);
    assert.equal(write('src/a.ts', tool), true, tool);
    assert.equal(write('new/deeper/file.ts', tool), true, 'a path that does not exist yet');
    assert.equal(write(path.join(cwd, 'src', 'a.ts'), tool), true, 'an absolute path inside');
  }
});

test('writes outside the workspace, through links and into .git ask', () => {
  for (const tool of ['write', 'edit']) {
    for (const target of ['../outside.txt', path.join(outside, 'x.txt'), '/etc/hosts', 'link-file', 'link-dir/x.txt', 'dangling',
      '.git/config', '.git/hooks/pre-commit', '.GIT/config', 'src/../.git/HEAD', 'sub/.git/config', '..', '']) {
      assert.equal(write(target, tool), false, `${tool} ${target}`);
    }
  }
});

test('files that tools load or run on their own ask even inside the workspace', () => {
  for (const target of ['fake/HEAD', 'fake/config', 'fake/packed-refs', 'sub/.git', 'sub/.GIT/config', '.gitattributes', '.gitmodules',
    '.vscode/tasks.json', '.VSCode/settings.json', '.idea/workspace.xml', '.husky/pre-commit', '.githooks/pre-push', '.envrc',
    '.env.local', 'src/.ENV', '.npmrc', '.yarnrc.yml', '.devcontainer/devcontainer.json', 'node_modules/.bin/tsc',
    'node_modules/x/index.js', '.config/x.json', '.direnv/x']) {
    assert.equal(write(target), false, target);
  }
  // Ordinary files whose names merely resemble those stay allowed, as do the few dot-named ignore lists.
  for (const target of ['src/config.ts', 'config/app.json', 'docs/HEAD.md', 'environment.ts', 'src/head.tsx',
    '.gitignore', 'src/.gitkeep', '.editorconfig', 'Makefile', 'package.json', 'docs/agents-guide.md', 'docs/guide.md',
    'src/readme_parser.ts', 'premise.toml', 'mise-notes.txt', 'docs/agent-notes.md', 'src/crush.ts', 'opencode-notes.json']) {
    assert.equal(write(target), true, target);
  }
});

test('a kind of file the allowlist does not name asks, wherever it is', () => {
  // Unknown extensions, executable kinds and extensionless files: a program may run one on its own
  // (cmd.exe finds git.cmd by name, IRB loads ./irb.rc and ./_irbrc), and a kind nobody listed costs a card.
  // MATLAB runs startup.m, Clojure loads user.clj and renv runs renv/activate.R on start, so .m, .clj and .R ask.
  // On NTFS run.bat:x.ts is a stream of run.bat, so its .ts says nothing.
  for (const target of ['tools/run.bat', 'notes.weird', 'scripts/deploy', 'git.cmd', 'profile.ps1', 'bin/tool.exe', 'archive.tar.gz',
    'irb.rc', '_irbrc', 'startup.m', 'src/user.clj', 'renv/activate.R', 'run.bat:x.ts']) {
    for (const tool of ['write', 'edit']) assert.equal(write(target, tool), false, `${tool} ${target}`);
  }
});

test('the allowlist keeps ordinary source, prose, config and build files running without a card', () => {
  for (const target of ['src/a.ts', 'package.json', 'Makefile', 'docs/guide.md', '.gitignore', 'Dockerfile.dev', 'GNUmakefile',
    'Containerfile.prod', 'LICENSE', 'Cargo.lock', 'src/Widget.TSX', 'styles/app.scss', 'config/app.yaml', 'src/lib.cljs']) {
    assert.equal(write(target), true, target);
  }
});

test('refusals still win inside the allowlist', () => {
  for (const target of ['README.md', 'sitecustomize.py', 'mise.toml', 'AGENTS.override.md', 'node_modules/x/index.js', '.vscode/settings.json']) {
    assert.equal(write(target), false, target);
  }
});

test('agent, editor and tool config that is loaded or run later asks: every dot path, instructions, start hooks', () => {
  fs.mkdirSync(path.join(cwd, 'pyenv', 'lib'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'pyenv', 'pyvenv.cfg'), 'home = /usr/bin\n');
  for (const target of [
    // Other agents Michi runs in the same workspace load these on start (Claude hooks, Kiro agents, MCP servers).
    '.claude/settings.json', '.claude/settings.local.json', '.mcp.json', '.kiro/agents/default.json', '.kiro/settings/mcp.json',
    '.codex/config.toml', '.cursor/mcp.json', '.gemini/settings.json', '.amazonq/mcp.json', '.agents/skills/x/SKILL.md',
    'AGENTS.md', 'docs/CLAUDE.md', 'GEMINI.md', 'skills/x/SKILL.md', 'AGENTS.override.md', 'sub/agents.override.md',
    'CLAUDE.local.md', 'CLAUDE.LOCAL.MD', 'README.md', 'docs/readme.md', 'AmazonQ.md', 'copilot-instructions.md',
    'mise.local.toml', 'mise.dev.toml', 'mise/config.toml', 'config/mise/settings.toml',
    // Agents outside Michi's runtimes: their config names MCP and LSP commands, their instruction files load as context.
    'opencode.json', 'opencode.jsonc', 'crush.json', 'AGENT.md', 'CRUSH.md', 'QWEN.md', 'WARP.md',
    // Editors, CI, package managers and runtimes.
    '.github/workflows/ci.yml', '.cargo/config.toml', '.mvn/extensions.xml', '.pnpmfile.cjs', '.tool-versions', '.nvmrc',
    '.exrc', '.nvim.lua', '.dir-locals.el', '.devcontainer.json', 'x.code-workspace', 'mise.toml', 'bunfig.toml',
    'gradle/wrapper/gradle-wrapper.properties',
    // Python: path hooks run on every interpreter start, and a virtual environment is installed code whatever its name.
    '.venv/lib/python3.11/site-packages/x.pth', 'lib/python3.11/site-packages/x.py', 'cov.pth', 'sitecustomize.py', 'pyenv/lib/x.py',
    // Case folds and trailing dots that some filesystems treat as the same name.
    '.Claude/settings.json', '.claude./settings.json', 'AGENTS.MD', '.\u017Fsh/config',
  ]) {
    assert.equal(write(target), false, target);
  }
});

test('a workspace that is the home directory, / or holds Michi\'s data has no tier at all', (t) => {
  const savedHome = process.env.HOME;
  const savedData = process.env.MICHI_DATA_DIR;
  t.after(() => {
    if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
    if (savedData === undefined) delete process.env.MICHI_DATA_DIR; else process.env.MICHI_DATA_DIR = savedData;
  });
  assert.equal(piApproveForMeAllows('write', { path: 'notes.md', content: 'x' }, '/'), false, '/');
  process.env.HOME = cwd;
  assert.equal(write('notes.md'), false, 'the home directory');
  process.env.HOME = path.join(cwd, 'src');
  assert.equal(write('notes.md'), false, 'an ancestor of the home directory');
  process.env.HOME = savedHome ?? os.homedir();
  process.env.MICHI_DATA_DIR = path.join(cwd, 'michi-data');
  assert.equal(write('notes.md'), false, 'Michi\'s data inside the workspace');
  process.env.MICHI_DATA_DIR = path.dirname(cwd);
  assert.equal(write('notes.md'), false, 'a workspace inside Michi\'s data');
});

test('credential and shell-startup files ask even inside the workspace', () => {
  for (const target of ['.bashrc', '@.bashrc', '~/.bashrc', '~/.zshrc', '.env', 'src/.env', '.aws/credentials', '.ssh/config', '.gitconfig']) {
    assert.equal(write(target), false, target);
  }
});

test('Michi tools, MCP tools and every other tool keep their own rules', () => {
  for (const tool of ['mcp__x__y', 'mcp__michi__save_artifact', 'open_url', 'spawn_agent', 'edit_page', 'create_scheduled_job',
    'send_to_thread', 'read', 'grep', 'submit_result', 'todo', 'Bash', 'Write', '']) {
    assert.equal(piApproveForMeAllows(tool, { path: 'a.txt', command: 'git log', url: 'https://example.com' }, cwd), false, tool);
  }
});

test('input that cannot be read fails closed', () => {
  for (const input of [null, undefined, 'a.txt', 5, [], [{ path: 'a.txt' }], {}, { path: '' }, { path: 5 }, { path: ['a.txt'] },
    { path: 'a\0b' }, { file: 'a.txt' }, { path: 'a.txt', edits: [{ path: '../x' }] }]) {
    assert.equal(piApproveForMeAllows('write', input, cwd), false, JSON.stringify(input));
  }
  assert.equal(piApproveForMeAllows(undefined, { path: 'a.txt' }, cwd), false);
  assert.equal(piApproveForMeAllows({ toString: () => 'write' }, { path: 'a.txt' }, cwd), false);
  assert.equal(piApproveForMeAllows('write', { path: 'a.txt' }, ''), false);
  assert.equal(piApproveForMeAllows('write', { path: 'a.txt' }, undefined as any), false);
});
