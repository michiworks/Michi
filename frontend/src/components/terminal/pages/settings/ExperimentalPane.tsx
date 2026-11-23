import { useState } from 'react';
import { useChatStore } from '../../../../state/chatStore';
import { usePrefs } from '../../../../state/prefs';
import { invalidateUnifiedPages } from '../../../../state/unifiedPages';
import { Switch } from '../../../ui/controls';
import { SettingsRow, SettingsSection } from './SettingsSection';

type ExperimentalPref = 'enableAgentRuns' | 'enableUnifiedPages';

export function ExperimentalPane() {
  const { prefs, setPref, saveServerPref } = usePrefs();
  const { refreshAgentStatus } = useChatStore();
  const [busy, setBusy] = useState<ExperimentalPref | null>(null);
  const [error, setError] = useState<{ pref: ExperimentalPref } | null>(null);

  async function toggle(pref: ExperimentalPref, on: boolean) {
    setBusy(pref);
    setError(null);
    if (await saveServerPref(pref, on)) {
      refreshAgentStatus();
      // Every window asks its backends again whether they keep Artifacts as pages.
      if (pref === 'enableUnifiedPages') invalidateUnifiedPages();
    } else setError({ pref });
    setBusy(null);
  }

  const saveError = (pref: ExperimentalPref) => error?.pref === pref
    && <p role="alert" className="settings-row__note">Could not save. Try again.</p>;

  return (
    <SettingsSection title="Experimental">
      <SettingsRow label="Agent Runs" description="Lets chats hand work to agents on other runtimes. Off: no new Runs start."
        control={<Switch on={prefs.enableAgentRuns} busy={busy === 'enableAgentRuns'} aria-label="Agent Runs"
          onChange={(on) => void toggle('enableAgentRuns', on)} />}>
        {saveError('enableAgentRuns')}
      </SettingsRow>
      <SettingsRow label="Unified pages"
        description="Saved Artifacts become pages: the Artifacts key and button open a page picker, replies show the pages they saved as cards, and @ lists pages. Off: the Artifacts drawer."
        control={<Switch on={prefs.enableUnifiedPages} busy={busy === 'enableUnifiedPages'} aria-label="Unified pages"
          onChange={(on) => void toggle('enableUnifiedPages', on)} />}>
        {saveError('enableUnifiedPages')}
      </SettingsRow>
      <SettingsRow label="Digest"
        description="Synthesize selected chats into a source-tracked document. Off hides Digest everywhere; existing digests are kept."
        control={<Switch on={prefs.digestEnabled} aria-label="Digest" onChange={(value) => setPref('digestEnabled', value)} />} />
    </SettingsSection>
  );
}
