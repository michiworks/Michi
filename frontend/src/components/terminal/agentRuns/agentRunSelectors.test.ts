import { describe, expect, it } from 'vitest';
import { AgentRunCompletionMode, AgentRunInvocationMode, AgentRunStatus, AgentRunWaitingReason, type AgentRunDtoV1 } from 'michi-shared';
import type { LocatedAgentResource } from '../../../state/agentIdentity';
import {
  environmentLabel, profileLabel, runDisplayName, serviceTierLabel,
} from './agentRunSelectors';

const HASH = 'c'.repeat(64);
function located(backendConnectionId: string, id: string, status: AgentRunStatus, parentMessageId: string | null = null): LocatedAgentResource<AgentRunDtoV1> {
  const terminal = [AgentRunStatus.Completed, AgentRunStatus.Failed, AgentRunStatus.Cancelled].includes(status);
  return { backendConnectionId, value: {
    version: 1, id, ownerUserId: 'owner', workspaceId: 'ws', definitionId: null, definitionRevision: null,
    effectiveDefinition: { version: 1, name: id, description: id, instructions: id, runtimeProfile: { version: 1, runtimeId: 'pi' }, fallbackChain: [], capabilitySnapshot: { version: 1, entries: [] }, permissionPolicy: { version: 1, preset: 'research', categories: {}, maxDelegationDepth: 1, maxConcurrentRuns: 1, maxWallTimeMs: 1000, maxAttempts: 1 }, contextPolicy: { version: 1, includeWorkspaceInstructions: true, allowMessageContext: true, allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 100 } },
    invocationMode: parentMessageId ? AgentRunInvocationMode.Delegated : AgentRunInvocationMode.Manual,
    completionMode: AgentRunCompletionMode.Detach, parentRunId: null, parentAttemptId: null,
    parentNodeId: parentMessageId ? 'node' : null, parentTurnId: parentMessageId ? 'turn' : null,
    parentMessageId, parentToolCallId: parentMessageId ? 'tool' : null, task: id,
    contextManifest: { version: 1, entries: [], assembledAt: 1, estimatedChars: 0 }, expectedResult: null,
    executionEnvironment: { version: 1, kind: 'shared_workspace', cwd: '/tmp', sourceWorkspaceId: 'ws', snapshotHash: HASH, createdAt: 1 },
    status, waitingReason: status === AgentRunStatus.Waiting ? AgentRunWaitingReason.UserInput : null, activeAttemptId: null, resultBundle: null,
    latestEventSeq: 0, createdAt: 100, startedAt: 100, completedAt: terminal ? 200 : null, archivedAt: null, expiresAt: null,
  } };
}

describe('agentRunSelectors', () => {
  it('titles a policy Run by its task class and leaves a written name as written', () => {
    const named = (name: string) => {
      const run = located('a', 'run', AgentRunStatus.Running).value;
      return runDisplayName({ ...run, effectiveDefinition: { ...run.effectiveDefinition, name } });
    };
    expect(named('simple_research')).toBe('Simple research');
    expect(named('review')).toBe('Review');
    expect(named('Snapshot Implementer')).toBe('Snapshot Implementer');
    expect(named('codex-quick')).toBe('codex-quick');
    // A saved agent's name is someone's words, whatever its shape.
    const saved = located('a', 'run', AgentRunStatus.Running).value;
    expect(runDisplayName({ ...saved, definitionId: 'agent-1', definitionRevision: 3, effectiveDefinition: { ...saved.effectiveDefinition, name: 'reviewer' } })).toBe('reviewer');
  });

  it('labels a profile by its runtime and its model without the vendor prefix', () => {
    expect(profileLabel({ version: 1, runtimeId: 'codex', modelId: 'openai.gpt-6.1-sol' })).toBe('Codex gpt-6.1-sol');
    expect(profileLabel({ version: 1, runtimeId: 'codex' })).toBe('Codex');
    // Every segment of the prefix goes, and a version's dot stays.
    expect(profileLabel({ version: 1, runtimeId: 'pi', providerId: 'bedrock', modelId: 'us.amazon.nova-pro-v1' })).toBe('Pi nova-pro-v1');
    expect(profileLabel({ version: 1, runtimeId: 'codex', modelId: 'gpt-6.1-sol' })).toBe('Codex gpt-6.1-sol');
  });

  it('labels the execution environment and its writable folders', () => {
    const shared = located('a', 'run', AgentRunStatus.Running).value;
    // A Run recorded before access was kept reads the workspace it shares.
    expect(environmentLabel(shared)).toBe('Read-only');
    expect(environmentLabel({ ...shared, executionEnvironment: { ...shared.executionEnvironment, access: 'read_only' } })).toBe('Read-only');
    expect(environmentLabel({ ...shared, executionEnvironment: { ...shared.executionEnvironment, access: 'read_write' } })).toBe('In place');
    expect(environmentLabel({ ...shared, executionEnvironment: { ...shared.executionEnvironment, kind: 'git_worktree', baseCommit: 'abc' } })).toBe('Git worktree');
    expect(environmentLabel({ ...shared, executionEnvironment: { ...shared.executionEnvironment, kind: 'git_worktree', writable: ['docs'] } })).toBe('Git worktree · 1 folder');
    expect(environmentLabel({ ...shared, executionEnvironment: { ...shared.executionEnvironment, access: 'read_write', writable: ['docs', 'e2e/specs'] } })).toBe('In place · 2 folders');
  });

  it('names the speed tier a Run asked for, and standard when its model lacks it', () => {
    const run = located('a', 'run', AgentRunStatus.Running).value;
    const asked = { ...run, effectiveDefinition: { ...run.effectiveDefinition, runtimeProfile: { ...run.effectiveDefinition.runtimeProfile, serviceTier: 'ultrafast' } } };
    expect(serviceTierLabel(run)).toBeNull();
    expect(serviceTierLabel(asked)).toBe('Ultrafast');
    expect(serviceTierLabel({ ...asked, serviceTier: { requested: 'ultrafast', actual: 'ultrafast' } })).toBe('Ultrafast');
    expect(serviceTierLabel({ ...asked, serviceTier: { requested: 'ultrafast', actual: null } })).toBe('Standard (Ultrafast unavailable)');
  });
});
