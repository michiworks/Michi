import type { AgentRunAttemptDtoV1, AgentRunDtoV1, AgentRunInteractionDtoV1, RecoveryEnvelopeV1, StructuredRunErrorV1 } from 'michi-shared';

export interface RetryPlan {
  action: 'retry' | 'fallback' | 'wait' | 'fail';
  profileIndex: number;
  recoveryEnvelope: RecoveryEnvelopeV1 | null;
}

function latestProfileIndex(attempts: Array<{ profileIndex: number }>): number {
  return attempts.length ? attempts[attempts.length - 1].profileIndex : 0;
}

/** Retry/fallback is forbidden after an unreceipted mutation. The recovery
 * envelope's resource state is intentionally generic, so adapters stamp the
 * conservative `unreceiptedSideEffect` flag when replay safety is unknown. */
export function planAgentRunRecovery(input: {
  run: AgentRunDtoV1;
  attempts: Array<{ profileIndex: number }>;
  error: StructuredRunErrorV1;
  recoveryEnvelope: RecoveryEnvelopeV1 | null;
}): RetryPlan {
  const maxAttempts = input.run.effectiveDefinition.permissionPolicy.maxAttempts;
  if (input.attempts.length >= maxAttempts) return { action: 'fail', profileIndex: latestProfileIndex(input.attempts), recoveryEnvelope: input.recoveryEnvelope };
  const state = input.recoveryEnvelope?.currentResourceState;
  const unsafe = !!state && !Array.isArray(state) && typeof state === 'object'
    && (state as Record<string, unknown>).unreceiptedSideEffect === true;
  if (unsafe || input.error.category === 'unsafe_recovery') {
    return { action: 'wait', profileIndex: latestProfileIndex(input.attempts), recoveryEnvelope: input.recoveryEnvelope };
  }
  if (!input.error.retryable) return { action: 'fail', profileIndex: latestProfileIndex(input.attempts), recoveryEnvelope: input.recoveryEnvelope };
  const current = latestProfileIndex(input.attempts);
  if (input.error.category === 'capacity' || input.error.category === 'incompatible' || input.error.category === 'auth_permission') {
    if (current < input.run.effectiveDefinition.fallbackChain.length) {
      return { action: 'fallback', profileIndex: current + 1, recoveryEnvelope: input.recoveryEnvelope };
    }
  }
  return { action: 'retry', profileIndex: current, recoveryEnvelope: input.recoveryEnvelope };
}

/** Losing a pending question invalidates its answer channel. The replacement Attempt gets a fresh prompt. */
export function planWaitingRunRestart(run: AgentRunDtoV1, attempts: AgentRunAttemptDtoV1[], pending?: AgentRunInteractionDtoV1) {
  const request = pending?.request;
  const fields = request && typeof request === 'object' && !Array.isArray(request) ? request : {};
  const question = Array.isArray(fields.questions) ? fields.questions[0] : null;
  const firstQuestion = question && typeof question === 'object' && !Array.isArray(question) ? question : {};
  const title = [fields.title, firstQuestion.header, fields.question, firstQuestion.question, fields.message, pending?.kind]
    .find((text): text is string => typeof text === 'string' && !!text.trim());
  const note = `Michi restarted while you were waiting for ${title?.trim().slice(0, 1200) ?? 'input'}. That request was cancelled; repeat the action if you still need it.`;
  const error: StructuredRunErrorV1 = { version: 1, code: 'backend_restarted', category: 'transient', message: note, retryable: true };
  const latest = attempts.at(-1);
  const plan = planAgentRunRecovery({ run, attempts, error, recoveryEnvelope: latest?.recoveryEnvelope ?? null });
  let failure: string | undefined;
  if (!latest || !pending || latest.id !== run.activeAttemptId || pending.attemptId !== latest.id) {
    failure = 'The waiting interaction or its Attempt is missing.';
  } else if (fields.reason === 'unsafe_recovery' || plan.action === 'wait') {
    failure = 'Replaying the interrupted action is unsafe.';
  } else if (plan.action === 'fail') {
    failure = 'The Run reached its attempt limit.';
  } else if (latest.profileIndex > run.effectiveDefinition.fallbackChain.length) {
    failure = 'The runtime profile for the interrupted Attempt is unavailable.';
  }
  if (failure) {
    error.category = 'terminal';
    error.retryable = false;
    error.message = `Cannot recover the waiting Run after restart. ${failure}`;
  }
  return { note, error };
}
