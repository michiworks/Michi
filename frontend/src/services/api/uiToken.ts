import { UI_TOKEN_HEADER, UI_TOKEN_REQUIRED } from 'michi-shared';
import { getElectron } from '../../lib/electronBridge';

/**
 * The UI token (backend/src/routes/middleware/uiToken.ts): the Michi app hands
 * it to its own windows for the backend it forked, the only backend that asks
 * for it. Sent only to this window's own backend, on writes only the UI may
 * make; never forwarded to a remote. A browser, a phone, or an app attached to
 * its background service has none, and there the backend does not ask.
 */
let token: string | null = null;

async function uiToken(): Promise<string | null> {
  if (token) return token;
  try {
    token = await getElectron()?.uiToken?.() ?? null;
  } catch {
    token = null;
  }
  return token;
}

/** Headers for a write only the UI may make; empty without a token (the backend then answers 403 ui_token_required unless a signed-in session vouches). */
async function uiTokenHeaders(): Promise<Record<string, string>> {
  const value = await uiToken();
  return value ? { [UI_TOKEN_HEADER]: value } : {};
}

/** Whether the backend refused a write only the UI may make (403 ui_token_required). Leaves the body unread. */
export async function isUiTokenRefusal(response: Response): Promise<boolean> {
  if (response.status !== 403) return false;
  const body: unknown = await response.clone().json().catch(() => null);
  return !!body && typeof body === 'object' && (body as { error?: unknown }).error === UI_TOKEN_REQUIRED;
}

/**
 * Sends a write only the UI may make, with this window's token. When the
 * backend refuses it (403 ui_token_required), asks the app again: the token
 * kept may be of a backend that has gone since (the app handed over to or
 * from its background service, or started its backend again). Sends once
 * more only when the app gave another token.
 */
export async function sendWithUiToken(send: (headers: Record<string, string>) => Promise<Response>): Promise<Response> {
  const first = await send(await uiTokenHeaders());
  if (!await isUiTokenRefusal(first)) return first;
  const kept = token;
  token = null;
  const fresh = await uiToken();
  if (!fresh || fresh === kept) return first;
  await first.body?.cancel().catch(() => {});
  return send({ [UI_TOKEN_HEADER]: fresh });
}
