// The desktop credential store is shared across profiles under HOME/.michi.
import './isolatedIntegrationEnvironment';
import assert from 'node:assert/strict';
import { afterEach, test, type TestContext } from 'node:test';
import type { Models } from '@earendil-works/pi-ai';
import { PiRuntime } from '../src/agents/pi/PiRuntime';
import { getModelAttemptIds, getProviderEnvBindings, listPiModels, resolvePiModel, verifyPiProviderKey } from '../src/agents/pi/piProviders';
import { configureRuntimeDeps, __resetRuntimeDeps } from '../src/agents/runtimeDeps';
import { registerRuntime } from '../src/agents/registry';
import { getAgentConfig, recordLastUsedProviderModel, resolveModel, resolveProvider, resolveReasoning, updateAgentConfig } from '../src/services/agentConfig';
import { applyAgentOptions } from '../src/services/agentOptions';
import { evaluateProviderReadiness } from '../src/services/providerReadiness';
import { resolveDefaultPiProvider } from '../src/services/resolveProvider';
import { closeDb, initDb } from '../src/services/db';
import { getProviderApiKey, setProviderEnvBindings, storeProviderApiKey } from '../src/services/secrets';

const runtime = new PiRuntime({} as ConstructorParameters<typeof PiRuntime>[0]);
const originalEnv = { ...process.env };
const importSdk = new Function('return import("@earendil-works/pi-ai/providers/all")') as () => Promise<{ builtinModels(): Models }>;

afterEach(() => {
  process.env = { ...originalEnv };
  setProviderEnvBindings([]);
  __resetRuntimeDeps();
  closeDb();
});

test('Settings includes every SDK provider, including those with no chat models', async () => {
  const sdk = (await importSdk()).builtinModels();
  const providers = await runtime.listProviders();
  const ids = providers.map(p => p.id);
  assert.deepEqual(new Set(ids), new Set([...sdk.getProviders().map(p => p.id), 'openrouter-free', 'openai-compatible']));
  assert.equal(new Set(ids).size, ids.length);
  for (const p of sdk.getProviders()) {
    const entry = providers.find(row => row.id === p.id)!;
    // Providers after the existing trial use their SDK metadata without a Michi preset.
    if (ids.indexOf(p.id) < ids.indexOf('openrouter-free')) continue;
    const models = p.getModels();
    assert.equal('hasChatModels' in entry ? entry.hasChatModels : undefined, models.length ? undefined : false);
    assert.equal(entry.label, p.name);
    assert.equal(entry.defaultModel, models[0]?.id ?? '');
    assert.equal(entry.supportsReasoning, models.some(m => m.reasoning));
    assert.deepEqual((await listPiModels(p.id)).map(m => m.model_id), models.map(m => m.id));
    if (models[0]) assert.deepEqual(await resolvePiModel(p.id, models[0].id), models[0]);
  }
});

test('a classifier-only provider has no chat attempts and cannot become a ready or saved default', async () => {
  const id = 'typesafe';
  const entry = (await runtime.listProviders()).find(p => p.id === id);
  assert.ok(entry);
  assert.equal(entry.defaultModel, '');
  assert.deepEqual(await listPiModels(id), []);
  assert.deepEqual(getModelAttemptIds(id, 'classifier'), []);
  const result = await verifyPiProviderKey({ provider: id, key: 'example-key' });
  assert.equal(result.ok, false);
  assert.match(result.error!, /no chat models/i);
  process.env.MICHI_CLOUD = '1';
  process.env.MICHI_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString('base64');
  storeProviderApiKey(id, 'classifier-test-key', 'classifier-user');
  assert.equal(resolveDefaultPiProvider({ pi: id }, id, 'classifier-user'), 'openrouter-free');
  assert.equal(evaluateProviderReadiness([entry], {
    keyPresence: { [id]: true }, resolveOperatorKey: () => null, hasAwsCredentials: false,
  }).hasRequiredKey, false);
  registerRuntime(runtime);
  updateAgentConfig({ runtime: 'pi' }, 'classifier-user');
  assert.equal((await applyAgentOptions({ provider: id, model: 'classifier' }, 'classifier-user')).status, 400);
});

function bindRuntime() {
  setProviderEnvBindings(getProviderEnvBindings());
  configureRuntimeDeps({
    dataDir: process.env.MICHI_DATA_DIR,
    historyStore: { getNode: () => null, listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null },
    providerKeys: { getProviderApiKey },
    agentConfig: { getAgentConfig, resolveProvider, resolveModel, resolveReasoning },
  });
}

test('SDK key names handle shared and non-derived names, with the existing default precedence', () => {
  bindRuntime();
  for (const binding of getProviderEnvBindings()) for (const name of binding.envVars) delete process.env[name];
  process.env.AI_GATEWAY_API_KEY = 'desktop-gateway';
  storeProviderApiKey('vercel-ai-gateway', 'stored-gateway');
  assert.equal(getProviderApiKey('vercel-ai-gateway'), 'desktop-gateway');
  process.env.QWEN_TOKEN_PLAN_API_KEY = 'desktop-plan';
  assert.equal(getProviderApiKey('qwen-token-plan-individual'), 'desktop-plan');
  assert.equal(resolveDefaultPiProvider({}, 'vercel-ai-gateway'), 'vercel-ai-gateway');
  process.env.DEEPSEEK_API_KEY = 'desktop-deepseek';
  assert.equal(resolveDefaultPiProvider({}, undefined), 'deepseek');
  assert.equal(resolveDefaultPiProvider({ pi: 'together' }, undefined), 'together');
  assert.equal(getProviderApiKey('vercel-ai-gateway', 'bob'), null);
});

test('a legacy selection with no chat models cannot lend its model to the fallback provider', () => {
  process.env.MICHI_CLOUD = '1';
  process.env.MICHI_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString('base64');
  const owner = 'legacy-classifier-user';
  storeProviderApiKey('deepseek', 'deepseek-test-key', owner);
  updateAgentConfig({ runtime: 'pi', providerByRuntime: { pi: 'typesafe' }, modelByRuntime: { pi: 'classifier' } }, owner);
  assert.equal(resolveProvider('pi', owner), 'deepseek');
  assert.equal(resolveModel('pi', owner), 'deepseek-chat');
});

// Drive the real SDK adapter up to its HTTP boundary, including SSE parsing.
function mockCompletions(t: TestContext) {
  const requests: Array<{ url: string; authorization: string | null; model: string }> = [];
  t.mock.method(globalThis, 'fetch', async (...args: Parameters<typeof fetch>) => {
    const request = new Request(...args);
    const body = await request.json() as { model: string };
    requests.push({ url: request.url, authorization: request.headers.get('authorization'), model: body.model });
    const chunk = { id: 'mock', model: body.model, choices: [{ index: 0, delta: { content: '{"ok":true}' }, finish_reason: 'stop' }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
  });
  return requests;
}

test('a restored native provider and model verify and stream with the account key', async t => {
  bindRuntime();
  process.env.MICHI_CLOUD = '1';
  process.env.MICHI_ENCRYPTION_KEY = Buffer.alloc(32, 1).toString('base64');
  const id = 'qwen-token-plan-individual';
  const model = 'deepseek-v4-pro'; // Second SDK entry: a restored pin must win.
  process.env.QWEN_TOKEN_PLAN_API_KEY = 'operator-test-key';
  storeProviderApiKey(id, 'alice-test-key', 'alice');
  recordLastUsedProviderModel('pi', id, model, 'alice');
  closeDb();
  initDb();
  assert.equal(resolveProvider('pi', 'alice'), id);
  assert.equal(resolveModel('pi', 'alice'), model);
  const requests = mockCompletions(t);
  const missing = await runtime.verifyProviderKey({ provider: id }, 'bob');
  assert.equal(missing.ok, false);
  assert.equal(requests.length, 0);
  const verification = await runtime.verifyProviderKey({}, 'alice');
  assert.equal(verification.ok, true, verification.error);
  assert.equal(verification.model, model);
  const completion = await runtime.completeStructured({ system: 'Return JSON.', prompt: 'OK?', schema: {}, ownerUserId: 'alice' });
  assert.deepEqual(completion.value, { ok: true });
  assert.deepEqual(requests.map(r => [r.model, r.authorization]), [[model, 'Bearer alice-test-key'], [model, 'Bearer alice-test-key']]);
  assert.ok(requests.every(r => r.url.startsWith('https://token-plan.ap-southeast-1.maas.aliyuncs.com/')));
});

test('native request auth resolves provider-specific endpoint fields with an explicit key', async t => {
  process.env.CLOUDFLARE_ACCOUNT_ID = 'test-account';
  const requests = mockCompletions(t);
  const result = await verifyPiProviderKey({ provider: 'cloudflare-workers-ai', key: 'test-workers-key' });
  assert.equal(result.ok, true, result.error);
  assert.equal(requests[0].url, 'https://api.cloudflare.com/client/v4/accounts/test-account/ai/v1/chat/completions');
  assert.equal(requests[0].authorization, 'Bearer test-workers-key');
});

test('a supplied placeholder cannot select the operator’s Vertex application credentials', async t => {
  const requests = mockCompletions(t);
  const result = await verifyPiProviderKey({ provider: 'google-vertex', key: '<authenticated>' });
  assert.equal(result.ok, false);
  assert.match(result.error!, /API key/i);
  assert.equal(requests.length, 0);
});
