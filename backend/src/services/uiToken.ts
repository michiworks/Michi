import { randomBytes, timingSafeEqual } from 'node:crypto';
import { UI_TOKEN_IPC_MESSAGE } from 'michi-shared';

/**
 * The UI token: a secret this backend process makes when it starts and keeps
 * in memory only. It is never written to a file, the environment, a log or
 * any HTTP response. The process that forked this backend with an IPC channel
 * (the Michi app's main process; no other Michi launcher forks one) gets it
 * over that channel, which agents cannot reach, and gives it only to its own
 * windows (electron/preload.ts uiToken). A request carrying it therefore comes
 * from Michi's UI, not from an agent's shell, which shares the user's files,
 * environment and loopback network but not that channel.
 * routes/middleware/uiToken.ts checks it, on this backend only: a backend no
 * app forked has no one to give it to (uiTokenHeldByApp).
 *
 * Not a defense against code that writes data.db or config.json directly as
 * the same OS user: it closes the API path only.
 */
const TOKEN = randomBytes(32).toString('base64url');
const TOKEN_BYTES = Buffer.from(TOKEN);
let offered = false;

/** Whether `value` is this process's UI token, compared in constant time. */
export function isUiToken(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const given = Buffer.from(value);
  return given.length === TOKEN_BYTES.length && timingSafeEqual(given, TOKEN_BYTES);
}

type IpcSend = (message: unknown, callback: (error: Error | null) => void) => boolean;

/**
 * Sends the token to the process that forked this one; nothing when there is
 * no IPC channel (a terminal, launchd's background service, the dev watcher,
 * scripts/remote-control.mjs on a remote machine).
 */
export function offerUiTokenToParent(proc: { send?: IpcSend } = process as { send?: IpcSend }): void {
  if (typeof proc.send !== 'function') return;
  try {
    // A parent that has gone away has nothing to be told: the callback takes the error.
    proc.send({ type: UI_TOKEN_IPC_MESSAGE, token: TOKEN }, () => {});
    offered = true;
  } catch { /* The channel closed. */ }
}

/** Whether the app that forked this backend was given its token, so a write only the UI may make needs it here. */
export function uiTokenHeldByApp(): boolean {
  return offered;
}
