import { CAPABILITY_KEYS } from './harness';
import type { CapabilityAvailability, CapabilityDescriptor, EventConfidence } from './harness';
import { isReasoningLevel, sanitizeReasoningLevels } from './reasoning';
import type { ModelReasoningCapabilities, RuntimeReasoning } from './reasoning';

/** Serializable public Runtime API DTOs. Runtime sessions and SDK objects stay backend-owned. */
export type RuntimeId = string;
export type AgentReasoning = RuntimeReasoning;

export interface AgentCapabilities {
  modes: boolean;
  permissions: boolean;
  models: boolean;
  providerModels: boolean;
  reasoning: boolean;
  supportedReasoningLevels: RuntimeReasoning[];
  apiKeys: boolean;
  warmSessions: boolean;
  /**
   * The adapter can offer the host's save_artifact and update_artifact tools.
   * A session gets each one only when the host's AgentToolBridge implements
   * its method (saveContext, updateContext); this flag does not check that.
   */
  saveContext: boolean;
  /**
   * The adapter can offer the host's spawn_branches tool. A session gets it
   * only when the host's AgentToolBridge implements spawnBranches; this flag
   * does not check that.
   */
  spawnBranches: boolean;
  /** Restores meaningful agent-side state rather than replaying the transcript. */
  nativeResume: boolean;
  nativeResumeSettings?: readonly ('model' | 'reasoning')[];
  /**
   * A chat can turn on Ultracode: standing multi-agent orchestration, where
   * the agent runs a workflow for every substantive task (Claude Code). Each
   * session reports whether it took effect (AgentSessionState.ultracode).
   */
  ultracode?: boolean;
  /**
   * The runtime can run a step of a workflow plan (plan v2): the host can
   * hold its read-only lanes to reading. Absent means true; Crew,
   * Antigravity and a Kiro without a guarded agent report false.
   */
  workflowLane?: boolean;
  /**
   * How a workflow step on this runtime hands back a value that matches a
   * JSON schema: 'native', the runtime's own structured output, which a
   * headless session takes as RuntimeSessionBootstrapOptions.outputSchema
   * and reports on turn_end (Claude's outputFormat, Codex's outputSchema);
   * 'tool', the host's submit_result tool. Absent: not verified, and the
   * host refuses those steps.
   */
  structuredOutput?: 'native' | 'tool';
}

export const OPENAI_COMPATIBLE_PROVIDER_ID = 'openai-compatible';

export interface CustomPiEndpointInput {
  baseUrl: string;
  modelId: string;
  /** Omit to retain the credential bound to this URL. Null clears it. */
  apiKey?: string | null;
}

export interface AgentProviderInfo extends ModelReasoningCapabilities {
  id: string;
  label: string;
  keyLabel: string;
  envVars: string[];
  defaultModel: string;
  keyUrl?: string;
  supportsReasoning: boolean;
  hasKey?: boolean;
  requiresUserKey?: boolean;
  modelLocked?: boolean;
  /** False when this catalog lists the provider but it has no chat models. */
  hasChatModels?: boolean;
  /** Catalogs carry only the marker. The caller's status includes the settings. */
  customEndpoint?: { baseUrl?: string; urlEditable?: boolean; keyFromEnv?: boolean };
}

/**
 * The value a runtime option field of each wire kind keeps: any string, any
 * boolean, only `true` / only `false` (the other value is the default and
 * stays off the wire), or a reasoning level.
 */
export interface RuntimeOptionFieldKinds { string: string; boolean: boolean; true: true; false: false; reasoning: RuntimeReasoning }

/**
 * AgentRuntimeOption's optional scalar fields and their wire kind. The option
 * type, the status parser and shared/test/runtimeOptionFields.test.ts all read
 * this table: a new per-runtime field is one entry here plus the Backend's
 * value (backend/src/routes/agent.ts).
 */
export const RUNTIME_OPTION_FIELDS = {
  unavailableReason: 'string',
  requiresApiKey: 'boolean',
  /** Chats on this runtime offer Approve for me (Ask plus the runtime's trust classifier). */
  approveForMe: 'true',
  /** This runtime lists session modes (the default runtime's `capabilities.modes`, per runtime). */
  modes: 'boolean',
  /** This runtime has no compact command at all (neither its static nor its live descriptor offers one); the / menu leaves /compact out. */
  compactCommand: 'false',
  /**
   * The provider, model and effort status reports once this runtime is the
   * default (Backend resolveProvider, resolveModel, resolveReasoning), so a
   * client switching to it shows them before status does.
   */
  defaultProvider: 'string',
  defaultModel: 'string',
  defaultReasoning: 'reasoning',
} as const satisfies Record<string, keyof RuntimeOptionFieldKinds>;

export type RuntimeOptionFields = {
  -readonly [K in keyof typeof RUNTIME_OPTION_FIELDS]?: RuntimeOptionFieldKinds[(typeof RUNTIME_OPTION_FIELDS)[K]];
};

export interface AgentRuntimeOption extends RuntimeOptionFields {
  id: RuntimeId;
  label: string;
  available: boolean;
  /** This runtime's own harness descriptor: a pane on it decides steer vs queue here, not from the default runtime's. */
  harness?: CapabilityDescriptor;
}

export interface AgentModelInfo extends ModelReasoningCapabilities {
  id: string;
  label?: string;
  description?: string;
  isDefault?: boolean;
  /** Speed tiers a chat can pick instead of the standard one (Codex: Ultrafast). Absent: none. */
  serviceTiers?: ModelServiceTier[];
}

/** A speed tier a model serves requests at besides its standard one (Codex `model/list`). */
export interface ModelServiceTier {
  id: string;
  name: string;
  description?: string;
}

/** A service tier id as runtimes name them (`ultrafast`); bounds what a chat can save. */
export function isServiceTierId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(value);
}

export interface WebSearchProviderInfo {
  id: string;
  label: string;
  keyLabel: string;
  keyUrl: string;
  description: string;
  hasKey: boolean;
}

export interface AgentStatus {
  runtime: RuntimeId;
  label: string;
  customAgentsEnabled?: boolean;
  capabilities: AgentCapabilities;
  availableRuntimes: AgentRuntimeOption[];
  provider?: string;
  providers?: AgentProviderInfo[];
  webSearchProvider?: string | null;
  webSearchProviders?: WebSearchProviderInfo[];
  providerByRuntime?: Record<string, string>;
  model?: string;
  modelByRuntime?: Record<string, string>;
  reasoning?: RuntimeReasoning;
  reasoningByRuntime?: Record<string, RuntimeReasoning>;
  /** Last speed choice, copied into new chats; null means standard. */
  defaultServiceTier?: string | null;
  nativeResumeByRuntime?: Record<string, boolean>;
  nativeForkByRuntime?: Record<string, boolean>;
  /** Opt-in runtime workflows (Kiro CLI). */
  workflowsByRuntime?: Record<string, boolean>;
  /** Runtimes whose workflow feature can be enabled. */
  workflowRuntimes?: string[];
  hasRequiredKey: boolean;
  capabilityDescriptor?: CapabilityDescriptor;
}

export interface AgentModelsResponse {
  models: AgentModelInfo[];
  sanitizedModel: string | null;
}

export interface RuntimeCatalogResponse {
  providers: AgentProviderInfo[];
  models: AgentModelInfo[];
  capabilities: AgentCapabilities | null;
}

export interface AgentOptionsPatch {
  nativeResumeByRuntime?: Record<string, boolean>;
  nativeForkByRuntime?: Record<string, boolean>;
  workflowsByRuntime?: Record<string, boolean>;
  runtime?: RuntimeId;
  provider?: string;
  webSearchProvider?: string | null;
  model?: string;
  reasoning?: RuntimeReasoning;
  /** Reject a save when the selected active runtime changed in the meantime. */
  expectedRuntime?: RuntimeId;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function optional<K extends string, T>(key: K, value: unknown, guard: (value: unknown) => value is T): Partial<Record<K, T>> {
  return (guard(value) ? { [key]: value } : {}) as Partial<Record<K, T>>;
}
const string = (value: unknown): value is string => typeof value === 'string';
const boolean = (value: unknown): value is boolean => typeof value === 'boolean';
function map<T>(value: unknown, guard: (value: unknown) => value is T): Record<string, T> | undefined {
  const raw = object(value);
  return raw ? Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, T] => guard(entry[1]))) : undefined;
}
function entries<T>(value: unknown, normalize: (value: unknown) => T | undefined): T[] {
  return Array.isArray(value) ? value.flatMap((item) => { const out = normalize(item); return out === undefined ? [] : [out]; }) : [];
}

/** Missing legacy capabilities stay disabled; no provider support is inferred from an ID. */
export function normalizeAgentCapabilities(value: unknown): AgentCapabilities | null {
  const raw = object(value);
  // An empty/malformed object is not an unavailable runtime: keep it unknown
  // so callers can retry a catalog that is still warming up.
  if (!raw || !['modes', 'permissions', 'models', 'providerModels', 'reasoning', 'apiKeys', 'warmSessions', 'saveContext', 'spawnBranches', 'nativeResume'].some((key) => boolean(raw[key]))) return null;
  return {
    modes: raw.modes === true, permissions: raw.permissions === true,
    models: raw.models === true, providerModels: raw.providerModels === true,
    reasoning: raw.reasoning === true,
    supportedReasoningLevels: sanitizeReasoningLevels(raw.supportedReasoningLevels) ?? [],
    apiKeys: raw.apiKeys === true, warmSessions: raw.warmSessions === true,
    saveContext: raw.saveContext === true, spawnBranches: raw.spawnBranches === true,
    nativeResume: raw.nativeResume === true,
    ...(Array.isArray(raw.nativeResumeSettings) ? { nativeResumeSettings: [...new Set(raw.nativeResumeSettings.filter((setting): setting is 'model' | 'reasoning' => setting === 'model' || setting === 'reasoning'))] } : {}),
    ...(raw.ultracode === true ? { ultracode: true } : {}),
    ...(raw.workflowLane === false ? { workflowLane: false } : {}),
  };
}

function reasoning(value: Record<string, unknown>): ModelReasoningCapabilities {
  return {
    ...optional('supportsReasoning', value.supportsReasoning, boolean),
    ...(Array.isArray(value.supportedReasoningLevels) ? { supportedReasoningLevels: sanitizeReasoningLevels(value.supportedReasoningLevels) } : {}),
    ...optional('defaultReasoning', value.defaultReasoning, isReasoningLevel),
  };
}

function serviceTiers(value: unknown): { serviceTiers?: ModelServiceTier[] } {
  if (!Array.isArray(value)) return {};
  const tiers = value.flatMap((entry) => {
    const raw = object(entry);
    return raw && isServiceTierId(raw.id) && string(raw.name) && raw.name
      ? [{ id: raw.id, name: raw.name, ...optional('description', raw.description, string) }] : [];
  });
  return tiers.length ? { serviceTiers: tiers } : {};
}

export function normalizeAgentModel(value: unknown): AgentModelInfo | undefined {
  const raw = object(value);
  if (!raw || !string(raw.id) || !raw.id) return undefined;
  return { id: raw.id, ...reasoning(raw), ...optional('label', raw.label, string), ...optional('description', raw.description, string), ...optional('isDefault', raw.isDefault, boolean), ...serviceTiers(raw.serviceTiers) };
}

function provider(value: unknown): AgentProviderInfo | undefined {
  const raw = object(value);
  if (!raw || !string(raw.id) || !raw.id || !string(raw.label)) return undefined;
  const endpoint = object(raw.customEndpoint);
  return {
    id: raw.id, label: raw.label, keyLabel: string(raw.keyLabel) ? raw.keyLabel : '',
    envVars: entries(raw.envVars, (item) => string(item) ? item : undefined),
    defaultModel: string(raw.defaultModel) ? raw.defaultModel : '',
    ...reasoning(raw), supportsReasoning: raw.supportsReasoning === true,
    ...optional('keyUrl', raw.keyUrl, string), ...optional('hasKey', raw.hasKey, boolean),
    ...optional('requiresUserKey', raw.requiresUserKey, boolean), ...optional('modelLocked', raw.modelLocked, boolean),
    ...optional('hasChatModels', raw.hasChatModels, boolean),
    ...(endpoint ? { customEndpoint: {
      ...optional('baseUrl', endpoint.baseUrl, string), ...optional('urlEditable', endpoint.urlEditable, boolean),
      ...optional('keyFromEnv', endpoint.keyFromEnv, boolean),
    } } : {}),
  };
}

const runtimeOptionFieldGuards: { [K in keyof RuntimeOptionFieldKinds]: (value: unknown) => value is RuntimeOptionFieldKinds[K] } = {
  string, boolean,
  true: (value): value is true => value === true,
  false: (value): value is false => value === false,
  reasoning: isReasoningLevel,
};

function runtime(value: unknown): AgentRuntimeOption | undefined {
  const raw = object(value);
  if (!raw || !string(raw.id) || !raw.id || !string(raw.label)) return undefined;
  // A malformed harness is dropped: consumers read an absent one as "queue".
  const harness = descriptor(raw.harness);
  // Each table field is kept when its value has the field's kind; the guard per kind types it.
  const fields: Record<string, unknown> = {};
  for (const [key, kind] of Object.entries(RUNTIME_OPTION_FIELDS)) {
    if (runtimeOptionFieldGuards[kind](raw[key])) fields[key] = raw[key];
  }
  return { id: raw.id, label: raw.label, available: raw.available === true, ...(fields as RuntimeOptionFields), ...(harness ? { harness } : {}) };
}

function webSearchProvider(value: unknown): WebSearchProviderInfo | undefined {
  const raw = object(value);
  if (!raw || !string(raw.id) || !raw.id || !string(raw.label)) return undefined;
  return { id: raw.id, label: raw.label, keyLabel: string(raw.keyLabel) ? raw.keyLabel : '', keyUrl: string(raw.keyUrl) ? raw.keyUrl : '', description: string(raw.description) ? raw.description : '', hasKey: raw.hasKey === true };
}

// Records make the parser vocabulary exhaustive when the shared unions grow.
const availabilityValues: Record<CapabilityAvailability, true> = {
  native: true, native_unwired: true, michi_simulated: true, inferred: true, invisible: true, experimental: true,
};
const confidenceValues: Record<EventConfidence, true> = {
  native: true, projected: true, unknown: true, unverifiable: true,
};
function knownKey<K extends string>(values: Record<K, unknown>, value: unknown): value is K {
  return string(value) && Object.prototype.hasOwnProperty.call(values, value);
}

function descriptor(value: unknown): CapabilityDescriptor | undefined {
  const raw = object(value);
  if (!raw) return undefined;
  const out = {} as CapabilityDescriptor;
  for (const key of CAPABILITY_KEYS) {
    const slot = object(raw[key]);
    if (!slot || !knownKey(availabilityValues, slot.availability) || !knownKey(confidenceValues, slot.confidence)) return undefined;
    out[key] = { availability: slot.availability, confidence: slot.confidence, ...optional('notes', slot.notes, string) };
  }
  return out;
}

/** Accepts old gateways at one boundary; consumers receive the current DTO. */
export function normalizeAgentStatus(value: unknown): AgentStatus {
  const raw = object(value);
  const capabilities = normalizeAgentCapabilities(raw?.capabilities);
  if (!raw || !string(raw.runtime) || !string(raw.label) || !capabilities) throw new Error('Invalid agent status response');
  const capabilityDescriptor = descriptor(raw.capabilityDescriptor);
  return {
    runtime: raw.runtime, label: raw.label, capabilities,
    availableRuntimes: entries(raw.availableRuntimes, runtime), hasRequiredKey: raw.hasRequiredKey === true,
    ...optional('customAgentsEnabled', raw.customAgentsEnabled, boolean),
    ...optional('provider', raw.provider, string), ...optional('model', raw.model, string),
    ...optional('reasoning', raw.reasoning, isReasoningLevel),
    ...(raw.webSearchProvider === null || string(raw.webSearchProvider) ? { webSearchProvider: raw.webSearchProvider } : {}),
    ...(Array.isArray(raw.providers) ? { providers: entries(raw.providers, provider) } : {}),
    ...(Array.isArray(raw.webSearchProviders) ? { webSearchProviders: entries(raw.webSearchProviders, webSearchProvider) } : {}),
    ...(object(raw.providerByRuntime) ? { providerByRuntime: map(raw.providerByRuntime, string) } : {}),
    ...(object(raw.modelByRuntime) ? { modelByRuntime: map(raw.modelByRuntime, string) } : {}),
    ...(object(raw.reasoningByRuntime) ? { reasoningByRuntime: map(raw.reasoningByRuntime, isReasoningLevel) } : {}),
    ...(raw.defaultServiceTier === null || isServiceTierId(raw.defaultServiceTier) ? { defaultServiceTier: raw.defaultServiceTier } : {}),
    ...(object(raw.nativeResumeByRuntime) ? { nativeResumeByRuntime: map(raw.nativeResumeByRuntime, boolean) } : {}),
    ...(object(raw.nativeForkByRuntime) ? { nativeForkByRuntime: map(raw.nativeForkByRuntime, boolean) } : {}),
    ...(object(raw.workflowsByRuntime) ? { workflowsByRuntime: map(raw.workflowsByRuntime, boolean) } : {}),
    ...(Array.isArray(raw.workflowRuntimes) ? { workflowRuntimes: raw.workflowRuntimes.filter(string) } : {}),
    ...(capabilityDescriptor ? { capabilityDescriptor } : {}),
  };
}

export function normalizeAgentModels(value: unknown): AgentModelsResponse {
  const raw = object(value);
  return { models: entries(raw?.models, normalizeAgentModel), sanitizedModel: string(raw?.sanitizedModel) ? raw.sanitizedModel : null };
}

export function normalizeRuntimeCatalog(value: unknown): RuntimeCatalogResponse {
  const raw = object(value);
  return { providers: entries(raw?.providers, provider), models: entries(raw?.models, normalizeAgentModel), capabilities: normalizeAgentCapabilities(raw?.capabilities) };
}
