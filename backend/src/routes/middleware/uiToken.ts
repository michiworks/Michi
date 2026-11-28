import type { Request, RequestHandler, Response } from 'express';
import { UI_TOKEN_HEADER, UI_TOKEN_REQUIRED } from 'michi-shared';
import { remoteAccessEnabled } from '../../services/remoteAccess';
import { isUiToken, uiTokenHeldByApp } from '../../services/uiToken';

/**
 * Whether Michi's UI made this request, as far as this backend can tell:
 *  - a signed-in browser session made it (session auth, cloud): agents do not
 *    hold its cookie;
 *  - on the backend the Michi app forked, it carries this backend's UI token
 *    (services/uiToken.ts), which only that app holds. Nothing else counts
 *    there: not the remote-access bearer token, not an Origin, which an agent
 *    can send as it likes;
 *  - on a backend no app forked, there is no token to check. On a remote
 *    backend (MICHI_REMOTE_ACCESS) the request passed the bearer-token check:
 *    the desktop app's proxy and the phone gateway add that token. Elsewhere
 *    (the macOS background service, a backend started from a terminal or by
 *    npm run dev) it is any request this backend lets in.
 *
 * The last case is a limit the user accepted on 2026-11-24 (Michi Workflows,
 * decision C): the same bar as answering a tool approval
 * (POST /chats/:chatId/permission-response), so it opens nothing those
 * backends did not open already. There, an agent that may already run shell
 * commands without asking (Trust, YOLO) can read remote.env or call loopback
 * and make these writes; such an agent can already do anything a workflow
 * could. backend/src/docs/permissions.md says so to the user. Writing data.db
 * or config.json directly is out of scope on every backend.
 */
export function isUiRequest(req: Request, res: Response): boolean {
  if (typeof req.authUser?.id === 'string' && req.authUser.id.length > 0) return true;
  if (uiTokenHeldByApp()) return isUiToken(req.headers[UI_TOKEN_HEADER]);
  if (remoteAccessEnabled()) return res.locals?.remoteAccessAuthenticated === true;
  return true;
}

/** The refusal of a write only the UI may make. */
export function sendUiTokenRequired(res: Response): void {
  res.status(403).json({ error: UI_TOKEN_REQUIRED, message: 'Only the Michi app can make this change' });
}

/**
 * The guard of writes only the UI may make: delegation policies while
 * Workflows is on (`when`), workflow trust and saves always. Mount it after
 * the route's own gates, so a disabled feature still answers 404.
 */
export function requireUiRequest(options: { when?: () => boolean } = {}): RequestHandler {
  return (req, res, next) => {
    if (options.when && !options.when()) return next();
    if (isUiRequest(req, res)) return next();
    sendUiTokenRequired(res);
  };
}

/**
 * Routes a remote Michi lets only its UI call, as they reach the desktop
 * proxy (routes/backendConnections.ts: the path after /proxy/). The proxy adds
 * the remote's bearer token, which passes the remote's own check, so the proxy
 * asks for this desktop's UI token first: else an agent here could read a
 * remote's memory out as a profile bundle, or write its delegation policy.
 */
const UI_ONLY_REMOTE_ROUTES: ReadonlyArray<{ path: RegExp; reads?: true }> = [
  { path: /^profile-bundle(?:\/|$)/, reads: true },
  // Writes of policies, drafts and run AWS profiles (delegation-policies/run-aws-profiles).
  { path: /^delegation-polic(?:y-drafts|ies)(?:\/|$)/ },
  { path: /^workflows\/(?:save|trust)(?:\/|$)/ },
];

export function isUiOnlyRemoteRoute(method: string, suffix: string): boolean {
  const read = method === 'GET' || method === 'HEAD';
  const path = suffix.replace(/^\/+/, '');
  return UI_ONLY_REMOTE_ROUTES.some((route) => route.path.test(path) && (!read || route.reads === true));
}
