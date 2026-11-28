import { getElectron } from '../../../../lib/electronBridge';

/**
 * Why a backend refused a change only the Michi app may make (403
 * ui_token_required, backend/src/routes/middleware/uiToken.ts) and what the
 * user can do, as the Experimental row and the delegation editor say it.
 * Only a backend a Michi app forked refuses: it takes nothing but that app's
 * token. A remote machine or the background service takes the request as it
 * comes (a limit the user accepted).
 * `remote`: the change went to a remote machine, whose own Michi app forked it.
 */
export function uiOnlyRefusalMessage(options: { remote?: boolean } = {}): string {
  if (options.remote) return 'Only the Michi app on that machine can change this. Change it there.';
  if (!getElectron()?.uiToken) return 'Only the Michi app can change this. Open Michi on the computer that runs this backend.';
  // An app window whose backend still refused after the app gave its current token.
  return 'Michi couldn’t confirm this came from the app. Quit and reopen Michi, then try again.';
}
