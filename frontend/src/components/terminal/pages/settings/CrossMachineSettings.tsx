import { useState } from 'react';
import { API_BASE_URL } from '../../../../config/env';
import { getCrossMachineSettings, updateCrossMachineSettings } from '../../../../services/api';
import { useCachedRead } from '../../../../state/cachedRead';
import { writeResource } from '../../../../state/pages/resourceCache';
import { Switch } from '../../../ui/controls';
import { SettingsRow, SettingsSection } from './SettingsSection';
import { SettingsErrorRow, SettingsSkeleton } from './SettingsStatus';
import { useSettingsResourceKey } from './useSettingsResourceKey';
import { useSettingsSave } from './useSettingsSave';

export function CrossMachineSettings() {
  const key = useSettingsResourceKey('cross-machine-settings', API_BASE_URL);
  const { data, error, refresh } = useCachedRead(key, getCrossMachineSettings);
  const { pending, save } = useSettingsSave();
  const [failure, setFailure] = useState<{ message: string; value: boolean } | null>(null);
  function change(requireApproval: boolean) {
    setFailure(null);
    void save('requireApproval', async () => {
      try { writeResource(key, await updateCrossMachineSettings({ requireApproval })); }
      catch (error) { setFailure({ message: (error as Error).message, value: requireApproval }); }
    });
  }
  return <SettingsSection title="Requests from other machines">
    <SettingsRow label="Ask before other machines start tasks"
      description="Applies to new chats, agents and scheduled jobs on this machine."
      tip="Off by default. When on, new requests wait for your approval. Requests already waiting still need an answer."
      disabled={!data}
      control={<Switch aria-label="Ask before other machines start tasks" on={data?.requireApproval ?? false}
        disabled={!data} busy={pending.has('requireApproval')} onChange={change} />}>
      {!data && !error && <SettingsSkeleton rows={1} />}
      {error && <SettingsErrorRow message={error} onRetry={() => void refresh()} />}
      {failure && <SettingsErrorRow message={failure.message} onRetry={() => change(failure.value)} />}
    </SettingsRow>
  </SettingsSection>;
}
