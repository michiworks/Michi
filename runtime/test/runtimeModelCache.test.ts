import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileRuntimeCatalogCache as FileRuntimeModelCache } from '../src/core/runtimeModelCache';

test('FileRuntimeModelCache round-trips a model catalog', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-model-cache-'));
  try {
    const cache = new FileRuntimeModelCache(dataDir);
    cache.save('codex', [
      { id: 'gpt-test', label: 'GPT Test', description: 'cached', isDefault: true },
    ]);

    assert.deepEqual(cache.load('codex'), [
      { id: 'gpt-test', label: 'GPT Test', description: 'cached', isDefault: true },
    ]);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('catalog capabilities survive caching and invalidate unchanged model IDs', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-effort-cache-'));
  try {
    const cache = new FileRuntimeModelCache(dataDir);
    cache.save('codex', [{ id: 'same-model', supportsReasoning: true, supportedReasoningLevels: ['low', 'high'], defaultReasoning: 'high' }]);
    assert.deepEqual(cache.load('codex')?.[0].supportedReasoningLevels, ['low', 'high']);
    const changed = cache.saveCatalog('codex', { models: [{ id: 'same-model', supportsReasoning: true, supportedReasoningLevels: ['low', 'high', 'max'], defaultReasoning: 'max' }], providers: [] });
    assert.equal(changed.written, true);
    assert.equal(cache.load('codex')?.[0].defaultReasoning, 'max');
    assert.equal(cache.saveCatalog('codex', { models: changed.snapshot.models, providers: [] }).written, false);
    cache.save('codex', [{ id: 'same-model', supportsReasoning: false, supportedReasoningLevels: [] }]);
    assert.deepEqual(cache.load('codex')?.[0].supportedReasoningLevels, []);
    assert.equal(cache.load('codex')?.[0].supportsReasoning, false);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('speed tiers survive caching and refresh a catalog with unchanged model IDs', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-tier-cache-'));
  try {
    const cache = new FileRuntimeModelCache(dataDir);
    const model = { id: 'sol', label: 'Sol', isDefault: true };
    cache.save('codex', [model]);
    const serviceTiers = [{ id: 'ultrafast', name: 'Ultrafast', description: 'Faster responses' }];
    const models = [{ ...model, serviceTiers }];
    assert.equal(cache.saveCatalog('codex', { models, providers: [] }).written, true);
    assert.deepEqual(new FileRuntimeModelCache(dataDir).load('codex'), models);
    assert.equal(cache.saveCatalog('codex', { models, providers: [] }).written, false);
    cache.save('codex', [model]);
    assert.equal(cache.load('codex')?.[0].serviceTiers, undefined);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('FileRuntimeModelCache does not replace a good snapshot with an empty catalog', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-model-cache-'));
  try {
    const cache = new FileRuntimeModelCache(dataDir);
    cache.save('codex', [{ id: 'keep-me' }]);
    cache.save('codex', []);

    assert.deepEqual(cache.load('codex')?.map((model) => model.id), ['keep-me']);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('model speed tiers survive a cache restart and changes invalidate unchanged model IDs', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-speed-cache-'));
  try {
    const cache = new FileRuntimeModelCache(dataDir);
    const model = { id: 'same-model' };
    const ultrafast = { id: 'ultrafast', name: 'Ultrafast', description: 'Faster responses.' };
    cache.save('codex', [model]);

    const changed = cache.saveCatalog('codex', {
      models: [{ ...model, serviceTiers: [ultrafast] }], providers: [],
    });
    assert.equal(changed.written, true);
    const restarted = new FileRuntimeModelCache(dataDir);
    assert.deepEqual(restarted.load('codex')?.[0].serviceTiers, [ultrafast]);
    assert.equal(restarted.saveCatalog('codex', {
      models: changed.snapshot.models, providers: [],
    }).written, false);

    const renamed = { ...ultrafast, name: 'Faster', description: 'Updated speed tier.' };
    assert.equal(restarted.saveCatalog('codex', {
      models: [{ ...model, serviceTiers: [renamed] }], providers: [],
    }).written, true);
    assert.deepEqual(cache.loadCatalog('codex')?.models[0].serviceTiers, [renamed]);

    assert.equal(restarted.saveCatalog('codex', { models: [model], providers: [] }).written, true);
    assert.equal('serviceTiers' in cache.load('codex')![0], false);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('cached model speed tiers are validated before being offered', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-speed-cache-'));
  try {
    const cache = new FileRuntimeModelCache(dataDir);
    cache.save('codex', [{ id: 'test-model' }]);
    const filename = path.join(dataDir, 'runtime-models', 'codex.json');
    const snapshot = JSON.parse(fs.readFileSync(filename, 'utf8'));
    snapshot.models[0].serviceTiers = [
      null, { id: 'invalid tier', name: 'Invalid' }, { id: 'unnamed', name: '' },
      { id: 'ultrafast', name: 'Ultrafast', description: 42, extra: 'discarded' },
    ];
    fs.writeFileSync(filename, JSON.stringify(snapshot));
    assert.deepEqual(cache.load('codex')?.[0].serviceTiers, [{ id: 'ultrafast', name: 'Ultrafast' }]);

    snapshot.models[0].serviceTiers = [{ id: 'invalid tier', name: 'Invalid' }];
    fs.writeFileSync(filename, JSON.stringify(snapshot));
    assert.equal('serviceTiers' in cache.load('codex')![0], false);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
