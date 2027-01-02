import { useState } from 'react';
import { UI_ONLY_SERVER_PREFS, type ServerPrefKey } from 'michi-shared';
import { useChatStore } from '../../../../state/chatStore';
import { usePrefs, type Prefs } from '../../../../state/prefs';
import { SettingsErrorRow } from './SettingsStatus';
import { uiOnlyRefusalMessage } from './uiOnlyRefusal';

/** The server prefs that are on or off. */
type SwitchPref = { [K in ServerPrefKey]: Prefs[K] extends boolean ? K : never }[ServerPrefKey];

/**
 * Saves a page's switches to the backend (Settings › Agents and
 * Experimental): one is busy until its save answers, then the agent status
 * is read again, as what a backend offers follows them. A failed save, or
 * one the backend refused as not the Michi app's, says so under its row.
 */
export function useServerPrefSwitch<P extends SwitchPref>() {
  const { saveServerPref, saveUiOnlyServerPref } = usePrefs();
  const { refreshAgentStatus } = useChatStore();
  const [busy, setBusy] = useState<P | null>(null);
  // refused: why the backend did not take a change only the Michi app may make, and what to do.
  const [error, setError] = useState<{ pref: P; on: boolean; refused?: string } | null>(null);

  async function toggle(pref: P, on: boolean) {
    setBusy(pref);
    setError(null);
    // A pref only the Michi app may change goes with this window's UI token.
    const write = UI_ONLY_SERVER_PREFS.includes(pref)
      ? await saveUiOnlyServerPref(pref, on as Prefs[P])
      : (await saveServerPref(pref, on as Prefs[P]) ? 'saved' : 'failed');
    if (write === 'saved') refreshAgentStatus();
    else setError({ pref, on, ...(write === 'refused' ? { refused: uiOnlyRefusalMessage() } : {}) });
    setBusy(null);
  }

  const saveError = (pref: P) => error?.pref === pref
    && <SettingsErrorRow message={error.refused ?? 'Couldn’t save.'} onRetry={() => void toggle(pref, error.on)} />;
  return { busy, toggle, saveError };
}
