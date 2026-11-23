import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { isServiceTierId, normalizeAgentModel, normalizeAgentStatus, parseSessionState } from '../src/index';

describe('model speed tiers on the wire', () => {
  test('agent status retains the saved new-chat speed and drops malformed preferences', () => {
    const status = { runtime: 'codex', label: 'Codex', capabilities: { models: true } };
    for (const defaultServiceTier of ['ultrafast', null]) {
      assert.equal(normalizeAgentStatus({ ...status, defaultServiceTier }).defaultServiceTier, defaultServiceTier);
    }
    assert.equal(normalizeAgentStatus({ ...status, defaultServiceTier: 'Ultra Fast!' }).defaultServiceTier, undefined);
  });
  test('a model keeps the tiers it lists; malformed entries and empty lists drop', () => {
    const ultrafast = { id: 'ultrafast', name: 'Ultrafast', description: 'The fastest available responses for latency-sensitive work.' };
    assert.deepEqual(normalizeAgentModel({ id: 'sol', serviceTiers: [ultrafast, { id: 'Bad Id', name: 'x' }, { id: 'fast' }, null] })?.serviceTiers, [ultrafast]);
    assert.deepEqual(normalizeAgentModel({ id: 'sol', serviceTiers: [{ id: 'fast', name: 'Fast' }] })?.serviceTiers, [{ id: 'fast', name: 'Fast' }]);
    for (const serviceTiers of [[], undefined, 'ultrafast', [{ id: 'x' }]]) {
      assert.equal('serviceTiers' in normalizeAgentModel({ id: 'sol', serviceTiers })!, false);
    }
  });

  test('a tier id is a short lower-case name', () => {
    for (const id of ['ultrafast', 'priority', 'flex_2', 'fast-mode']) assert.equal(isServiceTierId(id), true, id);
    for (const id of ['', 'Ultrafast', '1fast', 'a'.repeat(33), 'ultra fast', null, 7]) assert.equal(isServiceTierId(id), false, String(id));
  });

  test('session model lists retain speed tiers alongside reasoning capabilities', () => {
    const model = { id: 'sol', label: 'Sol', supportsReasoning: true, supportedReasoningLevels: ['low', 'high'],
      defaultReasoning: 'low', serviceTiers: [{ id: 'ultrafast', name: 'Ultrafast', description: 'Faster responses' }] };
    const state = parseSessionState({ runtimeId: 'codex', availableModels: [
      { ...model, serviceTiers: [...model.serviceTiers, { id: 'Bad Id', name: 'Bad' }, null] }, null, { label: 'Missing ID' },
    ] });
    assert.deepEqual(state.availableModels, [model]);
  });
});
