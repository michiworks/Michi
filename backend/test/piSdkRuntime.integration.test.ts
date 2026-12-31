import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import path from 'path';
import { PiRuntime } from '../src/agents/pi/PiRuntime';
import { configureRuntimeDeps, __resetRuntimeDeps } from '../src/agents/runtimeDeps';
import { clearAllSessions } from '../src/agents/sessionRegistry';
import { loadPiAi, loadPiTypebox } from '../src/agents/pi/piAi';
import { chatOwner } from './helpers/owners';

test('PiRuntime default SDK send keeps host policy, attachments, display history and native recovery', async (t) => {
  const ai: any = await loadPiAi();
  const { Type } = await loadPiTypebox();
  const piAi = require('../src/agents/pi/piAi');
  const piTools = require('../src/agents/pi/piTools');
  const mcp = require('../src/services/piMcpConfig');
  const originals = [piAi.loadPiAi, piTools.buildPiTools, mcp.readPiMcpServers];
  const cwd = process.env.MICHI_DATA_DIR!;
  fs.mkdirSync(cwd, { recursive: true });
  const image = path.join(cwd, 'synthetic.png');
  fs.writeFileSync(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9ZkAAAAASUVORK5CYII=', 'base64'));
  let rows: any[] = [];
  let requests = 0, executions = 0;
  let denied = false;
  let captured: any;
  const expectedKeys: string[] = [];
  configureRuntimeDeps({
    dataDir: cwd,
    historyStore: { getNode: () => ({ id: 'sdk-host', workspace_id: 'workspace' } as any), listMessages: () => rows,
      getWorkspace: () => null, getWorkspaceInstructions: () => 'Synthetic workspace instruction.' },
    providerKeys: { getProviderApiKey: () => 'synthetic-host-key' },
    agentConfig: { getAgentConfig: () => ({ runtime: 'pi', provider: 'openai', modelByRuntime: {}, reasoningByRuntime: {} }),
      resolveModel: () => 'gpt-4.1-mini', resolveReasoning: () => undefined },
  });
  mcp.readPiMcpServers = () => [];
  piTools.buildPiTools = () => [{ name: 'probe', label: 'Probe', description: 'Host probe', parameters: Type.Object({}),
    async execute() { executions++; return { content: [{ type: 'text', text: 'HOST-TOOL-7391' }], details: {} }; } }];
  piAi.loadPiAi = async () => ({ ...ai, streamSimple: (model: any, context: any, options: any) => {
    captured = context;
    expectedKeys.push(options.apiKey);
    const toolCall = requests++ % 2 === 0;
    const message: any = { role: 'assistant', api: model.api, provider: model.provider, model: model.id,
      content: toolCall ? [{ type: 'toolCall', id: `call-${requests}`, name: 'probe', arguments: {} }]
        : [{ type: 'text', text: '[TITLE: Synthetic title]\n\nHOST ANSWER\n\n[FOLLOW-UP 1/3: Next]' }],
      usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 20, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: toolCall ? 'toolUse' : 'stop', timestamp: Date.now() };
    const stream = ai.createAssistantMessageEventStream();
    queueMicrotask(() => {
      stream.push({ type: 'start', partial: message });
      if (!toolCall) stream.push({ type: 'text_delta', delta: message.content[0].text, contentIndex: 0, partial: message });
      stream.push({ type: 'done', reason: message.stopReason, message });
    });
    return stream;
  } });
  let extensionScopes = 0, extensionStarts = 0;
  const runtime = new PiRuntime({ spawnBranches: async () => [], saveContext: () => { throw new Error('unexpected artifact write'); }, updateContext: () => { throw new Error('unexpected artifact write'); } }, {
    extensionFactories(scope) {
      assert.equal(scope.ownerUserId, 'user');
      assert.equal(scope.workspaceId, 'workspace');
      extensionScopes++;
      return [(pi: any) => { pi.on('session_start', () => { extensionStarts++; }); }];
    },
  });
  t.after(async () => {
    await runtime.shutdown(); clearAllSessions(); __resetRuntimeDeps();
    [piAi.loadPiAi, piTools.buildPiTools, mcp.readPiMcpServers] = originals;
  });
  const opts = { sessionId: 'sdk-host', owner: chatOwner('sdk-host'), ownerUserId: 'user', workspaceId: 'workspace', cwd,
    provider: 'openai', model: 'gpt-4.1-mini', enableFollowUps: false,
    toolProfile: { allowedToolNames: ['probe'] },
    permissionBroker: { requestPermission: async () => denied ? 'deny' as const : 'allow_once' as const } };
  const fresh = await runtime.newSession(opts);
  const events: any[] = [];
  for await (const event of fresh.send('Model-only expanded input', { attachments: [{ name: 'synthetic.png', absPath: image }] })) {
    events.push(event);
    if (event.kind === 'turn_end') {
      // Match ChatHub: commit the canonical projection before closing send().
      rows = [{ role: 'user', content: 'Displayed input', created_at: 1 }, { role: 'assistant', content: 'HOST ANSWER', created_at: 2 }];
      break;
    }
  }
  assert.equal(fresh.describeNativeState?.().kind, 'pi-sdk');
  assert.equal(executions, 1);
  assert(events.some(event => event.kind === 'tool_call_update' && event.status === 'completed'));
  assert(events.some(event => event.kind === 'chunk' && event.text.includes('HOST ANSWER')), JSON.stringify(events));
  assert(captured.messages.some((message: any) => message.role === 'user' && message.content.some((block: any) => block.type === 'image')));
  assert(expectedKeys.every(key => key === 'synthetic-host-key'));
  await runtime.releaseSession(fresh.id, opts.owner);
  const loaded = await runtime.newSession({ ...opts, replayHistory: rows.map(row => ({ role: row.role, content: row.content })) });
  denied = true;
  for await (const event of loaded.send('Continue')) {
    if (event.kind === 'turn_end') break;
  }
  assert.equal(executions, 1, 'SDK continues to enforce the Michi broker');
  assert(captured.messages.some((message: any) => message.role === 'toolResult' && JSON.stringify(message).includes('HOST-TOOL-7391')),
    'native tool context survives a restart even with displayText and finalized metadata');
  assert.equal(extensionScopes, 2);
  assert.equal(extensionStarts, 2);
  assert.deepEqual(loaded.getHistory().slice(0, 2), [{ role: 'user', content: 'Displayed input' }, { role: 'assistant', content: 'HOST ANSWER' }]);
});

for (const [label, provider, modelId, visionless] of [
  ['text-only model', 'cerebras', 'gpt-oss-120b', true],
  ['vision model', 'openai', 'gpt-4.1-mini', false],
] as const) {
  test(`Pi image attachments with a ${label}: ${visionless ? 'warns, and the image block stays in the message' : 'sends the image block without a warning'}`, async (t) => {
    const ai: any = await loadPiAi();
    const piAi = require('../src/agents/pi/piAi');
    const piTools = require('../src/agents/pi/piTools');
    const mcp = require('../src/services/piMcpConfig');
    const originals = [piAi.loadPiAi, piTools.buildPiTools, mcp.readPiMcpServers];
    const cwd = path.join(process.env.MICHI_DATA_DIR!, `image-modality-${provider}`);
    fs.mkdirSync(cwd, { recursive: true });
    const image = path.join(cwd, 'synthetic.png');
    fs.writeFileSync(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9ZkAAAAASUVORK5CYII=', 'base64'));
    let captured: any;
    configureRuntimeDeps({
      dataDir: cwd,
      historyStore: { getNode: () => ({ id: 'modality', workspace_id: 'workspace' } as any), listMessages: () => [],
        getWorkspace: () => null, getWorkspaceInstructions: () => '' },
      providerKeys: { getProviderApiKey: () => 'synthetic-host-key' },
      agentConfig: { getAgentConfig: () => ({ runtime: 'pi', provider, modelByRuntime: {}, reasoningByRuntime: {} }),
        resolveModel: () => modelId, resolveReasoning: () => undefined },
    });
    mcp.readPiMcpServers = () => [];
    piTools.buildPiTools = () => [];
    piAi.loadPiAi = async () => ({ ...ai, streamSimple: (model: any, context: any) => {
      captured = context;
      const message: any = { role: 'assistant', api: model.api, provider: model.provider, model: model.id,
        content: [{ type: 'text', text: 'ok' }],
        usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: 'stop', timestamp: Date.now() };
      const stream = ai.createAssistantMessageEventStream();
      queueMicrotask(() => { stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: 'stop', message }); });
      return stream;
    } });
    const runtime = new PiRuntime({ spawnBranches: async () => [], saveContext: () => { throw new Error('unexpected artifact write'); }, updateContext: () => { throw new Error('unexpected artifact write'); } });
    t.after(async () => {
      await runtime.shutdown(); clearAllSessions(); __resetRuntimeDeps();
      [piAi.loadPiAi, piTools.buildPiTools, mcp.readPiMcpServers] = originals;
    });
    const session = await runtime.newSession({ sessionId: 'modality', owner: chatOwner('modality'), ownerUserId: 'user', workspaceId: 'workspace', cwd,
      provider, model: modelId, enableFollowUps: false, permissionBroker: { requestPermission: async () => 'allow_once' as const } });
    const events: any[] = [];
    for await (const event of session.send('Look at this', { attachments: [{ name: 'synthetic.png', absPath: image }] })) {
      events.push(event);
      if (event.kind === 'turn_end') break;
    }
    const user = captured.messages.find((message: any) => message.role === 'user');
    const blocks = Array.isArray(user.content) ? user.content : [{ type: 'text', text: user.content }];
    const warning = events.find((event) => event.kind === 'warning' && event.code === 'PI_MODEL_NO_IMAGE_INPUT');
    if (visionless) {
      assert.ok(warning, JSON.stringify(events));
      assert.ok(!warning.message.includes(image), 'no absolute path in the user-facing message');
      assert.match(warning.message, /Choose a vision model/);
      assert.ok(blocks.some((block: any) => block.type === 'image'), 'pi-ai downgrades it per request; a later vision model still sees it');
      assert.ok(blocks.map((block: any) => block.text ?? '').join('\n').includes(image), 'the model is told the attachment path');
      assert.ok(!JSON.stringify(captured.messages).includes('cannot view images'), 'no stale claim about the model');
      assert.ok(!JSON.stringify(captured.messages).includes('will not show'), 'no claim that file reads fail');
    } else {
      assert.equal(warning, undefined);
      assert.ok(blocks.some((block: any) => block.type === 'image'));
    }
  });
}

test('Pi free trial: images reach the vision-capable fallback when the text-only primary fails before output', async (t) => {
  const ai: any = await loadPiAi();
  const piAi = require('../src/agents/pi/piAi');
  const piTools = require('../src/agents/pi/piTools');
  const mcp = require('../src/services/piMcpConfig');
  const originals = [piAi.loadPiAi, piTools.buildPiTools, mcp.readPiMcpServers];
  const provider = 'openrouter-free';
  const cwd = path.join(process.env.MICHI_DATA_DIR!, 'image-modality-free-trial');
  fs.mkdirSync(cwd, { recursive: true });
  const image = path.join(cwd, 'synthetic.png');
  fs.writeFileSync(image, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j9ZkAAAAASUVORK5CYII=', 'base64'));
  const calls: Array<{ modelId: string; context: any }> = [];
  configureRuntimeDeps({
    dataDir: cwd,
    historyStore: { getNode: () => ({ id: 'free', workspace_id: 'workspace' } as any), listMessages: () => [],
      getWorkspace: () => null, getWorkspaceInstructions: () => '' },
    providerKeys: { getProviderApiKey: () => 'synthetic-host-key' },
    agentConfig: { getAgentConfig: () => ({ runtime: 'pi', provider, modelByRuntime: {}, reasoningByRuntime: {} }),
      resolveModel: () => '', resolveReasoning: () => undefined },
  });
  mcp.readPiMcpServers = () => [];
  piTools.buildPiTools = () => [];
  const usage = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  piAi.loadPiAi = async () => ({ ...ai, streamSimple: (model: any, context: any) => {
    calls.push({ modelId: model.id, context });
    const failing = calls.length === 1;
    const message: any = { role: 'assistant', api: model.api, provider: model.provider, model: model.id,
      content: failing ? [] : [{ type: 'text', text: 'ok' }], usage,
      stopReason: failing ? 'error' : 'stop', ...(failing ? { errorMessage: '429 rate limited' } : {}), timestamp: Date.now() };
    const stream = ai.createAssistantMessageEventStream();
    queueMicrotask(() => {
      if (failing) { stream.push({ type: 'error', reason: 'error', error: message }); return; }
      stream.push({ type: 'start', partial: message }); stream.push({ type: 'done', reason: 'stop', message });
    });
    return stream;
  } });
  const runtime = new PiRuntime({ spawnBranches: async () => [], saveContext: () => { throw new Error('unexpected artifact write'); }, updateContext: () => { throw new Error('unexpected artifact write'); } });
  t.after(async () => {
    await runtime.shutdown(); clearAllSessions(); __resetRuntimeDeps();
    [piAi.loadPiAi, piTools.buildPiTools, mcp.readPiMcpServers] = originals;
  });
  const session = await runtime.newSession({ sessionId: 'free', owner: chatOwner('free'), ownerUserId: 'user', workspaceId: 'workspace', cwd,
    provider, enableFollowUps: false, permissionBroker: { requestPermission: async () => 'allow_once' as const } });
  const events: any[] = [];
  for await (const event of session.send('Look at this', { attachments: [{ name: 'synthetic.png', absPath: image }] })) {
    events.push(event);
    if (event.kind === 'turn_end') break;
  }
  assert.equal(calls.length, 2, JSON.stringify(events));
  const hasImage = (call: { context: any }) => call.context.messages.some((message: any) =>
    message.role === 'user' && Array.isArray(message.content) && message.content.some((block: any) => block.type === 'image'));
  assert.ok(hasImage(calls[1]), 'the vision-capable fallback receives the image block');
  assert.ok(!JSON.stringify(calls[1].context.messages).includes('cannot view images'));
  const warning = events.find((event) => event.kind === 'warning' && event.code === 'PI_MODEL_NO_IMAGE_INPUT');
  assert.ok(warning && !/Choose a vision model/.test(warning.message), 'a model-locked provider is not told to choose a model');
});
