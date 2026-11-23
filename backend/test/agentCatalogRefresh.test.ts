import './isolatedConfigDir';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { setupAgentRoutes } from '../src/routes/agent';
import { getAgentConfig, updateAgentConfig } from '../src/services/agentConfig';
import { registerRuntime } from '../src/agents/registry';
import { FileRuntimeCatalogCache } from '../src/agents/runtimeModelCache';
import type { AgentRuntime, ModelInfo } from '../src/agents/types';
import { UNKNOWN_RUNTIME_DESCRIPTOR } from 'michi-runtime/internal/core/descriptors';

const oldModels: ModelInfo[] = [{ id: 'existing-model', isDefault: true }];
const newModels: ModelInfo[] = [...oldModels, { id: 'new-model' }];
let reads = 0;
let refreshes = 0;
let refreshError: Error | null = null;
const runtime: AgentRuntime = {
  id: 'catalog-refresh', label: 'Catalog refresh', descriptor: UNKNOWN_RUNTIME_DESCRIPTOR,
  capabilities: {
    modes: false, permissions: false, models: true, providerModels: false, reasoning: false,
    supportedReasoningLevels: [], apiKeys: false, warmSessions: false, saveContext: false,
    spawnBranches: false, nativeResume: false,
  },
  async warm() {}, async releaseSession() {}, async shutdown() {},
  async newSession() { throw new Error('Not used'); },
  async listModels() { reads += 1; return oldModels; },
  async refreshModels() {
    refreshes += 1;
    if (refreshError) throw refreshError;
    return newModels;
  },
};
let directory: string;
let cache: FileRuntimeCatalogCache;
let server: ReturnType<typeof express.application.listen>;
let base: string;

before(async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-catalog-refresh-'));
  cache = new FileRuntimeCatalogCache(directory);
  registerRuntime(runtime);
  const app = express();
  app.use('/api', setupAgentRoutes({ catalogCache: cache }));
  app.use((_error: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(500).json({ error: 'Catalog unavailable' });
  });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(directory, { recursive: true, force: true });
});

beforeEach(() => {
  reads = 0;
  refreshes = 0;
  refreshError = null;
  cache.saveCatalog(runtime.id, { models: oldModels, providers: [] });
  updateAgentConfig({ runtime: runtime.id, modelByRuntime: { [runtime.id]: 'existing-model' } });
});

test('an explicit runtime catalog refresh bypasses the persisted and runtime snapshots', async () => {
  const response = await fetch(`${base}/agent/runtime-catalog?runtime=${runtime.id}&refresh=1`);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json() as { models: ModelInfo[] }).models, newModels);
  assert.deepEqual(cache.loadCatalog(runtime.id)?.models, newModels);
  assert.equal(refreshes, 1);
  assert.equal(reads, 0);
});

test('cache-first runtime catalogs revalidate from the live runtime rather than overwriting it with an old snapshot', async () => {
  const response = await fetch(`${base}/agent/runtime-catalog?runtime=${runtime.id}`);
  assert.deepEqual((await response.json() as { models: ModelInfo[] }).models, oldModels);
  assert.equal(refreshes, 1);
  assert.equal(reads, 0);
  assert.deepEqual(cache.loadCatalog(runtime.id)?.models, newModels);
});

test('active model refresh returns new models and preserves an existing valid selection', async () => {
  const response = await fetch(`${base}/agent/models?expectedRuntime=${runtime.id}&refresh=1`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { models: newModels, sanitizedModel: null });
  assert.equal(getAgentConfig().modelByRuntime[runtime.id], 'existing-model');
  assert.equal(refreshes, 1);
  assert.equal(reads, 0);
});

test('a stale runtime guard rejects the refresh before probing or changing the selection', async () => {
  const response = await fetch(`${base}/agent/models?expectedRuntime=another-runtime&refresh=1`);
  assert.equal(response.status, 409);
  assert.equal(refreshes, 0);
  assert.equal(getAgentConfig().modelByRuntime[runtime.id], 'existing-model');
});

test('a failed explicit refresh retains the last persisted catalog and model selection', async () => {
  refreshError = new Error('Runtime offline');
  for (const endpoint of [
    `/agent/runtime-catalog?runtime=${runtime.id}&refresh=1`,
    `/agent/models?expectedRuntime=${runtime.id}&refresh=1`,
  ]) {
    const response = await fetch(`${base}${endpoint}`);
    assert.equal(response.status, 500);
  }
  assert.deepEqual(cache.loadCatalog(runtime.id)?.models, oldModels);
  assert.equal(getAgentConfig().modelByRuntime[runtime.id], 'existing-model');
});

test('a runtime without live refresh still reads the requested provider catalog', async () => {
  const providers: Array<string | undefined> = [];
  const providerRuntime: AgentRuntime = {
    ...runtime, id: 'catalog-provider', capabilities: { ...runtime.capabilities, providerModels: true },
    refreshModels: undefined,
    async listModels(options) {
      providers.push(options?.provider);
      return [{ id: `${options?.provider}-model` }];
    },
  };
  registerRuntime(providerRuntime);
  const response = await fetch(`${base}/agent/runtime-catalog?runtime=${providerRuntime.id}&provider=chosen&refresh=1`);
  assert.deepEqual((await response.json() as { models: ModelInfo[] }).models, [{ id: 'chosen-model' }]);
  assert.deepEqual(providers, ['chosen']);
  assert.equal(refreshes, 0);
});
