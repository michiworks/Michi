import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentRunStatus, AgentRunWaitingReason } from 'michi-shared';
import { assertAgentRunTransition, assertWaitingProjection } from '../src/agents/runs/agentRunStateMachine';

import { normalizeContextManifest } from '../src/agents/runs/contextManifest';

describe('Agent Run pure domain modules', () => {
  test('state machine permits documented transitions and rejects terminal rewrites', () => {
    assert.doesNotThrow(() => assertAgentRunTransition(AgentRunStatus.Running, AgentRunStatus.Completed));
    assert.doesNotThrow(() => assertAgentRunTransition(AgentRunStatus.Waiting, AgentRunStatus.Recovering));
    assert.throws(() => assertWaitingProjection(AgentRunStatus.Recovering, AgentRunWaitingReason.Permission));
    assert.throws(() => assertAgentRunTransition(AgentRunStatus.Completed, AgentRunStatus.Running), /invalid/);
    assert.doesNotThrow(() => assertWaitingProjection(AgentRunStatus.Waiting, AgentRunWaitingReason.Permission));
    assert.throws(() => assertWaitingProjection(AgentRunStatus.Running, AgentRunWaitingReason.Context));
  });

  test('context manifests reject duplicate durable identities', () => {
    const manifest = { version: 1 as const, assembledAt: 1, estimatedChars: 3,
      entries: [{ kind: 'summary' as const, label: 'one', content: 'abc', sha256: 'a'.repeat(64) }] };
    assert.throws(() => normalizeContextManifest({ ...manifest, entries: [...manifest.entries, ...manifest.entries] }), /duplicate/);
  });
});
