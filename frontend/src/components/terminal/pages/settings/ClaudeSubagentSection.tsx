import { useId } from 'react';
import { CLAUDE_SUBAGENT_EFFORTS } from 'michi-shared';
import { useAgentModelCatalog } from '../../../../hooks/useAgentModelCatalog';
import { usePrefs } from '../../../../state/prefs';
import { REASONING_LABELS } from '../../PaneComposerToolbarLeft';
import { SettingsRow, SettingsSection } from './SettingsSection';

const SAME_AS_CHAT = 'Same as chat';

/**
 * Settings › Runtime & model › Claude subagent defaults: the model and effort Claude
 * gives its own subagents and workflow agents when nothing else names one
 * (claudeSubagentModel / claudeSubagentEffort, read when a Claude process
 * starts). Empty keeps the CLI's default: the chat's model and effort.
 */
export function ClaudeSubagentSection() {
  const { prefs, setPref } = usePrefs();
  const modelId = useId();
  const effortId = useId();
  const { models, loading } = useAgentModelCatalog({ enabled: true, runtime: 'claude' });
  const model = prefs.claudeSubagentModel;
  // A saved model the catalog no longer lists stays selectable, so the select shows what is in effect.
  const options = model && !models.some((m) => m.id === model) ? [{ id: model, label: model }, ...models] : models;
  return (
    <SettingsSection title="Claude subagent defaults">
      <SettingsRow label="Model" labelFor={modelId}
        tip="For subagents and workflow agents that don't choose their own. Applies to new chats."
        control={<select id={modelId} className="ui-select settings-row__select" value={model}
          disabled={loading && options.length === 0}
          onChange={(e) => setPref('claudeSubagentModel', e.target.value)}>
          <option value="">{SAME_AS_CHAT}</option>
          {options.map((m) => <option key={m.id} value={m.id}>{m.label ?? m.id}</option>)}
        </select>} />
      <SettingsRow label="Effort" labelFor={effortId}
        tip="Default follows the chat's effort, or the subagent model's own when that differs."
        control={<select id={effortId} className="ui-select settings-row__select" value={prefs.claudeSubagentEffort}
          onChange={(e) => setPref('claudeSubagentEffort', e.target.value)}>
          <option value="">Default</option>
          {CLAUDE_SUBAGENT_EFFORTS.map((level) => <option key={level} value={level}>{REASONING_LABELS[level] ?? level}</option>)}
        </select>} />
    </SettingsSection>
  );
}
