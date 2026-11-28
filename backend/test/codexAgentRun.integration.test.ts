/**
 * Codex Run adapter: Agent Runs need a runtime with native resume.
 */

import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { CodexRunAdapter } from '../src/agents/runs/codexRunAdapter';
import type { AgentRuntime } from '../src/agents/types';
import { UNKNOWN_RUNTIME_DESCRIPTOR } from 'michi-runtime/internal/core/descriptors';

describe('Codex adapter metadata', () => {
  test('Codex adapter rejects runtime without nativeResume capability', () => {
    const adapter = new CodexRunAdapter();
    const fakeRuntime: AgentRuntime = {
      descriptor: UNKNOWN_RUNTIME_DESCRIPTOR,
      id: 'codex', label: 'codex',
      capabilities: {
        modes: false, permissions: false, models: false, providerModels: false,
        reasoning: false, supportedReasoningLevels: [],
        apiKeys: false, warmSessions: false, saveContext: false, spawnBranches: false,
        nativeResume: false,
      },
      warm: async () => {}, newSession: async () => { throw new Error('not impl'); },
      releaseSession: () => {}, shutdown: async () => {},
    };

    assert.throws(
      () => adapter.assertCompatible(fakeRuntime),
      /incompatible.*native-resume/,
    );
  });
});
