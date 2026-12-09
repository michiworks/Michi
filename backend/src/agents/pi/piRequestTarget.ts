import { OPENAI_COMPATIBLE_PROVIDER_ID } from 'michi-shared';
import { readCustomPiEndpoint } from '../../services/customPiEndpoint';
import { getRuntimeDeps } from '../runtimeDeps';
import { explicitPiApiKey, getModelAttemptIds, providerUsesAwsCredentials } from './piProviders';

/** Pi's per-runtime provider memory survives a switch to another default runtime. */
export function configuredPiProvider(ownerUserId?: string): string {
  const { agentConfig } = getRuntimeDeps();
  return agentConfig.resolveProvider?.('pi', ownerUserId) ?? agentConfig.getAgentConfig(ownerUserId).provider;
}

/** Snapshot the request's endpoint and key before the SDK loads or a session resumes. */
export function resolvePiRequestTarget(requestedProvider?: string | null, requestedModel?: string | null, ownerUserId?: string) {
  const { agentConfig, providerKeys } = getRuntimeDeps();
  const configured = configuredPiProvider(ownerUserId);
  const provider = requestedProvider || configured;
  const endpoint = provider === OPENAI_COMPATIBLE_PROVIDER_ID ? readCustomPiEndpoint(ownerUserId) : undefined;
  // The saved model belongs to the saved provider. An explicitly chosen other
  // provider starts on its own model, including the custom URL's saved ID.
  const model = requestedModel || (provider === configured ? agentConfig.resolveModel('pi', ownerUserId) : undefined) || endpoint?.modelId;
  const modelIds = getModelAttemptIds(provider, model);
  const apiKey = provider === OPENAI_COMPATIBLE_PROVIDER_ID ? endpoint?.apiKey || null
    : providerUsesAwsCredentials(provider) ? null : explicitPiApiKey(provider, providerKeys.getProviderApiKey(provider, ownerUserId));
  return { provider, modelIds, endpoint, apiKey };
}
