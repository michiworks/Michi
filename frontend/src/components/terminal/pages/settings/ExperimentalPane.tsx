import { useState } from 'react';
import { useChatStore } from '../../../../state/chatStore';
import { usePrefs } from '../../../../state/prefs';
import { invalidateUnifiedPages } from '../../../../state/unifiedPages';
import { Switch } from '../../../ui/controls';
import { SettingsRow, SettingsSection } from './SettingsSection';
import { SettingsErrorRow } from './SettingsStatus';
import { uiOnlyRefusalMessage } from './uiOnlyRefusal';

type ExperimentalPref = 'enableAgentRuns' | 'enableScriptWorkflows' | 'enableUnifiedPages';

export function ExperimentalPane() {
  const { prefs, setPref, saveServerPref, saveUiOnlyServerPref } = usePrefs();
  const { agentStatus, refreshAgentStatus } = useChatStore();
  const [busy, setBusy] = useState<ExperimentalPref | null>(null);
  // refused: why the backend did not take a change only the Michi app may make, and what to do.
  const [error, setError] = useState<{ pref: ExperimentalPref; on: boolean; refused?: string } | null>(null);

  async function toggle(pref: ExperimentalPref, on: boolean) {
    setBusy(pref);
    setError(null);
    const write = pref === 'enableScriptWorkflows'
      ? await saveUiOnlyServerPref(pref, on)
      : (await saveServerPref(pref, on) ? 'saved' : 'failed');
    if (write === 'saved') {
      refreshAgentStatus();
      // Every window asks its backends again whether they keep Artifacts as pages.
      if (pref === 'enableUnifiedPages') invalidateUnifiedPages();
    } else setError({ pref, on, ...(write === 'refused' ? { refused: uiOnlyRefusalMessage() } : {}) });
    setBusy(null);
  }

  const saveError = (pref: ExperimentalPref) => error?.pref === pref
    && <SettingsErrorRow message={error.refused ?? 'Could not save.'} onRetry={() => void toggle(pref, error.on)} />;
  const workflowsLocked = !prefs.enableAgentRuns;

  return (
    <SettingsSection title="Experimental">
      <SettingsRow label="Agent Runs" description="Delegate chat tasks to other runtimes." tip="Turning this off prevents new Runs."
        control={<Switch on={prefs.enableAgentRuns} busy={busy === 'enableAgentRuns'} aria-label="Agent Runs"
          onChange={(on) => void toggle('enableAgentRuns', on)} />}>
        {saveError('enableAgentRuns')}
      </SettingsRow>
      <SettingsRow label="Workflows"
        disabled={workflowsLocked} description={workflowsLocked ? 'Needs Agent Runs.' : 'Run scripts made up of Agent Runs.'} tip="Turning this off prevents new workflows."
        control={<Switch on={!workflowsLocked && prefs.enableScriptWorkflows} busy={busy === 'enableScriptWorkflows'} aria-label="Workflows"
          disabled={workflowsLocked} onChange={(on) => void toggle('enableScriptWorkflows', on)} />}>
        {saveError('enableScriptWorkflows')}
      </SettingsRow>
      <SettingsRow label="Unified pages"
        description="Save Artifacts as pages." tip="With pages enabled, the Artifacts key and button open a page picker, replies show the pages they saved as cards, and @ lists pages. Off: the Artifacts drawer."
        control={<Switch on={prefs.enableUnifiedPages} busy={busy === 'enableUnifiedPages'} aria-label="Unified pages"
          onChange={(on) => void toggle('enableUnifiedPages', on)} />}>
        {saveError('enableUnifiedPages')}
      </SettingsRow>
      <SettingsRow label="Digest"
        description="Summarize selected chats with sources." tip="Turning this off hides Digest and keeps existing digests."
        control={<Switch on={prefs.digestEnabled} aria-label="Digest" onChange={(value) => setPref('digestEnabled', value)} />} />
    </SettingsSection>
  );
}
