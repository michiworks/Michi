import { OPENAI_COMPATIBLE_PROVIDER_ID, type CustomPiEndpointInput } from 'michi-shared';
import { isIP } from 'node:net';
import { getMichiConfigPaths } from './configPaths';
import { readJsonConfig, updateJsonConfig } from './jsonConfigStore';
import { getUserProviderKey, setUserProviderKey } from './userKeys';
import { checkFetchUrl } from './webFetch/safeRequest';
import { isBlockedAddress, normalizeHostname } from './webFetch/addressPolicy';

const { configPath } = getMichiConfigPaths();
interface StoredEndpoint { baseUrl: string; modelId: string; apiKey: string }
export interface PiEndpoint extends StoredEndpoint { urlFromEnv: boolean; keyFromEnv: boolean }

function normalizeBaseUrl(raw: unknown): string {
  let url: URL;
  try {
    if (typeof raw !== 'string') throw new Error();
    url = new URL(raw.trim());
  } catch { throw new Error('Enter a full Base URL, such as https://api.example.com/v1.'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Base URL must use HTTP or HTTPS.');
  if (url.username || url.password || url.search || url.hash) throw new Error('Base URL cannot include credentials, a query or a fragment.');
  if (process.env.MICHI_CLOUD === '1') {
    checkFetchUrl(url.href);
    const host = normalizeHostname(url.hostname);
    if (url.protocol !== 'https:' || (isIP(host) && isBlockedAddress(host))) throw new Error('Cloud endpoints require a public HTTPS address.');
  }
  return url.href.replace(/\/+$/, '');
}

function storedEndpoint(userId?: string): StoredEndpoint | undefined {
  if (process.env.MICHI_CLOUD !== '1') return readJsonConfig(configPath)?.customPiEndpoint;
  if (!userId) return undefined;
  const value = getUserProviderKey(userId, OPENAI_COMPATIBLE_PROVIDER_ID);
  if (!value) return undefined;
  try { return JSON.parse(value); } catch { return undefined; } // Legacy unbound keys have no destination.
}

/** Resolve address and credential together, before any async SDK work. */
export function readCustomPiEndpoint(userId?: string): PiEndpoint | undefined {
  if (process.env.MICHI_CLOUD === '1' && !userId) return undefined;
  const saved = storedEndpoint(userId);
  const envUrl = process.env.OPENAI_COMPATIBLE_BASE_URL?.trim();
  if (!envUrl && !saved?.baseUrl) return undefined;
  let baseUrl: string;
  try { baseUrl = normalizeBaseUrl(envUrl || saved?.baseUrl); } catch {
    // A bad operator setting must neither expose the raw URL (it may contain
    // credentials) nor take down status/catalog reads for other providers.
    return { baseUrl: '', modelId: '', apiKey: '', urlFromEnv: !!envUrl, keyFromEnv: false };
  }
  const bound = saved?.baseUrl === baseUrl ? saved : undefined;
  // A key without its environment URL is never a default for a form URL.
  // Cloud BYOK never reads the operator's key, even for the same URL.
  const envKey = envUrl && process.env.MICHI_CLOUD !== '1' ? process.env.OPENAI_COMPATIBLE_API_KEY?.trim() : undefined;
  return { baseUrl, modelId: bound?.modelId ?? '', apiKey: envKey || bound?.apiKey || '',
    urlFromEnv: !!envUrl, keyFromEnv: !!envKey };
}

export function writeCustomPiEndpoint(input: CustomPiEndpointInput, userId?: string, desktopRuntime?: string): StoredEndpoint {
  const baseUrl = normalizeBaseUrl(input.baseUrl);
  if (typeof input.modelId !== 'string') throw new Error('Model ID must be text.');
  const modelId = input.modelId.trim();
  if (input.apiKey != null && (typeof input.apiKey !== 'string' || !input.apiKey.trim())) throw new Error('Enter an API key.');
  const envUrl = process.env.OPENAI_COMPATIBLE_BASE_URL?.trim();
  if (envUrl && normalizeBaseUrl(envUrl) !== baseUrl) throw new Error('Base URL is set by OPENAI_COMPATIBLE_BASE_URL.');
  const keyFromEnv = envUrl && process.env.MICHI_CLOUD !== '1' && process.env.OPENAI_COMPATIBLE_API_KEY?.trim();
  if (keyFromEnv && input.apiKey !== undefined) throw new Error('The endpoint key is set by OPENAI_COMPATIBLE_API_KEY.');
  const merge = (saved?: StoredEndpoint): StoredEndpoint => {
    if (input.apiKey === null) {
      if (saved?.baseUrl !== baseUrl) throw new Error('The saved endpoint changed. Reload Settings before clearing its key.');
      return { baseUrl, modelId, apiKey: '' };
    }
    const apiKey = input.apiKey?.trim() || (saved?.baseUrl === baseUrl ? saved.apiKey : '');
    if (!keyFromEnv && !apiKey) throw new Error('Enter an API key for this Base URL.');
    return { baseUrl, modelId, apiKey };
  };
  if (process.env.MICHI_CLOUD === '1') {
    if (!userId) throw new Error('An authenticated owner is required.');
    const saved = merge(storedEndpoint(userId));
    setUserProviderKey(userId, OPENAI_COMPATIBLE_PROVIDER_ID, JSON.stringify(saved));
    return saved;
  }
  return updateJsonConfig(configPath, disk => {
    const customPiEndpoint = merge(disk.customPiEndpoint);
    // The endpoint form also selects the model new chats start on. Readers
    // of this profile must see the whole selection in one file replacement.
    const agent = desktopRuntime ? { ...disk.agent,
      modelByRuntime: { ...disk.agent?.modelByRuntime, [desktopRuntime]: customPiEndpoint.modelId },
    } : disk.agent;
    return { ...disk, agent, customPiEndpoint };
  }).customPiEndpoint;
}
