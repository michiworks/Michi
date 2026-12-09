import { isReasoningLevel, OPENAI_COMPATIBLE_PROVIDER_ID, REASONING_LEVELS } from 'michi-shared';
import { readCustomPiEndpoint } from './customPiEndpoint';
import { getRuntime } from '../agents/registry';
import { hasProviders, type AgentReasoning, type AgentRuntime } from '../agents/types';
import { getModelReasoningOptions } from '../agents/modelReasoning';
import { getProviderInfo, providerHasNoChatModels, selectDefaultModelId } from '../agents/pi/piProviders';
import { getAgentConfig, resolveModel, resolveProvider, updateAgentConfig, updateAgentModelForRuntime, updateAgentReasoningForRuntime } from './agentConfig';
import { isWebSearchFeatureEnabled, isWebSearchProviderId } from './searchProviders';
import { notifyChatSettingChanged } from './chatSettingEvents';

/**
 * Whether a runtime (and provider, for provider runtimes) lists a model id a
 * client asked to save, directly or through the runtime's alias
 * canonicalizer. A provider's own default model is accepted even when its
 * live catalog omits it. An empty catalog cannot be checked and accepts the
 * id, matching chooseSanitizedModel. Throws when the catalog cannot be read.
 */
async function isModelListed(runtime: AgentRuntime, modelId: string, providerId: string | undefined): Promise<boolean> {
  if (!runtime.listModels) return true;
  const providers = providerId && hasProviders(runtime) ? await runtime.listProviders() : [];
  if (providers.find((entry) => entry.id === providerId)?.defaultModel === modelId) return true;
  const ids = (await runtime.listModels({ provider: providerId })).map((model) => model.id);
  if (ids.length === 0 || ids.includes(modelId)) return true;
  const canonical = runtime.canonicalModelId?.(modelId);
  return !!canonical && ids.includes(canonical);
}

/** Apply Settings › Runtime & model selections for the caller on this backend. */
export async function applyAgentOptions(body: Record<string, unknown>, userId?: string): Promise<{
  status: number; body: { ok: true } | { ok: false; error: string; code?: string };
}> {
  const cfg = getAgentConfig(userId);
  const patch: Partial<typeof cfg> = {};
  let modelToSet: string | undefined;

  // Model, provider and effort ids belong to one runtime. A client that
  // still shows an earlier runtime names it here, so its picks are not
  // stored under the runtime that has since become active. Optional for
  // clients that predate it; the catalog check below still applies.
  if (body.expectedRuntime !== undefined) {
    if (typeof body.expectedRuntime !== "string" || !body.expectedRuntime.trim()) {
      return { status: 400, body: { ok: false, error: "Invalid expectedRuntime" } };
    }
    if (body.expectedRuntime !== cfg.runtime) {
      const label = getRuntime(cfg.runtime)?.label ?? cfg.runtime;
      return { status: 409, body: {
        ok: false,
        code: "runtime_mismatch",
        error: `The active runtime is now ${label}. Check the selection and try again.`,
      } };
    }
  }

  if (body.nativeResumeByRuntime !== undefined) {
    const value = body.nativeResumeByRuntime;
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.entries(value).some(([id, enabled]) => !getRuntime(id) || typeof enabled !== 'boolean')) {
      return { status: 400, body: { ok: false, error: 'nativeResumeByRuntime must map registered runtimes to booleans' } };
    }
    patch.nativeResumeByRuntime = value as Record<string, boolean>;
  }

  if (body.nativeForkByRuntime !== undefined) {
    const value = body.nativeForkByRuntime;
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.entries(value).some(([id, enabled]) => !getRuntime(id) || typeof enabled !== 'boolean')) {
      return { status: 400, body: { ok: false, error: 'nativeForkByRuntime must map registered runtimes to booleans' } };
    }
    patch.nativeForkByRuntime = value as Record<string, boolean>;
  }

  if (body.workflowsByRuntime !== undefined) {
    const value = body.workflowsByRuntime;
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || Object.entries(value).some(([id, enabled]) => !getRuntime(id) || typeof enabled !== 'boolean')) {
      return { status: 400, body: { ok: false, error: 'workflowsByRuntime must map registered runtimes to booleans' } };
    }
    patch.workflowsByRuntime = value as Record<string, boolean>;
  }

  if (body.runtime !== undefined) {
    if (typeof body.runtime !== "string" || !body.runtime.trim()) {
      return { status: 400, body: { ok: false, error: "Invalid runtime" } };
    }
    if (!getRuntime(body.runtime)) {
      return { status: 400, body: { ok: false, error: `Unknown runtime: ${body.runtime}` } };
    }
    patch.runtime = body.runtime;
  }
  if (body.provider !== undefined) {
    if (typeof body.provider !== "string" || !body.provider.trim()) {
      return { status: 400, body: { ok: false, error: "Invalid provider" } };
    }
    patch.provider = body.provider.trim();
  }
  if (body.webSearchProvider !== undefined) {
    if (!isWebSearchFeatureEnabled()) {
      return { status: 404, body: { ok: false, error: "web_search_disabled" } };
    }
    const value = body.webSearchProvider;
    if (value !== null && !isWebSearchProviderId(value)) {
      return { status: 400, body: { ok: false, error: "Unknown web search provider" } };
    }
    patch.webSearchProvider = value;
  }
  if (body.model !== undefined) {
    if (typeof body.model !== "string" || !body.model.trim()) {
      return { status: 400, body: { ok: false, error: "Invalid model" } };
    }
    modelToSet = body.model.trim();
  }
  let reasoningToSet: AgentReasoning | undefined;
  if (body.reasoning !== undefined) {
    if (!isReasoningLevel(body.reasoning)) {
      return { status: 400, body: {
        ok: false,
        error: `Invalid reasoning level. Expected one of: ${REASONING_LEVELS.join(", ")}`,
      } };
    }
    reasoningToSet = body.reasoning;
  }
  const runtimeForModel = getRuntime(patch.runtime ?? cfg.runtime);
  const effectiveRuntime = patch.runtime ?? cfg.runtime;

  // When switching runtime and no explicit provider was sent, auto-resolve
  // the best provider for that runtime (based on key availability).
  if (patch.runtime && !patch.provider) {
    const resolved = resolveProvider(patch.runtime, userId);
    patch.provider = resolved;
  }

  // When the user explicitly selects a provider, record it per-runtime
  // so switching back to this runtime later restores their choice. Only
  // provider runtimes (Pi) have this concept; recording the resolved
  // fallback for kiro/claude would just pollute the map.
  if (patch.provider && runtimeForModel?.capabilities.providerModels) {
    patch.providerByRuntime = { [effectiveRuntime]: patch.provider };
  }

  const providerForModel = patch.provider ?? resolveProvider(effectiveRuntime, userId);
  const providerInfo = runtimeForModel?.capabilities.providerModels
    ? getProviderInfo(providerForModel)
    : undefined;
  if (providerInfo && providerHasNoChatModels(providerInfo.id)) {
    return { status: 400, body: { ok: false, error: `${providerInfo.name} has no chat models` } };
  }
  if (providerInfo?.modelLocked) {
    if (modelToSet !== undefined && modelToSet !== providerInfo.defaultModel) {
      return { status: 400, body: {
        ok: false,
        error: `Provider model is locked to ${providerInfo.defaultModel}`,
      } };
    }
    if (patch.provider !== undefined && modelToSet === undefined) {
      modelToSet = providerInfo.defaultModel;
    }
  }
  if (providerInfo && patch.provider !== undefined && modelToSet === undefined
    && patch.provider !== resolveProvider(effectiveRuntime, userId)) {
    modelToSet = providerInfo.id === OPENAI_COMPATIBLE_PROVIDER_ID
      ? readCustomPiEndpoint(userId)?.modelId ?? '' : selectDefaultModelId(providerInfo);
  }
  // Check only the id the client sent; the defaults filled in above come
  // from the provider. An id from another runtime's catalog would otherwise
  // be passed to this runtime on every new conversation.
  const requestedModel = body.model !== undefined ? modelToSet : undefined;
  if (requestedModel !== undefined && runtimeForModel?.capabilities.models) {
    const scopedProvider = runtimeForModel.capabilities.providerModels ? providerForModel : undefined;
    try {
      if (scopedProvider !== OPENAI_COMPATIBLE_PROVIDER_ID && !await isModelListed(runtimeForModel, requestedModel, scopedProvider)) {
        return { status: 400, body: { ok: false, error: `This model is not available for ${runtimeForModel.label}.` } };
      }
    } catch {
      return { status: 503, body: { ok: false, error: 'Unable to verify the model. Please retry.' } };
    }
  }
  if (reasoningToSet !== undefined && runtimeForModel) {
    try {
      const options = await getModelReasoningOptions(runtimeForModel, modelToSet ?? resolveModel(effectiveRuntime, userId), providerForModel, reasoningToSet);
      if (!options.levels.includes(reasoningToSet)) {
        return { status: 400, body: { ok: false, error: 'This model does not support the selected thinking effort' } };
      }
    } catch {
      return { status: 503, body: { ok: false, error: 'Unable to verify model capabilities. Please retry.' } };
    }
  }
  updateAgentConfig(patch, userId);
  // Store under the runtime that was validated above. Re-reading the active
  // runtime here would pick up a switch made by another request while the
  // catalog checks were awaited.
  if (modelToSet !== undefined) {
    updateAgentModelForRuntime(effectiveRuntime, modelToSet, userId);
  }
  if (reasoningToSet !== undefined) {
    updateAgentReasoningForRuntime(effectiveRuntime, reasoningToSet, userId);
  }
  if (patch.runtime && patch.runtime !== cfg.runtime) notifyChatSettingChanged('runtime', userId);
  return { status: 200, body: { ok: true } };
}
