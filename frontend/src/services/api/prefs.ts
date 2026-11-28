import { backendFetch } from './backendRequest';
import { isUiTokenRefusal, sendWithUiToken } from './uiToken';
import { API_BASE_URL } from '../../config/env';
import {
  COMPANION_CHAT_NOTIFICATION_LEVEL_PATH,
  isChatPermissionSettings,
  isPrefsWriteResult,
  type PrefsWrite,
  type ChatNotificationLevel,
  type ChatPermissionSettings,
  type CompanionChatNotificationLevelInput,
} from 'michi-shared';

export async function savePermissionSettings(settings: ChatPermissionSettings, apiBase = API_BASE_URL): Promise<ChatPermissionSettings> {
  const res = await backendFetch(`${apiBase}/permissions/settings`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settings),
  });
  if (!res.ok) throw new Error('Failed to save permission settings');
  const saved: unknown = await res.json();
  if (!isChatPermissionSettings(saved)) throw new Error('Backend does not support permission settings');
  return saved;
}

// ── Prefs API (SQLite-backed, survives port changes) ──

export async function fetchPrefs(): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(`${API_BASE_URL}/prefs`);
    if (!res.ok) return null;
    const body = await res.json();
    return body.prefs ?? null;
  } catch {
    return null;
  }
}

/** What a save of server prefs came to: the value the backend holds instead for each key it did not take (PrefsWriteResult). */
export interface PrefsSave { conflicts: Record<string, unknown> }

const putPrefs = (body: unknown) => fetch(`${API_BASE_URL}/prefs`, {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/** Saves server prefs (PrefsWrite); null when the backend did not. Best-effort: localStorage is the fallback. */
export async function savePrefs(write: PrefsWrite): Promise<PrefsSave | null> {
  try {
    const res = await putPrefs(write);
    if (!res.ok) return null;
    const result: unknown = await res.json().catch(() => null);
    if (isPrefsWriteResult(result)) return { conflicts: result.conflicts };
    // A backend from before PrefsWrite kept none of it (only pref keys): send the plain prefs.
    return (await putPrefs({ ...write.seeds, ...write.auto, ...write.edits })).ok ? { conflicts: {} } : null;
  } catch {
    return null;
  }
}

/** What a save of prefs only the UI may change (UI_ONLY_SERVER_PREFS) came to; `refused`: the backend did not take it as the Michi app's. */
export type UiOnlyPrefsWrite = 'saved' | 'refused' | 'failed';

/** Saves prefs only the UI may change, with this window's UI token (services/api/uiToken.ts). */
export async function saveUiOnlyPrefs(prefs: Record<string, unknown>): Promise<UiOnlyPrefsWrite> {
  try {
    const res = await sendWithUiToken((headers) => fetch(`${API_BASE_URL}/prefs`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(prefs),
    }));
    if (res.ok) return 'saved';
    return await isUiTokenRefusal(res) ? 'refused' : 'failed';
  } catch {
    return 'failed';
  }
}

const REMOTE_PREFS_TIMEOUT_MS = 10_000;

/**
 * Saves server prefs on a connected machine (apiBase: backendApiBase of its
 * connection), merged into the ones it keeps. Whether it took them.
 */
export async function savePrefsOn(apiBase: string, prefs: Record<string, unknown>): Promise<boolean> {
  try {
    const res = await backendFetch(`${apiBase}/prefs`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(prefs),
      signal: AbortSignal.timeout(REMOTE_PREFS_TIMEOUT_MS),
    });
    return res.ok;
  } catch {
    return false;
  }
}

// ── The chat notification level, as the backend keeps it (DESIGN-v2 §5.2) ──

/** What a PUT of the chat notification level came to. */
export type ChatNotificationLevelWrite = 'saved' | 'unsupported' | 'failed';

/** A backend without the route (no Companion, an older build), or one that refused the body: trying again would not help. */
const LEVEL_UNSUPPORTED_STATUSES: ReadonlySet<number> = new Set([400, 404, 405]);

/**
 * PUT COMPANION_CHAT_NOTIFICATION_LEVEL_PATH: the backend notifies by this
 * level for this renderer while no Michi window is open. `unsupported`: a
 * 400, 404 or 405 (LEVEL_UNSUPPORTED_STATUSES). `failed`: anything else that
 * did not save it (unreachable, signed out, rate-limited, a server error),
 * worth another try.
 */
export async function putChatNotificationLevel(level: ChatNotificationLevel): Promise<ChatNotificationLevelWrite> {
  const body: CompanionChatNotificationLevelInput = { level };
  try {
    const response = await fetch(`${API_BASE_URL}${COMPANION_CHAT_NOTIFICATION_LEVEL_PATH}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (response.ok) return 'saved';
    return LEVEL_UNSUPPORTED_STATUSES.has(response.status) ? 'unsupported' : 'failed';
  } catch {
    return 'failed';
  }
}
