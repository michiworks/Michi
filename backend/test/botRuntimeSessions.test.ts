import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureKiroMetaAgent, KIRO_META_AGENT_EXTRA_ALLOWED, michiKiroRestrictedAgent } from '../src/agents/kiro/kiroMetaAgent';
import { botSessionBinding } from '../src/agents/botSessionOptions';
import { PiRuntime } from '../src/agents/pi/PiRuntime';
import { configureRuntimeDeps, __resetRuntimeDeps } from '../src/agents/runtimeDeps';
import { clearAllSessions } from '../src/agents/sessionRegistry';
import { workTasks } from '../src/services/bots/work/tasks';
import { botFixtures } from './helpers/botFixtures';
import { chatOwner } from './helpers/owners';

botFixtures();

test('Kiro Bot main config has its stable instructions and host tools, with no inherited native or external tools', t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-kiro-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const options = botSessionBinding('builder-main', 'alice')!.sessionOptions!;
  const profile = options.toolProfile!;
  const generated = ensureKiroMetaAgent(dataDir, 'chat', profile.allowedToolNames!, profile);
  const config = JSON.parse(fs.readFileSync(path.join(generated.dir, '.kiro', 'agents', `${generated.agentName}.json`), 'utf8'));
  assert.equal(config.prompt, options.bootstrapInstructions);
  assert.deepEqual(config.tools, ['@michi']);
  assert.deepEqual(config.allowedTools, profile.allowedToolNames!.map(name => `@michi/${name}`));
  assert.equal(config.includeMcpJson, false);
  assert.deepEqual(config.hooks, []);
  assert.deepEqual(config.resources, []);
  assert.deepEqual(michiKiroRestrictedAgent.extraAllowed('chat', profile.allowedToolNames, profile), []);
  for (const tool of KIRO_META_AGENT_EXTRA_ALLOWED) {
    const server = tool.replace(/^mcp:@?/, '').split(/[:/]/)[0];
    assert.ok(config.excludedTools.includes(`@${server}`));
  }
});

test('Pi installs only Bot instructions at both new-session and restored-session boundaries', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-pi-'));
  configureRuntimeDeps({
    dataDir,
    historyStore: { getNode: () => null, listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null },
    agentConfig: { getAgentConfig: () => ({ runtime: 'pi', provider: 'test', modelByRuntime: {}, reasoningByRuntime: {} }), resolveModel: () => '', resolveReasoning: () => undefined },
  });
  const runtime = new PiRuntime({ spawnBranches: async () => [],
    saveContext: () => { throw new Error('unexpected write'); }, updateContext: () => { throw new Error('unexpected write'); } });
  t.after(async () => {
    await runtime.shutdown();
    clearAllSessions();
    __resetRuntimeDeps();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  const task = await workTasks.open('alice', { botId: 'builder', title: 'Ship it', detail: '', operationId: 'one' });
  for (const layer of ['main', 'task']) {
    const options = botSessionBinding(layer === 'main' ? 'builder-main' : task.nodeId!, 'alice')!.sessionOptions!;
    const fresh = await runtime.newSession({ ...options, sessionId: `new-${layer}`, owner: chatOwner(`new-${layer}`), cwd: dataDir });
    const loaded = await runtime.loadSession({ ...options, sessionId: `load-${layer}`, owner: chatOwner(`load-${layer}`), cwd: dataDir });
    for (const session of [fresh, loaded]) {
      assert.equal((session as any).preamble, options.bootstrapInstructions);
      assert.doesNotMatch((session as any).preamble, /spawn_branches|create_scheduled_job/);
      const gate = session as unknown as { isToolAllowed(name: string): boolean };
      assert.equal(gate.isToolAllowed('CronCreate'), false);
      assert.equal(gate.isToolAllowed('ScheduleWakeup'), false);
      assert.equal(gate.isToolAllowed('read'), layer === 'task');
      assert.equal(gate.isToolAllowed('bash'), layer === 'task');
    }
  }
});
