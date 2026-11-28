import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentRunStatus, type AgentRunAttemptDtoV1, type AgentRunDtoV1, type AgentRunInteractionDtoV1, type RecoveryEnvelopeV1, type StructuredRunErrorV1 } from 'michi-shared';
import { planAgentRunRecovery, planWaitingRunRestart } from '../src/agents/runs/agentRunRecovery';

function run(status = AgentRunStatus.Running): AgentRunDtoV1 {
  return { status, effectiveDefinition: { fallbackChain: [{}], permissionPolicy: { maxAttempts: 3 } } } as AgentRunDtoV1;
}

function error(category: StructuredRunErrorV1['category'], retryable = true): StructuredRunErrorV1 {
  return { version: 1, code: category, category, message: category, retryable };
}

describe('Agent Run recovery planning', () => {
  test('uses ordered fallback for capacity/incompatible failures', () => {
    const plan = planAgentRunRecovery({ run: run(), attempts: [{ profileIndex: 0 }],
      error: error('capacity'), recoveryEnvelope: null });
    assert.deepEqual(plan, { action: 'fallback', profileIndex: 1, recoveryEnvelope: null });
  });

  test('unsafe unreceipted side effects wait instead of replaying', () => {
    const envelope = { version: 1, completedWork: 'mutation sent', currentResourceState: { unreceiptedSideEffect: true },
      outstandingWork: 'verify effect', failureBoundary: error('transient'), resultBundleDraft: null } as RecoveryEnvelopeV1;
    assert.equal(planAgentRunRecovery({ run: run(), attempts: [{ profileIndex: 0 }],
      error: error('transient'), recoveryEnvelope: envelope }).action, 'wait');
  });

  test('attempt ceiling and terminal errors fail without another executor', () => {
    assert.equal(planAgentRunRecovery({ run: run(), attempts: [{ profileIndex: 0 }, { profileIndex: 0 }, { profileIndex: 0 }],
      error: error('transient'), recoveryEnvelope: null }).action, 'fail');
    assert.equal(planAgentRunRecovery({ run: run(), attempts: [{ profileIndex: 0 }],
      error: error('terminal', false), recoveryEnvelope: null }).action, 'fail');
  });

  test('restart names the cancelled question and refuses an unsafe or exhausted replay', () => {
    const attempt = { id: 'a', profileIndex: 0, recoveryEnvelope: null } as AgentRunAttemptDtoV1;
    const interaction: AgentRunInteractionDtoV1 = { version: 1, id: 'i', runId: 'r', attemptId: 'a', kind: 'user_input',
      request: { questions: [{ question: 'the branch name' }] }, status: 'pending', createdAt: 1, resolvedAt: null, response: null };
    const waiting = { ...run(AgentRunStatus.Waiting), activeAttemptId: attempt.id };
    const plan = (attempts: AgentRunAttemptDtoV1[], pending = interaction) => planWaitingRunRestart(waiting, attempts, pending);
    assert.equal(plan([attempt]).note, 'Michi restarted while you were waiting for the branch name. That request was cancelled; repeat the action if you still need it.');
    assert.equal(plan([attempt]).error.retryable, true);
    assert.match(plan([attempt, attempt, attempt]).error.message, /attempt limit/);
    assert.match(plan([attempt], { ...interaction, request: { reason: 'unsafe_recovery' } }).error.message, /unsafe/);
    const recoveryEnvelope: RecoveryEnvelopeV1 = { version: 1, completedWork: '', outstandingWork: '',
      currentResourceState: { unreceiptedSideEffect: true }, failureBoundary: error('transient'), resultBundleDraft: null };
    assert.equal(plan([{ ...attempt, recoveryEnvelope }]).error.retryable, false);
  });
});
