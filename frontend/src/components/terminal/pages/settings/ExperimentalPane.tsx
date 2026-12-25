import { useChoiceEntrance, ChoiceRows } from './SettingsMotion';
import { useState } from 'react';
import { UI_ONLY_SERVER_PREFS } from 'michi-shared';
import { useChatStore } from '../../../../state/chatStore';
import { usePrefs } from '../../../../state/prefs';
import { Switch } from '../../../ui/controls';
import { SettingsRow, SettingsSection } from './SettingsSection';
import { SettingsErrorRow } from './SettingsStatus';
import { uiOnlyRefusalMessage } from './uiOnlyRefusal';

type ExperimentalPref = 'enableAgentRuns' | 'enableScriptWorkflows' | 'workflowsNeedApproval' | 'claudeCodeMode' | 'enableBotMode' | 'enableSteps';

export function ExperimentalPane() {
  const { prefs, setPref, saveServerPref, saveUiOnlyServerPref } = usePrefs();
  const { agentStatus, refreshAgentStatus } = useChatStore();
  const [busy, setBusy] = useState<ExperimentalPref | null>(null);
  // refused: why the backend did not take a change only the Michi app may make, and what to do.
  const [error, setError] = useState<{ pref: ExperimentalPref; on: boolean; refused?: string } | null>(null);

  async function toggle(pref: ExperimentalPref, on: boolean) {
    setBusy(pref);
    setError(null);
    // A pref only the Michi app may change goes with this window's UI token.
    const write = UI_ONLY_SERVER_PREFS.includes(pref)
      ? await saveUiOnlyServerPref(pref, on)
      : (await saveServerPref(pref, on) ? 'saved' : 'failed');
    if (write === 'saved') refreshAgentStatus();
    else setError({ pref, on, ...(write === 'refused' ? { refused: uiOnlyRefusalMessage() } : {}) });
    setBusy(null);
  }

  const saveError = (pref: ExperimentalPref) => error?.pref === pref
    && <SettingsErrorRow message={error.refused ?? 'Could not save.'} onRetry={() => void toggle(pref, error.on)} />;
  const choice = useChoiceEntrance();
  const workflowsLocked = !prefs.enableAgentRuns;

  return (
    <SettingsSection title="Experimental">
      <SettingsRow label="Agent Runs" description="Delegate chat tasks to other runtimes." tip="Turning this off prevents new Runs."
        control={<Switch on={prefs.enableAgentRuns} busy={busy === 'enableAgentRuns'} aria-label="Agent Runs"
          onChange={(on) => { choice.mark(); void toggle('enableAgentRuns', on); }} />}>
        {saveError('enableAgentRuns')}
      </SettingsRow>
      <SettingsRow label="Workflows"
        disabled={workflowsLocked} description="Run scripts made up of Agent Runs." reason={<ChoiceRows pointer={choice.pointer}>{workflowsLocked && 'Needs Agent Runs'}</ChoiceRows>} tip="Turning this off prevents new workflows."
        control={<Switch on={!workflowsLocked && prefs.enableScriptWorkflows} busy={busy === 'enableScriptWorkflows'} aria-label="Workflows"
          disabled={workflowsLocked} onChange={(on) => void toggle('enableScriptWorkflows', on)} />}>
        {saveError('enableScriptWorkflows')}
      </SettingsRow>
      <SettingsRow label="Workflows need approval" description="Each workflow waits for Start, except trusted recipes"
        disabled={workflowsLocked || !prefs.enableScriptWorkflows} reason={(workflowsLocked || !prefs.enableScriptWorkflows) && 'Needs Workflows'}
        control={<Switch on={prefs.workflowsNeedApproval} busy={busy === 'workflowsNeedApproval'} aria-label="Workflows need approval"
          disabled={workflowsLocked || !prefs.enableScriptWorkflows} onChange={(on) => void toggle('workflowsNeedApproval', on)} />}>
        {saveError('workflowsNeedApproval')}
      </SettingsRow>
      <SettingsRow label="Claude Code Mode"
        description="New Claude chats run several tool calls in one script." tip="A chat keeps the mode it started in."
        control={<Switch on={prefs.claudeCodeMode} busy={busy === 'claudeCodeMode'} aria-label="Claude Code Mode"
          onChange={(on) => void toggle('claudeCodeMode', on)} />}>
        {saveError('claudeCodeMode')}
      </SettingsRow>
      <SettingsRow label="Bots"
        description="Work with Bots that keep their own tasks." tip="Turning this off hides Bots and keeps their chats and tasks."
        control={<Switch on={prefs.enableBotMode} busy={busy === 'enableBotMode'} aria-label="Bots"
          onChange={(on) => void toggle('enableBotMode', on)} />}>
        {saveError('enableBotMode')}
      </SettingsRow>
      <SettingsRow label="Steps for longer work"
        description="New chats list the steps of longer work; open one to see what it did."
        control={<Switch on={prefs.enableSteps} busy={busy === 'enableSteps'} aria-label="Steps for longer work"
          onChange={(on) => void toggle('enableSteps', on)} />}>
        {saveError('enableSteps')}
      </SettingsRow>
      <SettingsRow label="Digest"
        description="Summarize selected chats with sources." tip="Turning this off hides Digest and keeps existing digests."
        control={<Switch on={prefs.digestEnabled} aria-label="Digest" onChange={(value) => setPref('digestEnabled', value)} />} />
    </SettingsSection>
  );
}
