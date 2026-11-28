// PiRuntime.generateTitle (agents/pi/piStructured.ts generatePiTitle): a sidebar
// title from one tool-less request on the chat's own provider. Fake stream.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { configureRuntimeDeps, __resetRuntimeDeps } from '../src/agents/runtimeDeps';
import { PiRuntime } from '../src/agents/pi/PiRuntime';
import { generatePiTitle } from '../src/agents/pi/piStructured';

interface Setup { calls: Array<{ model: any; context: any; options: any }>; keyLookups: Array<[string, string | undefined]>; configLookups: Array<string | undefined>; runtime: PiRuntime }

const done = (text: string) => ({ type: 'done', reason: 'stop', message: { role: 'assistant', content: [{ type: 'text', text }] } });

function setup(t: TestContext, reply: unknown | ((signal: AbortSignal) => AsyncGenerator<unknown>), env: Record<string, string | undefined> = {}): Setup {
  const saved: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries({ MICHI_CLOUD: undefined, MICHI_TITLE_MODEL_PI: undefined, ...env })) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  t.after(() => { for (const [key, value] of Object.entries(saved)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; } });
  const state = { calls: [], keyLookups: [], configLookups: [] } as unknown as Setup;
  configureRuntimeDeps({
    dataDir: process.env.HOME,
    historyStore: { getNode: () => null, listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null, hasGrant: () => false, grantPermission() {} },
    providerKeys: { getProviderApiKey: (provider: string, owner?: string) => { state.keyLookups.push([provider, owner]); return provider === 'nokey' ? null : `sk-${provider}`; } },
    agentConfig: {
      getAgentConfig: (owner?: string) => { state.configLookups.push(owner); return { provider: 'openai' } as any; },
      resolveModel: () => 'configured-model', resolveReasoning: () => undefined,
    },
  } as any);
  t.after(__resetRuntimeDeps);
  t.mock.method(require('../src/agents/pi/piProviders'), 'resolvePiModel', async (_provider: string, id: string) => ({ id, provider: _provider }));
  t.mock.method(require('../src/agents/pi/piAi'), 'loadPiAi', async () => ({
    clampThinkingLevel: (_model: unknown, level: string) => level,
    async *streamSimple(model: unknown, context: unknown, options: any) {
      state.calls.push({ model, context, options });
      if (typeof reply === 'function') yield* (reply as (signal: AbortSignal) => AsyncGenerator<unknown>)(options.signal);
      else yield reply;
    },
  }));
  state.runtime = new PiRuntime({} as any);
  return state;
}

test('a plain-text reply is the title, cleaned; the request is tool-less and cheap', async (t) => {
  const s = setup(t, done('"Fixing flaky tests."\n'));
  assert.equal(await s.runtime.generateTitle({ userText: 'How do I fix flaky tests?' }), 'Fixing flaky tests');
  const { context, options, model } = s.calls[0]!;
  assert.deepEqual(context.tools, []);
  assert.match(context.systemPrompt, /Output ONLY the title/);
  assert.match(context.messages[0].content[0].text, /USER MESSAGE:\nHow do I fix flaky tests\?/);
  assert.equal(options.reasoning, 'off');
  assert.equal(options.maxTokens, 256);
  assert.equal(options.maxRetries, 1);
  assert.equal(model.id, 'configured-model');
});

test('null on an error event, a missing key, an abort, a hung provider and MICHI_TITLE_MODEL_PI=off', async (t) => {
  const failing = setup(t, { type: 'error', reason: 'error', error: { errorMessage: 'rate limited' } });
  assert.equal(await failing.runtime.generateTitle({ userText: 'x' }), null);
  assert.equal(await generatePiTitle({ userText: 'x', timeoutMs: 1_000 }), null, 'generatePiTitle never throws');

  const noKey = setup(t, done('T'));
  assert.equal(await generatePiTitle({ userText: 'x', provider: 'nokey', timeoutMs: 1_000 }), null);
  assert.equal(noKey.calls.length, 0);

  const aborted = setup(t, done('T'));
  const controller = new AbortController();
  controller.abort();
  assert.equal(await aborted.runtime.generateTitle({ userText: 'x', signal: controller.signal }), null);
  assert.equal(aborted.calls.length, 0);

  const hung = setup(t, async function* (signal: AbortSignal) {
    // The request's own timer is unref'd; a live socket would keep the loop up.
    const keepAlive = setTimeout(() => {}, 5_000);
    await new Promise((resolve) => signal.addEventListener('abort', resolve));
    clearTimeout(keepAlive);
    yield { type: 'error', reason: 'aborted' };
  });
  assert.equal(await generatePiTitle({ userText: 'x', timeoutMs: 20 }), null);
  assert.equal(hung.calls.length, 1);

  const off = setup(t, done('T'), { MICHI_TITLE_MODEL_PI: 'off' });
  assert.equal(await off.runtime.generateTitle({ userText: 'x' }), null);
  assert.equal(off.calls.length, 0);
});

test('MICHI_TITLE_MODEL_PI names the title model', async (t) => {
  const s = setup(t, done('T'), { MICHI_TITLE_MODEL_PI: 'cheap-title-model' });
  assert.equal(await s.runtime.generateTitle({ userText: 'x' }), 'T');
  assert.equal(s.calls[0]!.model.id, 'cheap-title-model');
});

test('a provider that locks its model keeps it for titles, whatever the override', async (t) => {
  const { OPENROUTER_FREE_PROVIDER_ID, getProviderInfo } = require('../src/agents/pi/piProviders');
  const s = setup(t, done('T'), { MICHI_TITLE_MODEL_PI: 'cheap-title-model' });
  (s.runtime as any).sessions.set('trial', { provider: OPENROUTER_FREE_PROVIDER_ID, currentModelId: 'other-model' });
  assert.equal(await s.runtime.generateTitle({ userText: 'x', sessionId: 'trial' }), 'T');
  assert.equal(s.calls[0]!.model.id, getProviderInfo(OPENROUTER_FREE_PROVIDER_ID).defaultModel);
});

test('a live session lends its provider and model', async (t) => {
  const s = setup(t, done('T'));
  (s.runtime as any).sessions.set('chat-session', { provider: 'anthropic', currentModelId: 'session-model' });
  assert.equal(await s.runtime.generateTitle({ userText: 'x', sessionId: 'chat-session' }), 'T');
  assert.equal(s.calls[0]!.model.id, 'session-model');
  assert.equal(s.calls[0]!.model.provider, 'anthropic');
  assert.equal(s.calls[0]!.options.apiKey, 'sk-anthropic');
  assert.deepEqual(s.keyLookups, [['anthropic', undefined]]);

  await s.runtime.generateTitle({ userText: 'x', sessionId: 'unknown-session' });
  assert.equal(s.calls[1]!.model.provider, 'openai', 'no such session: the configured provider');
});

test('MICHI_CLOUD=1 resolves the owner\'s key and config; a local backend ignores the owner', async (t) => {
  const cloud = setup(t, done('T'), { MICHI_CLOUD: '1' });
  await cloud.runtime.generateTitle({ userText: 'x', ownerUserId: 'user-1' });
  assert.deepEqual(cloud.keyLookups, [['openai', 'user-1']]);
  assert.ok(cloud.configLookups.every((owner) => owner === 'user-1'));

  const local = setup(t, done('T'));
  await local.runtime.generateTitle({ userText: 'x', ownerUserId: 'user-1' });
  assert.deepEqual(local.keyLookups, [['openai', undefined]]);
  assert.ok(local.configLookups.every((owner) => owner === undefined));
});
