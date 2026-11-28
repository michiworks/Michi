/**
 * The model a read uses: Background work's runtime (Settings › Michi ›
 * Model, resolveBackgroundRuntime), through AgentRuntime.completeStructured,
 * as email review and watch rules do. That call has no tools, no MCP
 * servers, no session and no project settings (Claude: an isolated Agent SDK
 * query; Codex: a read-only ephemeral thread; Pi: one provider request), so a
 * read cannot write to review service, run a shell or touch a file whatever the change
 * it reads says. A runtime without the call (Kiro, Crew) cannot read.
 *
 * The model: MICHI_REVIEW_READ_MODEL when set, else Background work's model,
 * else the runtime's default for structured answers.
 */

import type { MetaAgentResolvedRuntime } from 'michi-shared';
import type { AgentRuntime } from '../../../agents/types';
import { getRuntime } from '../../../agents/registry';
import { resolveBackgroundRuntime } from '../../metaAgent/settings';
import { ReviewReadError, type ReviewReadModel } from 'michi-review';

/** Long enough for a large change on a slow model; a read's caller can stop it sooner. */
const CALL_TIMEOUT_MS = 300_000;

export function structuredReviewModel(runtime: AgentRuntime | undefined,
  profile: Pick<MetaAgentResolvedRuntime, 'providerId' | 'modelId' | 'reasoning'>,
  ownerUserId: string, env: NodeJS.ProcessEnv = process.env): ReviewReadModel {
  if (!runtime?.completeStructured) {
    throw new ReviewReadError(409, 'no_structured_model', 'Reading a change needs Claude, Codex or Pi as the background model');
  }
  const complete = runtime.completeStructured.bind(runtime);
  const model = env.MICHI_REVIEW_READ_MODEL?.trim() || profile.modelId;
  return {
    async complete(call) {
      const answer = await complete({
        system: call.system,
        prompt: call.prompt,
        schema: call.schema,
        model,
        provider: profile.providerId,
        // A review is worth more thought than a title; the setting wins when it names one.
        reasoning: profile.reasoning ?? 'medium',
        ownerUserId,
        timeoutMs: CALL_TIMEOUT_MS,
        signal: call.signal,
      });
      return { value: answer.value, model: answer.model };
    },
  };
}

/** The read model for an owner, resolved now (a run keeps the one it started with). */
export function backgroundReviewModel(ownerUserId: string): ReviewReadModel {
  const profile = resolveBackgroundRuntime(ownerUserId);
  return structuredReviewModel(getRuntime(profile.runtimeId), profile, ownerUserId);
}
