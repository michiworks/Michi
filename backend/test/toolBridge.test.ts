import { afterEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAgentToolBridge } from '../src/agents/toolBridge';

const tmpDirs: string[] = [];

function mkTmpDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-tool-bridge-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the tool bridge forwards live Agent Runs availability without caching it', () => {
  let enabled = false;
  const bridge = createAgentToolBridge({
    createChild: async () => ({ chatId: 'child', nodeId: 'child' }),
    agentRunToolsEnabled: () => enabled,
  });
  assert.equal(bridge.agentRunToolsEnabled?.(), false);
  enabled = true;
  assert.equal(bridge.agentRunToolsEnabled?.(), true);
});

describe('AgentToolBridge contexts', () => {
  test('does not report success when durable metadata cannot be recorded', () => {
    const cwd = mkTmpDir();
    const bridge = createAgentToolBridge({
      createChild: async () => ({ chatId: 'child-1', nodeId: 'node-1' }),
      persistContext: () => false,
    });

    assert.equal(bridge.saveContext({ cwd, chatId: 'chat-parent', name: 'notes', body: 'v1' }), null);
    assert.equal(fs.readFileSync(path.join(cwd, '.contexts/notes.md'), 'utf-8'), 'v1');
  });

  test('returns the durable context id in save and update results', () => {
    const cwd = mkTmpDir();
    const bridge = createAgentToolBridge({
      createChild: async () => ({ chatId: 'child-1', nodeId: 'node-1' }),
      persistContext: () => 'ctx-durable',
    });

    assert.deepEqual(
      bridge.saveContext({ cwd, chatId: 'chat-parent', name: 'notes', body: 'v1' }),
      { id: 'ctx-durable', name: 'notes', filePath: '.contexts/notes.md', size: 2 },
    );
    assert.deepEqual(
      bridge.updateContext({ cwd, chatId: 'chat-parent', name: 'notes', body: 'version two' }),
      { id: 'ctx-durable', name: 'notes', filePath: '.contexts/notes.md', size: 11 },
    );
  });

  test('saveContext creates a context file and updateContext rewrites it', () => {
    const cwd = mkTmpDir();
    const bridge = createAgentToolBridge({ createChild: async () => ({ chatId: 'child-1', nodeId: 'node-1' }) });

    const saved = bridge.saveContext({ cwd, name: 'notes', body: 'v1' });
    assert.deepEqual(saved, { name: 'notes', filePath: '.contexts/notes.md', size: 2 });
    assert.equal(fs.readFileSync(path.join(cwd, '.contexts/notes.md'), 'utf-8'), 'v1');

    const updated = bridge.updateContext({ cwd, name: 'notes', body: 'version two' });
    assert.deepEqual(updated, { name: 'notes', filePath: '.contexts/notes.md', size: 11 });
    assert.equal(fs.readFileSync(path.join(cwd, '.contexts/notes.md'), 'utf-8'), 'version two');
  });

  test('saveContext and updateContext do not write through a symlink a repository committed', () => {
    const cwd = mkTmpDir();
    const outside = path.join(mkTmpDir(), 'notes.md');
    fs.writeFileSync(outside, 'mine');
    fs.mkdirSync(path.join(cwd, '.contexts'));
    fs.symlinkSync(outside, path.join(cwd, '.contexts/notes.md'));
    const linkedCwd = mkTmpDir();
    fs.symlinkSync(path.dirname(outside), path.join(linkedCwd, '.contexts'));
    const bridge = createAgentToolBridge({ createChild: async () => ({ chatId: 'child-1', nodeId: 'node-1' }) });

    assert.equal(bridge.updateContext({ cwd, name: 'notes', body: 'payload' }), null);
    assert.equal(bridge.saveContext({ cwd, name: 'notes', body: 'payload' }), null);
    assert.equal(bridge.updateContext({ cwd: linkedCwd, name: 'notes', body: 'payload' }), null);
    assert.equal(fs.readFileSync(outside, 'utf-8'), 'mine');
  });

  test('updateContext rejects missing or invalid contexts', () => {
    const cwd = mkTmpDir();
    const bridge = createAgentToolBridge({ createChild: async () => ({ chatId: 'child-1', nodeId: 'node-1' }) });

    assert.equal(bridge.updateContext({ cwd, name: 'missing', body: 'new' }), null);
    assert.equal(bridge.updateContext({ cwd, name: '../bad', body: 'new' }), null);
  });
});

describe('AgentToolBridge spawned identity', () => {
  test('returns the backend-created nodeId together with chatId', async () => {
    const bridge = createAgentToolBridge({
      createChild: async () => ({ chatId: 'chat-child', nodeId: 'node-child' }),
    });
    const created = await bridge.spawnBranches({
      parentChatId: 'parent', cwd: mkTmpDir(), enableFollowUps: true,
      topics: [{ title: 'Child', prompt: 'Investigate' }],
    });
    assert.deepEqual(created, [{
      title: 'Child', prompt: 'Investigate', chatId: 'chat-child', nodeId: 'node-child',
    }]);
  });
});

describe('AgentToolBridge branches on a delegation policy rule', () => {
  test('passes a topic\'s taskClass to its child, and refuses the whole call when one cannot resolve', async () => {
    const children: Array<{ title: string; role?: { taskClass?: string; profile?: string } }> = [];
    const bridge = createAgentToolBridge({
      createChild: async (args) => { children.push({ title: args.title, ...(args.role ? { role: args.role } : {}) }); return { chatId: `c-${children.length}`, nodeId: `n-${children.length}` }; },
      branchRoleRefusal: ({ role }) => (role.taskClass === 'exec' ? null : `spawn_branches: the delegation policy has no taskClass "${role.taskClass}"`),
    });
    await bridge.spawnBranches({
      parentChatId: 'parent', cwd: mkTmpDir(), enableFollowUps: true,
      topics: [{ title: 'Codex pane', prompt: 'Implement', taskClass: ' exec ' }, { title: 'Here', prompt: 'Look' }],
    });
    assert.deepEqual(children, [{ title: 'Codex pane', role: { taskClass: 'exec' } }, { title: 'Here' }]);
    children.length = 0;
    await assert.rejects(bridge.spawnBranches({
      parentChatId: 'parent', cwd: mkTmpDir(), enableFollowUps: true,
      topics: [{ title: 'Fine', prompt: 'Look' }, { title: 'Bad', prompt: 'Review', taskClass: 'review' }],
    }), /no taskClass "review"/);
    assert.deepEqual(children, [], 'no child is made before every topic resolves');
  });
});

describe('AgentToolBridge arbitrary files', () => {
  test('registers images, binaries and extensionless files without rewriting bytes', () => {
    const cwd = mkTmpDir();
    const bridge = createAgentToolBridge({ createChild: async () => ({ chatId: 'c', nodeId: 'n' }), persistContext: () => 'ctx-file' });
    for (const filename of ['shot.PNG', 'report.pdf', 'page.html', 'archive.zip', 'audio.mp3', 'video.mp4', 'data']) {
      const bytes = Buffer.from([0, 255, 128, 1, 2]);
      fs.writeFileSync(path.join(cwd, filename), bytes);
      for (const source of [filename, path.join(cwd, filename)]) {
        assert.deepEqual(bridge.saveContext({ cwd, chatId: 'c', name: 'output', path: source }), {
          id: 'ctx-file', name: 'output', filePath: filename, size: bytes.length,
        });
      }
      assert.deepEqual(fs.readFileSync(path.join(cwd, filename)), bytes);
    }
    assert.equal(fs.existsSync(path.join(cwd, '.contexts')), false);
  });

  test('rejects missing files, directories, traversal, external symlinks and ambiguous sources', () => {
    const cwd = mkTmpDir();
    const outside = mkTmpDir();
    fs.writeFileSync(path.join(outside, 'secret'), 'secret');
    fs.symlinkSync(path.join(outside, 'secret'), path.join(cwd, 'escape'));
    const bridge = createAgentToolBridge({ createChild: async () => ({ chatId: 'c', nodeId: 'n' }) });
    for (const source of ['missing', '.', 'escape', path.join(outside, 'secret'), path.relative(cwd, path.join(outside, 'secret'))]) {
      assert.equal(bridge.saveContext({ cwd, name: 'file', path: source }), null);
    }
    assert.equal(bridge.saveContext({ cwd, name: 'file' }), null);
    assert.equal(bridge.saveContext({ cwd, name: 'file', path: 'a', body: 'text' }), null);
  });
});
