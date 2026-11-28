import { WINDOW_ID_HEADER } from './structureEvents';

/** Request header naming one operation, so a retried write runs once (lower-case, as Node reads it). */
export const IDEMPOTENCY_KEY_HEADER = 'x-idempotency-key';

/**
 * Michi's own request headers a renderer may send: CORS admits them and the
 * desktop proxy forwards them to a remote backend.
 */
export const MICHI_REQUEST_HEADERS = [WINDOW_ID_HEADER, IDEMPOTENCY_KEY_HEADER] as const;

/**
 * The UI token (backend/src/routes/middleware/uiToken.ts): the Michi app's
 * renderer sends it on the writes only the UI may make (delegation policies
 * while Workflows is on, workflow trust) to the backend the app forked, the
 * only one that checks it. The desktop proxy and the phone gateway never
 * forward it.
 */
export const UI_TOKEN_HEADER = 'x-michi-ui-token';

/** The 403 error of such a write made without the UI: an agent's shell, a script, a browser that has no token. */
export const UI_TOKEN_REQUIRED = 'ui_token_required';
