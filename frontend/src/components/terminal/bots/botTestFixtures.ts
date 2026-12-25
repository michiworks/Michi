import type { AgentCapabilities, AgentStatus, RuntimeCatalogResponse } from 'michi-shared';

/** The runtimes a Bot's model row offers, for this folder's tests. */
const CAPABILITIES: AgentCapabilities = {
  modes: true, permissions: true, models: true, providerModels: true, reasoning: true,
  supportedReasoningLevels: ['low', 'medium', 'high'], apiKeys: false, warmSessions: false,
  saveContext: false, spawnBranches: false, nativeResume: false,
};

export const BOT_AGENT_STATUS: AgentStatus = {
  runtime: 'claude', label: 'Claude', model: 'opus-5.5', capabilities: CAPABILITIES, hasRequiredKey: true,
  availableRuntimes: ['claude', 'codex', 'pi'].map((id) => ({ id, label: id === 'claude' ? 'Claude' : id === 'codex' ? 'Codex' : 'Pi', available: true })),
  modelByRuntime: { claude: 'opus-5.5', codex: 'gpt-6.1-sol' },
  providerByRuntime: { codex: 'openai' },
};

/** Distinct catalogs make a stale runtime or provider model visible in tests. */
export function botCatalog(runtime?: string | null, provider?: string | null): RuntimeCatalogResponse {
  const levels = CAPABILITIES.supportedReasoningLevels;
  const models = runtime === 'claude'
    ? [
      { id: 'opus-5.5', label: 'Opus 5.5', isDefault: true, supportsReasoning: true, supportedReasoningLevels: levels },
      { id: 'haiku', label: 'Haiku', supportsReasoning: false },
    ]
    : runtime === 'codex'
      ? [{ id: 'gpt-6.1-sol', label: 'GPT 6.1 Sol', isDefault: true, supportsReasoning: true, supportedReasoningLevels: levels }]
      : [
        { id: `${provider ?? 'pi'}-first`, label: 'First model', supportsReasoning: false },
        { id: `${provider ?? 'pi'}-default`, label: 'Default model', isDefault: true, supportsReasoning: true, supportedReasoningLevels: levels },
      ];
  return { models, capabilities: CAPABILITIES, providers: [
    { id: 'openai', label: 'OpenAI', keyLabel: 'API key', envVars: [], defaultModel: 'openai-default', supportsReasoning: true, hasKey: true },
    { id: 'anthropic', label: 'Anthropic', keyLabel: 'API key', envVars: [], defaultModel: 'anthropic-default', supportsReasoning: true, hasKey: true },
  ] };
}
