import { applyAgentOptions } from '../services/agentOptions';
import { Router, Request, Response, NextFunction } from "express";
import { crewRoutes } from "./crew";
import {
  getAgentConfig,
  updateAgentModelForRuntime,
  saveSelectedPiEndpoint,
  resolveModel,
  resolveReasoning,
  resolveProvider,
} from "../services/agentConfig";
import {
  getProviderApiKey,
  storeProviderApiKey,
  listProviderKeyPresence,
} from "../services/secrets";
import { listUserProviderKeys } from "../services/userKeys";
import { listRuntimes, getRuntime } from "../agents/registry";
import { staticRuntimeDescriptor } from "../agents/runtimeStaticDescriptors";
import { descriptorOf } from "michi-runtime/internal/core/descriptors";
import { hasProviders } from "../agents/types";
import { providerRequiresUserKey } from "../agents/pi/piProviders";
import { evaluateProviderReadiness } from "../services/providerReadiness";
import {
  hasBedrockCredentials,
  getBedrockConfigSanitized,
  saveBedrockConfig,
  clearBedrockConfig,
} from "../services/bedrockCredentials";
import { isOwnerScopedAccess, requestOwnerUserId } from "../services/accessPolicy";
import { isAdminRequest, requireAdmin } from "./middleware/admin";
import { requireRequestAccess } from './middleware/sessionAccess';
import { OPENAI_COMPATIBLE_PROVIDER_ID } from 'michi-shared';
import { readCustomPiEndpoint } from '../services/customPiEndpoint';
import { isWebSearchFeatureEnabled, isWebSearchProviderId } from "../services/searchProviders";
import {
  clearWebSearchApiKey,
  getWebSearchProviderStatuses,
  setWebSearchApiKey,
} from "../services/webSearch";
import type { AgentRuntime, AgentStatus, AgentRuntimeOption, RuntimeAvailability, ModelInfo } from "../agents/types";

import type { RuntimeCatalogCache } from "../agents/runtimeModelCache";
import type { CustomAgentsFeatureControl } from '../services/customAgentsFeatureGate';
import { resolveDefaultChatServiceTier } from '../services/chatServiceTier';


export interface AgentRouteOptions {
  catalogCache?: RuntimeCatalogCache;
  customAgentsEnabled?: boolean;
  customAgents?: CustomAgentsFeatureControl;
}

/**
 * A status runtime entry with every AgentRuntimeOption field named, undefined
 * for one res.json leaves off the wire. The option's scalar fields come from
 * the shared RUNTIME_OPTION_FIELDS table, so a field the table lacks does not
 * compile here, and a table field without a value here does not either.
 */
type RuntimeOptionEntry = { [K in keyof Required<AgentRuntimeOption>]: AgentRuntimeOption[K] };

/** Runtimes whose workflow feature needs an opt-in, as their descriptors say (Kiro CLI on the V3 engine). */
function workflowCapableRuntimes(): string[] {
  return listRuntimes()
    .filter((runtime) => descriptorOf(runtime).topology.workflowsRequireOptIn === true)
    .map((runtime) => runtime.id);
}

/**
 * Decide whether the persisted model id needs replacing given the runtime's
 * current catalog. Returns null when it is valid (or the catalog is empty).
 * An id the catalog does not list is first mapped through the runtime's
 * canonicalizer, so a legacy alias keeps the same model instead of being
 * reset to the catalog default.
 */
export function chooseSanitizedModel(
  models: readonly ModelInfo[],
  persisted: string | null | undefined,
  canonicalize?: (modelId: string) => string,
): string | null {
  const ids = models.map((m) => m.id);
  if (ids.length === 0) return null;
  if (persisted && ids.includes(persisted)) return null;
  const canonical = persisted ? canonicalize?.(persisted) : undefined;
  if (canonical && ids.includes(canonical)) return canonical;
  return models.find((m) => m.isDefault)?.id ?? ids[0];
}

/** Refresh dynamic runtimes before answering; provider catalogs still use their own scope. */
async function listRuntimeModels(runtime: AgentRuntime, provider: string | undefined, refresh: boolean, ownerUserId?: string): Promise<ModelInfo[]> {
  if (refresh && runtime.refreshModels) {
    const models = await runtime.refreshModels();
    if (!runtime.capabilities.providerModels) return models;
  }
  return runtime.listModels ? runtime.listModels({ provider, ...(ownerUserId && { ownerUserId }) }) : [];
}

/** Bedrock credentials are shared by every account: in cloud mode only an admin manages them. */
function requireOperatorInCloud(req: Request, res: Response, next: NextFunction): void {
  if (!isOwnerScopedAccess()) { next(); return; }
  requireAdmin(req, res, next);
}

export function setupAgentRoutes(opts?: AgentRouteOptions): Router {
  const catalogCache = opts?.catalogCache ?? null;
  const isCustomAgentsEnabled = () => opts?.customAgents?.isEnabled() ?? opts?.customAgentsEnabled ?? false;
  const router = Router();
  router.use(crewRoutes());

  // Custom Agents has no toggle route on purpose: the feature is switched on
  // only by the backend's environment (see customAgentsFeatureGate). Status
  // just reports it so clients know which optional routes exist.
  router.get("/agent/status", requireRequestAccess, async (_req: Request, res: Response) => {
    const userId = (_req as any).user?.id as string | undefined;
    const cfg = getAgentConfig(userId);
    const webSearchFeatureEnabled = isWebSearchFeatureEnabled();
    const webSearchStatus = webSearchFeatureEnabled
      ? {
          webSearchProvider: cfg.webSearchProvider,
          webSearchProviders: getWebSearchProviderStatuses(userId),
        }
      : {};
    const active = getRuntime(cfg.runtime);
    const all = listRuntimes();
    // `available` used to be a hardcoded `true`, which made every "unavailable"
    // branch in FirstRunSetup dead code and told users with no kiro-cli /
    // claude / codex installed that all four runtimes were ready. Runtimes now
    // report a real local probe; those without one (Pi needs no binary) stay
    // available and surface readiness through the provider/key path instead.
    const availableRuntimes: AgentRuntimeOption[] = all.map((r) => {
      let availability: RuntimeAvailability = { available: true };
      try {
        availability = r.checkAvailability?.() ?? availability;
      } catch (err) {
        // A probe must never take down the status endpoint.
        availability = { available: true };
        console.warn(`[agent/status] ${r.id} availability probe failed:`, (err as Error).message);
      }
      // Each runtime's own harness and modes: a pane decides steer and the mode
      // chip from its runtime, not the default's. The live instance answers, since
      // Kiro v3's getter recomputes its negotiated steer. A failing getter leaves
      // both out, which clients read as "queue, no chip".
      // `compactCommand: false` needs both descriptors to hide the compact slot: Kiro v3's
      // live slot is invisible until a client connects, which must not hide /compact.
      let live: { harness: ReturnType<typeof descriptorOf>["harness"]; noCompact: boolean } | undefined;
      try {
        const descriptor = descriptorOf(r);
        const noCompact = staticRuntimeDescriptor(r.id).harness.compact.availability === "invisible"
          && descriptor.harness.compact.availability === "invisible";
        live = { harness: descriptor.harness, noCompact };
      } catch (err) {
        console.warn(`[agent/status] ${r.id} descriptor read failed:`, (err as Error).message);
      }
      const option: RuntimeOptionEntry = {
        id: r.id,
        label: r.label,
        available: availability.available,
        unavailableReason: availability.available ? undefined : availability.detail,
        requiresApiKey: r.capabilities.apiKeys === true,
        approveForMe: r.approveForMe === true ? true : undefined,
        harness: live?.harness,
        modes: live ? r.capabilities.modes === true : undefined,
        compactCommand: live?.noCompact ? false : undefined,
        // What status reports once this runtime is the default: a switch to
        // it shows these at once, not a guess that changes when status lands.
        defaultProvider: resolveProvider(r.id, userId),
        defaultModel: resolveModel(r.id, userId),
        defaultReasoning: resolveReasoning(r.id, userId),
      };
      return option;
    });

    if (!active) {
      // No selection yet, or a configured runtime is absent. Keep the catalog available for setup.
      const status: AgentStatus = {
        runtime: cfg.runtime,
        label: cfg.runtime || 'Choose a runtime',
        customAgentsEnabled: isCustomAgentsEnabled(),
        capabilities: {
          modes: false, permissions: false, models: false, providerModels: false, reasoning: false, supportedReasoningLevels: [],
          apiKeys: false, warmSessions: false, saveContext: false, spawnBranches: false, nativeResume: false,
        },
        // MICHI_ENABLED_RUNTIMES may exclude the configured runtime: describe it without an instance.
        capabilityDescriptor: staticRuntimeDescriptor(cfg.runtime).harness,
        availableRuntimes,
        provider: resolveProvider(cfg.runtime, userId),
        ...webSearchStatus,
        providerByRuntime: cfg.providerByRuntime,
        model: resolveModel(cfg.runtime, userId),
        modelByRuntime: cfg.modelByRuntime,
        reasoning: resolveReasoning(cfg.runtime, userId),
        reasoningByRuntime: cfg.reasoningByRuntime,
        defaultServiceTier: resolveDefaultChatServiceTier(userId),
        nativeResumeByRuntime: cfg.nativeResumeByRuntime ?? {},
        nativeForkByRuntime: cfg.nativeForkByRuntime ?? {},
        workflowsByRuntime: cfg.workflowsByRuntime ?? {},
        workflowRuntimes: workflowCapableRuntimes(),
        hasRequiredKey: true,
      };
      res.json(status);
      return;
    }

    // Providers (only meaningful for runtimes that report apiKeys capability).
    let providers: AgentStatus["providers"] = undefined;
    let hasRequiredKey = true;
    const effectiveProvider = resolveProvider(cfg.runtime, userId);

    if (hasProviders(active)) {
      const list = await active.listProviders();
      const userId = (_req as any).user?.id as string | undefined;
      // BYOK: in cloud mode, "do I have a key for X?" is per-user, not
      // global. The desktop disk store still wins when no user is bound.
      const presence: Record<string, boolean> = userId
        ? Object.fromEntries(
            listUserProviderKeys(userId).map((r) => [r.provider, true]),
          )
        : listProviderKeyPresence(list.map((p) => p.id));
      if (list.some(p => p.customEndpoint)) {
        const endpoint = readCustomPiEndpoint(userId);
        presence[OPENAI_COMPATIBLE_PROVIDER_ID] = !!endpoint?.apiKey;
        providers = list.map(p => p.customEndpoint ? { ...p, defaultModel: endpoint?.modelId ?? '', customEndpoint: {
          baseUrl: endpoint?.baseUrl ?? '', urlEditable: !endpoint?.urlFromEnv && (!isOwnerScopedAccess() || isAdminRequest(_req)),
          keyFromEnv: !!endpoint?.keyFromEnv,
        } } : p);
      }
      const readiness = evaluateProviderReadiness(providers ?? list, {
        keyPresence: presence,
        resolveOperatorKey: (providerId) => getProviderApiKey(providerId, userId),
        hasAwsCredentials: hasBedrockCredentials(),
      });
      providers = readiness.providers;
      // hasRequiredKey gates the welcome modal. Provider selection can be
      // stale or point at an operator-managed provider that is temporarily
      // unavailable, while another provider already has usable credentials.
      // Treat Pi as configured when any currently-listed provider is usable;
      // ApiKeyGate separately checks whether the active provider needs a key.
      hasRequiredKey = readiness.hasRequiredKey;
    }

    const model = resolveModel(cfg.runtime, userId);
    // NOTE: We intentionally do NOT call active.listModels() here. The
    // /agent/models endpoint (below) handles sanitize-and-persist when an
    // invalid persisted model id is detected. Keeping this handler
    // listModels-free guarantees /agent/status responds within a few ms
    // even when warm() has not yet completed.

    const status: AgentStatus = {
      runtime: cfg.runtime,
      label: active.label,
      customAgentsEnabled: isCustomAgentsEnabled(),
      capabilities: active.capabilities,
      capabilityDescriptor: active.descriptor.harness,
      availableRuntimes,
      provider: effectiveProvider,
      providers,
      ...webSearchStatus,
      providerByRuntime: getAgentConfig(userId).providerByRuntime,
      model,
      modelByRuntime: getAgentConfig(userId).modelByRuntime,
      reasoning: resolveReasoning(cfg.runtime, userId),
      reasoningByRuntime: cfg.reasoningByRuntime,
      defaultServiceTier: resolveDefaultChatServiceTier(userId),
      nativeResumeByRuntime: cfg.nativeResumeByRuntime ?? {},
      nativeForkByRuntime: cfg.nativeForkByRuntime ?? {},
      workflowsByRuntime: cfg.workflowsByRuntime ?? {},
      workflowRuntimes: workflowCapableRuntimes(),
      hasRequiredKey,
    };
    res.json(status);
  });

  router.post("/agent/options", requireRequestAccess, async (req: Request, res: Response) => {
    const result = await applyAgentOptions(req.body ?? {}, req.user?.id);
    res.status(result.status).json(result.body);
  });

  // Runtime-scoped catalog for the Agent editor and per-node composer pickers:
  // providers, models, and capabilities for ANY registered runtime, independent
  // of the currently active chat runtime. Cache-first with background revalidate.
  router.get("/agent/runtime-catalog", requireRequestAccess, async (req: Request, res: Response) => {
    const runtimeId = typeof req.query.runtime === "string" ? req.query.runtime.trim() : "";
    const runtime = runtimeId ? getRuntime(runtimeId) : null;
    if (!runtime) {
      res.json({ providers: [], models: [], capabilities: null });
      return;
    }
    const provider = runtime.capabilities.providerModels
      ? typeof req.query.provider === "string" ? req.query.provider : resolveProvider(runtimeId, req.user?.id)
      : undefined;
    const refresh = req.query.refresh === "1";
    const cache = provider === OPENAI_COMPATIBLE_PROVIDER_ID ? null : catalogCache;

    // Cache-first: return cached catalog immediately when available.
    const cached = refresh ? null : cache?.loadCatalog(runtimeId, provider);
    if (cached) {
      res.json({
        providers: cached.providers,
        models: cached.models,
        capabilities: runtime.capabilities,
      });
      // Background revalidate — fire-and-forget.
      void (async () => {
        try {
          const freshProviders = hasProviders(runtime) ? await runtime.listProviders() : [];
          const freshModels = await listRuntimeModels(runtime, provider, true);
          cache!.saveCatalog(runtimeId, { models: freshModels, providers: freshProviders }, provider);
        } catch { /* best effort */ }
      })();
      return;
    }

    // Cache miss: synchronous fetch, then cache.
    const providers = hasProviders(runtime) ? await runtime.listProviders() : [];
    const models = await listRuntimeModels(runtime, provider, refresh, req.user?.id);
    cache?.saveCatalog(runtimeId, { models, providers }, provider);
    res.json({ providers, models, capabilities: runtime.capabilities });
  });

  router.get("/agent/models", requireRequestAccess, async (req: Request, res: Response) => {
    const userId = req.user?.id as string | undefined;
    const cfg = getAgentConfig(userId);
    if (typeof req.query.expectedRuntime === "string" && req.query.expectedRuntime !== cfg.runtime) {
      res.status(409).json({ error: "Active runtime changed", code: "runtime_changed" });
      return;
    }
    const active = getRuntime(cfg.runtime);
    if (!active) {
      res.json({ models: [], sanitizedModel: null });
      return;
    }
    const effectiveProvider = active.capabilities.providerModels ? resolveProvider(cfg.runtime, userId) : undefined;
    // Only provider runtimes have provider-scoped catalogs. Clients send the
    // global provider for every runtime; for the others that value must not
    // switch off the sanitize step below.
    const provider = active.capabilities.providerModels && typeof req.query.provider === "string"
      ? req.query.provider
      : effectiveProvider;
    const models = await listRuntimeModels(active, provider, req.query.refresh === "1", userId);

    // Sanitize-and-persist: if the persisted model id is missing or not
    // present in the freshly-fetched list, fall back to the runtime's
    // first reported model and write it back so disk self-heals. Moved
    // here from /agent/status so /agent/status can stay sync-fast.
    let sanitizedModel: string | null = null;
    if (active.capabilities.models && provider === effectiveProvider && provider !== OPENAI_COMPATIBLE_PROVIDER_ID) {
      sanitizedModel = chooseSanitizedModel(
        models,
        resolveModel(cfg.runtime, userId),
        active.canonicalModelId?.bind(active),
      );
      if (sanitizedModel) updateAgentModelForRuntime(cfg.runtime, sanitizedModel, userId);
    }
    res.json({ models, sanitizedModel });
  });

  router.post('/agent/provider-endpoint', requireRequestAccess, (req, res) => {
    const owner = requestOwnerUserId(req);
    const cfg = getAgentConfig(owner);
    if (!getRuntime(cfg.runtime)?.capabilities.providerModels || resolveProvider(cfg.runtime, owner) !== OPENAI_COMPATIBLE_PROVIDER_ID) {
      res.status(409).json({ ok: false, error: 'Select OpenAI-compatible in New chats before saving.' });
      return;
    }
    try {
      if (isOwnerScopedAccess() && !isAdminRequest(req) && req.body?.baseUrl !== readCustomPiEndpoint(owner)?.baseUrl) {
        res.status(403).json({ ok: false, error: 'Only a cloud administrator can change the endpoint URL.' });
        return;
      }
      saveSelectedPiEndpoint(req.body ?? {}, cfg.runtime, owner);
      res.json({ ok: true });
    } catch (error) {
      res.status(400).json({ ok: false, error: (error as Error).message });
    }
  });

  router.post("/agent/provider-key", (req: Request, res: Response) => {
    const provider = typeof req.body?.provider === "string" ? req.body.provider.trim() : "";
    const key = typeof req.body?.key === "string" ? req.body.key.trim() : "";
    if (provider === OPENAI_COMPATIBLE_PROVIDER_ID) {
      res.status(400).json({ ok: false, error: 'Save the key with its Base URL in Settings.' });
      return;
    }
    if (!provider) {
      res.status(400).json({ ok: false, error: "Missing provider" });
      return;
    }
    if (!providerRequiresUserKey(provider)) {
      res.status(400).json({ ok: false, error: "Provider uses a built-in server key" });
      return;
    }
    if (!key) {
      res.status(400).json({ ok: false, error: "Empty key" });
      return;
    }
    // BYOK: cloud users get their own encrypted slot; desktop uses the disk store.
    storeProviderApiKey(provider, key, req.user?.id as string | undefined);
    res.json({ ok: true });
  });

  router.delete("/agent/provider-key/:provider", (req: Request<{ provider: string }>, res: Response) => {
    if (req.params.provider === OPENAI_COMPATIBLE_PROVIDER_ID) {
      res.status(400).json({ ok: false, error: 'Manage this endpoint in Settings.' });
      return;
    }
    if (!providerRequiresUserKey(req.params.provider)) {
      res.status(400).json({ ok: false, error: "Provider uses a built-in server key" });
      return;
    }
    storeProviderApiKey(req.params.provider, null, req.user?.id as string | undefined);
    res.json({ ok: true });
  });

  // Web-search credentials use their own namespace in the existing encrypted
  // key vault. They intentionally do not participate in Pi's model-provider
  // discovery or the model-key verification endpoint.
  router.post("/agent/search-key", (req: Request, res: Response) => {
    if (!isWebSearchFeatureEnabled()) {
      res.status(404).json({ ok: false, error: "web_search_disabled" });
      return;
    }
    const provider = req.body?.provider;
    const key = typeof req.body?.key === "string" ? req.body.key.trim() : "";
    if (!isWebSearchProviderId(provider)) {
      res.status(400).json({ ok: false, error: "Unknown web search provider" });
      return;
    }
    if (!key) {
      res.status(400).json({ ok: false, error: "Empty API key" });
      return;
    }
    try {
      setWebSearchApiKey(provider, key, req.user?.id as string | undefined);
      res.json({ ok: true });
    } catch (error) {
      res.status(400).json({ ok: false, error: error instanceof Error ? error.message : "Unable to save API key" });
    }
  });

  router.delete("/agent/search-key/:provider", (req: Request<{ provider: string }>, res: Response) => {
    if (!isWebSearchFeatureEnabled()) {
      res.status(404).json({ ok: false, error: "web_search_disabled" });
      return;
    }
    if (!isWebSearchProviderId(req.params.provider)) {
      res.status(400).json({ ok: false, error: "Unknown web search provider" });
      return;
    }
    clearWebSearchApiKey(req.params.provider, req.user?.id as string | undefined);
    res.json({ ok: true });
  });

  router.post("/agent/provider-key/verify", requireRequestAccess, async (req: Request, res: Response) => {
    const userId = req.user?.id as string | undefined;
    const cfg = getAgentConfig(userId);
    const active = getRuntime(cfg.runtime);
    if (!active || !hasProviders(active)) {
      res.status(400).json({ ok: false, error: "Active runtime does not support key verification" });
      return;
    }
    try {
      const result = await active.verifyProviderKey(req.body ?? {}, userId);
      res.json(result);
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  });

  // -----------------------------------------------------------------------
  // Bedrock credential configuration
  // -----------------------------------------------------------------------

  /** Sanitized Bedrock config — never returns actual secret values. */
  router.get("/agent/bedrock-config", requireOperatorInCloud, (_req: Request, res: Response) => {
    res.json(getBedrockConfigSanitized());
  });

  /**
   * Save Bedrock credential config to ~/.michi/config.json. In cloud mode
   * the refresh command is not accepted over HTTP; the one on disk is kept.
   */
  router.post("/agent/bedrock-config", requireOperatorInCloud, (req: Request, res: Response) => {
    const body = req.body;
    if (!body || typeof body !== "object") {
      res.status(400).json({ ok: false, error: "Missing request body" });
      return;
    }
    saveBedrockConfig(body, { keepAuthRefreshCommand: isOwnerScopedAccess() });
    res.json({ ok: true });
  });

  /** Clear Bedrock config from ~/.michi/config.json. */
  router.delete("/agent/bedrock-config", requireOperatorInCloud, (_req: Request, res: Response) => {
    clearBedrockConfig();
    res.json({ ok: true });
  });

  /**
   * Verify Bedrock connection using saved or supplied credentials.
   * Re-uses the existing verifyProviderKey flow for the amazon-bedrock provider.
   */
  router.post("/agent/bedrock-config/verify", requireOperatorInCloud, async (req: Request, res: Response) => {
    const cfg = getAgentConfig(req.user?.id as string | undefined);
    const active = getRuntime(cfg.runtime);
    if (!active || !hasProviders(active)) {
      res.status(400).json({ ok: false, error: "Active runtime does not support verification" });
      return;
    }
    try {
      const result = await active.verifyProviderKey({ provider: "amazon-bedrock" });
      res.json(result);
    } catch (err) {
      res.status(400).json({ ok: false, error: (err as Error).message });
    }
  });

  return router;
}
