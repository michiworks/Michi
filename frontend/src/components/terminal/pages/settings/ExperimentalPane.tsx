import { usePrefs } from '../../../../state/prefs';
import { Switch } from '../../../ui/controls';
import { SettingsRow, SettingsSection } from './SettingsSection';
import { useServerPrefSwitch } from './useServerPrefSwitch';

export function ExperimentalPane() {
  const { prefs } = usePrefs();
  const { busy, toggle, saveError } = useServerPrefSwitch<'claudeCodeMode' | 'enableBotMode' | 'enableSteps'>();

  return (
    <SettingsSection title="Experimental">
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
    </SettingsSection>
  );
}
