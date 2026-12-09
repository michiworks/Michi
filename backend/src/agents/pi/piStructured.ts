import { parseJsonAnswer } from 'michi-runtime/internal/core/structuredAnswer';
import type { StructuredCompletion, StructuredCompletionOptions } from '../types';
import { refreshBedrockCredentialsIfNeeded } from '../../services/bedrockCredentialManager';
import { resolveBedrockCredentials } from '../../services/bedrockCredentials';
import { abortable } from '../runtimeLifecycle';
import { loadPiAi } from './piAi';
import { TITLE_INSTRUCTIONS, buildTitleInput, cleanGeneratedTitle } from '../../services/titleGeneration';
import { log } from '../../services/logger';
import { getProviderInfo, providerUsesAwsCredentials, resolvePiModel } from './piProviders';
import { resolvePiRequestTarget } from './piRequestTarget';
import { customEndpointFetch } from './customEndpointFetch';

/**
 * PiRuntime.completeStructured: one request to the provider, with no tools
 * and no session. The provider APIs Pi speaks share no structured-output
 * switch, so the system prompt asks for the JSON object alone and the answer
 * is parsed from the reply; the host validates it. Provider, model and
 * credentials resolve as a Pi turn resolves them (PiSession.prepareTurn): the
 * caller's provider and model, else the user's configured ones.
 */

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_OUTPUT_TOKENS = 16_000;
const TITLE_MAX_TOKENS = 256;
const JSON_ONLY = 'Answer with the JSON object alone: no Markdown fences, no other text.';

interface PiTextOptions {
  system: string;
  prompt: string;
  provider?: string | null;
  model?: string | null;
  ownerUserId?: string | null;
  reasoning?: string | null;
  maxTokens: number;
  timeoutMs: number;
  signal?: AbortSignal;
}

/** One tool-less request: credentials, model and the stream loop; the reply text as the model wrote it. */
async function completePiText(opts: PiTextOptions): Promise<{ text: string; model: string | null; usage: StructuredCompletion['usage'] }> {
  opts.signal?.throwIfAborted();
  // As for a Pi turn: a local backend uses the desktop's own configuration and keys.
  const ownerUserId = process.env.MICHI_CLOUD === '1' ? opts.ownerUserId ?? undefined : undefined;
  const { provider, modelIds: [modelId], endpoint, apiKey } = resolvePiRequestTarget(opts.provider?.trim(), opts.model?.trim(), ownerUserId);
  if (modelId === undefined) throw new Error(`${provider} has no chat models`);
  const controller = new AbortController();
  const stop = () => controller.abort();
  opts.signal?.addEventListener('abort', stop, { once: true });
  const timeoutMs = opts.timeoutMs;
  const timer = setTimeout(stop, timeoutMs);
  timer.unref?.();
  try {
    const credentials: Record<string, unknown> = {};
    if (providerUsesAwsCredentials(provider)) {
      const creds = resolveBedrockCredentials();
      if (!creds) throw new Error('Amazon Bedrock credentials not configured — add them in Settings or set AWS_PROFILE + AWS_REGION env vars.');
      await abortable(refreshBedrockCredentialsIfNeeded(creds), controller.signal);
      credentials.region = creds.region;
      if (creds.bearerToken) credentials.bearerToken = creds.bearerToken;
      if (creds.profile) credentials.profile = creds.profile;
      if (creds.accessKeyId) {
        credentials.accessKeyId = creds.accessKeyId;
        credentials.secretAccessKey = creds.secretAccessKey;
      }
    } else {
      if (!apiKey) throw new Error(`${getProviderInfo(provider)?.name ?? provider} API key not configured`);
      credentials.apiKey = apiKey;
      if (endpoint) credentials.fetch = customEndpointFetch(endpoint.baseUrl, 'chat/completions');
    }
    const piMod: any = await abortable(loadPiAi(), controller.signal);
    const model = await abortable(resolvePiModel(provider, modelId, endpoint), controller.signal);
    const reasoning = getProviderInfo(provider)?.supportsReasoning === false ? 'off' : piMod.clampThinkingLevel(model, opts.reasoning ?? 'low');
    const context = {
      systemPrompt: opts.system,
      messages: [{ role: 'user', content: [{ type: 'text', text: opts.prompt }], timestamp: Date.now() }],
      tools: [],
    };
    for await (const event of piMod.streamSimple(model, context, {
      ...credentials, reasoning, maxTokens: opts.maxTokens, maxRetries: 1, timeoutMs, signal: controller.signal,
    })) {
      if (event.type === 'error') {
        throw new Error(event.reason === 'aborted' ? 'The structured answer was cancelled or timed out' : event.error?.errorMessage || 'The provider returned an error');
      }
      if (event.type !== 'done') continue;
      const message = event.message;
      const text = (message?.content ?? []).filter((part: any) => part?.type === 'text').map((part: any) => String(part.text ?? '')).join('');
      const usage = message?.usage;
      return {
        text,
        model: typeof message?.model === 'string' ? message.model : (model?.id ?? modelId ?? null),
        usage: usage ? {
          inputTokens: Number(usage.input) || 0, outputTokens: Number(usage.output) || 0,
          cacheReadTokens: Number(usage.cacheRead) || 0, cacheWriteTokens: Number(usage.cacheWrite) || 0,
        } : null,
      };
    }
    throw new Error('The provider returned no answer');
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', stop);
  }
}

export async function completePiStructured(opts: StructuredCompletionOptions): Promise<StructuredCompletion> {
  const { text, model, usage } = await completePiText({
    system: `${opts.system}\n\n${JSON_ONLY}`,
    prompt: opts.prompt,
    provider: opts.provider,
    model: opts.model,
    ownerUserId: opts.ownerUserId,
    reasoning: opts.reasoning,
    maxTokens: MAX_OUTPUT_TOKENS,
    timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    signal: opts.signal,
  });
  return { value: parseJsonAnswer(text), text, model, usage };
}

export interface PiTitleOptions {
  userText: string;
  contextText?: string;
  provider?: string | null;
  model?: string | null;
  ownerUserId?: string | null;
  timeoutMs: number;
  signal?: AbortSignal;
}

/** A sidebar title from one cheap request. Null when the model gave none or the request failed; a failure is logged, never thrown. */
export async function generatePiTitle(opts: PiTitleOptions): Promise<string | null> {
  try {
    const { text } = await completePiText({
      system: TITLE_INSTRUCTIONS,
      prompt: buildTitleInput(opts.userText, opts.contextText),
      provider: opts.provider,
      model: opts.model,
      ownerUserId: opts.ownerUserId,
      // Off where the model allows it: reasoning shares the output cap on some APIs and would leave no title.
      reasoning: 'off',
      maxTokens: TITLE_MAX_TOKENS,
      timeoutMs: opts.timeoutMs,
      signal: opts.signal,
    });
    return cleanGeneratedTitle(text) || null;
  } catch (err) {
    log.warn('chat', 'Pi sidecar title generation failed', { error: err instanceof Error ? err.message : String(err) });
    return null;
  }
}
