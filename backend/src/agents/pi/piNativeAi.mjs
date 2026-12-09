import { builtinModels } from '@earendil-works/pi-ai/providers/all';
import { findEnvKeys, streamSimple as compatStreamSimple } from '@earendil-works/pi-ai/compat';
export * from '@earendil-works/pi-ai/compat';

// Built-in factories only. Their registry uses in-memory storage and needs no
// refresh, network access, or pi-coding-agent user directory.
const registry = builtinModels();
export const getModel = registry.getModel.bind(registry);
export const getModels = registry.getModels.bind(registry);

export function describeNativeProviders() {
  // findEnvKeys lists *configured* names. Supply a value for every name it
  // probes so the build records the SDK's ordered bindings, independent of
  // the builder's own environment. Only names enter the bundle.
  const configured = new Proxy({}, { get: () => 'configured' });
  return registry.getProviders().map(provider => {
    const chat = provider.getModels();
    return {
      id: provider.id,
      name: provider.name,
      apiKeyLabel: provider.auth.apiKey?.name ?? `${provider.name} access token`,
      envVars: findEnvKeys(provider.id, configured) ?? [],
      defaultModel: chat[0]?.id ?? '',
      supportsReasoning: chat.some(model => model.reasoning),
    };
  });
}

export function streamSimple(model, context, options) {
  const builtin = registry.getModel(model.provider, model.id);
  if (options?.apiKey && builtin?.api === model.api && builtin.baseUrl === model.baseUrl && registry.getProvider(model.provider)?.auth.apiKey) {
    // Provider-owned headers and endpoint config (e.g. Cloudflare account
    // IDs) are resolved by the SDK with this explicit Michi credential.
    return registry.streamSimple(model, context, options);
  }
  // The host supplies AWS options for Bedrock. Raw OAuth tokens and custom
  // descriptors also keep their existing compat API dispatch.
  return compatStreamSimple(model, context, options);
}
