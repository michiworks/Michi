import { parseAgentRunAttemptDtoV1, type BotRuntimeProfile, type RuntimeReasoning } from 'michi-shared';
import { BotError } from '../contract';

export const botNameKey = (name: string): string => name.normalize('NFKC').toLowerCase().trim();

export function validateBotRuntime(value: unknown): BotRuntimeProfile & { reasoning?: RuntimeReasoning | null } {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !['runtimeId', 'providerId', 'modelId', 'reasoning'].includes(key))) {
    throw new BotError('invalid', 'Invalid runtime profile');
  }
  try {
    // The shared runtime parser is private; this strict public parser delegates to it.
    const profile = parseAgentRunAttemptDtoV1({
      version: 1, id: 'profile-validation', runId: 'profile-validation', attemptIndex: 0, profileIndex: 0,
      runtimeProfile: { ...value, version: 1 }, status: 'preparing', publicSessionId: 'profile-validation',
      recoveryEnvelope: null, startedAt: 0, checkpointAt: null, completedAt: null, error: null,
    }).runtimeProfile;
    if (!profile.modelId) throw new Error('modelId is required');
    return { runtimeId: profile.runtimeId, modelId: profile.modelId,
      providerId: profile.providerId ?? null, reasoning: profile.reasoning ?? null };
  } catch (error) { throw new BotError('invalid', error instanceof Error ? error.message : 'Invalid runtime profile'); }
}
