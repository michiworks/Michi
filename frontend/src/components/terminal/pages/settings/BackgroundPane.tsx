import { useDesktopLifetime } from '../../scheduled/useDesktopLifetime';
import { confirmDialog } from '../../../ui/ConfirmDialog';
import { shouldShowLifetimeRows } from './desktopLifetime';
import { useSettingsResourceKey } from './useSettingsResourceKey';
import { API_BASE_URL } from '../../../../config/env';
import { writeResource } from '../../../../state/pages/resourceCache';
import { useCachedRead } from '../../../../state/cachedRead';
import React from 'react';
import { SCHEDULED_JOB_AGENT_RUNS, type ScheduledJobSettings } from 'michi-shared';
import { getScheduledJobSettings, updateScheduledJobSettings } from '../../../../services/api/scheduledJobs';
import { useCompanionName } from '../../../../state/companion/companionName';
import { useBackgroundService } from '../../scheduled/useBackgroundService';
import { Switch } from '../../../ui/controls';
import { Segmented } from '../../../ui/Segmented';
import { SettingsSkeleton, SettingsErrorRow } from './SettingsStatus';
import { useSettingsSave } from './useSettingsSave';
import { keepRunningShown } from './KeepRunningRow';
import { KEEP_RUNNING_LABEL } from './residencyCopy';
import { SettingsNavRow, SettingsRow, SettingsSection } from './SettingsSection';
import { useOpenSettingsPage, useSettingsPhone } from './settingsPhone';

/**
 * Settings › Scheduled jobs: the default thread of a new job, and where the
 * always-on backend is now. Its switch ("Keep Michi running after you
 * quit") is on Settings › Machines' Local row, since it decides whether this
 * computer's backend outlives the app; this page keeps a link to it.
 */
export function BackgroundPane({ onOpenScheduled }: { onOpenScheduled?: () => void }) {
  // The background service belongs to the desktop app; a phone only links to the jobs.
  const phone = useSettingsPhone();
  const openSettingsPage = useOpenSettingsPage();
  const name = useCompanionName();
  // The link shows only where Settings › Machines shows the switch it leads to.
  const service = useBackgroundService();
  const lifetime = useDesktopLifetime();
  return (
    <SettingsSection title="Background">
      <ScheduledJobDefaults />
      <LifetimeRows lifetime={lifetime} phone={phone} />
      {!phone && keepRunningShown(service) && (
        <SettingsNavRow label={KEEP_RUNNING_LABEL} description={`Keeps jobs running and lets ${name} notify you after you quit.`}
          onOpen={() => openSettingsPage('machines', KEEP_RUNNING_LABEL)} />
      )}
      {onOpenScheduled && (
        <SettingsNavRow label="Manage scheduled jobs" onOpen={onOpenScheduled} />
      )}
    </SettingsSection>
  );
}

function LifetimeRows({
  lifetime,
  phone,
}: {
  lifetime: ReturnType<typeof useDesktopLifetime>;
  phone: boolean;
}) {
  if (!shouldShowLifetimeRows(lifetime.available, phone, lifetime.status)) return null;
  const status = lifetime.status;
  const toggleTray = async (next: boolean) => {
    const confirmed = await confirmDialog(next
      ? {
          title: 'Keep Michi in the system tray?',
          message: 'Closing the last window will leave Michi running in the tray so chats stay connected. Use Quit or the tray menu to exit.',
          confirmLabel: 'Keep in tray',
          danger: false,
        }
      : {
          title: 'Quit when the last window closes?',
          message: 'Michi will quit when you close the last window. Scheduled jobs then run only while Michi is open.',
          confirmLabel: 'Quit with last window',
        });
    if (confirmed) await lifetime.setKeepInBackground(next);
  };
  const toggleLogin = async (next: boolean) => {
    const confirmed = await confirmDialog(next
      ? {
          title: 'Open Michi when you sign in?',
          message: 'Michi will start when you sign in to Windows. Hidden start is used only while the tray is working. You can turn this off here or in Windows Settings.',
          confirmLabel: 'Open at sign-in',
          danger: false,
        }
      : {
          title: 'Stop opening Michi at sign-in?',
          message: 'Michi will no longer start when you sign in to Windows.',
          confirmLabel: 'Don’t open at sign-in',
        });
    if (confirmed) await lifetime.setOpenAtLogin(next);
  };
  const trayOn = !!status?.keepInBackground;
  const loginOn = !!status?.openAtLogin;
  const ready = !!status?.supported;
  const trayDescription = !status ? <span role="status">Checking…</span>
    : !status.supported ? status.reason ?? 'Not available on this install.'
      : <span role="status">
        {status.trayActive
          ? 'Closing the last window leaves Michi running in the tray. Use Show Michi or Quit from the tray.'
          : trayOn
            ? 'The tray is unavailable, so closing the last window will quit. Michi will not start hidden.'
            : 'Michi quits when you close the last window.'}
      </span>;
  const loginDescription = !status ? <span role="status">Checking…</span>
    : !status.supported ? status.reason ?? 'Not available on this install.'
      : <span role="status">
        {status.openAtLogin
          ? (status.canStartHidden
            ? 'Michi starts when you sign in, hidden while the tray is working.'
            : 'Michi starts when you sign in. It stays visible unless the tray is working.')
          : 'Michi starts only when you open it.'}
      </span>;
  return (
    <>
      <SettingsRow label="Keep Michi in the system tray" description={trayDescription} control={ready && <>
        <span className="settings-row__state">{lifetime.busy ? 'Updating…' : trayOn ? 'On' : 'Off'}</span>
        <Switch on={trayOn} disabled={lifetime.busy} aria-label="Keep Michi in the system tray"
          onChange={(next) => { if (!lifetime.busy) void toggleTray(next); }} />
      </>}>
        {lifetime.error && <p role="alert" className="settings-row__note">{lifetime.error}</p>}
      </SettingsRow>
      <SettingsRow label="Open Michi when I sign in" description={loginDescription} control={ready && <>
        <span className="settings-row__state">{loginOn ? 'On' : 'Off'}</span>
        <Switch on={loginOn} disabled={lifetime.busy} aria-label="Open Michi when I sign in"
          onChange={(next) => { if (!lifetime.busy) void toggleLogin(next); }} />
      </>} />
    </>
  );
}

function ScheduledJobDefaults() {
  const key = useSettingsResourceKey('scheduled-defaults', API_BASE_URL);
  const { data: settings, error: readError, refresh } = useCachedRead(key, () => getScheduledJobSettings());
  const { pending, save: enqueue } = useSettingsSave();
  type Field = keyof ScheduledJobSettings;
  type Failure = { message: string; onRetry: () => void };
  const [failures, setFailures] = React.useState<Partial<Record<Field, Failure>>>({});
  function save<K extends Field>(field: K, value: ScheduledJobSettings[K]) {
    setFailures(previous => ({ ...previous, [field]: undefined }));
    void enqueue(typeof value === 'string' ? value : field, async () => {
      try { writeResource(key, await updateScheduledJobSettings({ [field]: value })); }
      catch (reason) {
        const message = reason instanceof Error ? reason.message : 'Could not save default';
        setFailures(previous => ({ ...previous, [field]: { message, onRetry: () => save(field, value) } }));
      }
    });
  }
  function saveError(field: Field) {
    const failure = failures[field];
    return failure && <SettingsErrorRow {...failure} />;
  }
  const busyMode = pending.has('fresh') ? 'fresh' : pending.has('persistent') ? 'persistent' : undefined;
  const busyAgentRuns = SCHEDULED_JOB_AGENT_RUNS.find(value => pending.has(value));
  return <>
    <SettingsRow label="Default scheduled job thread"
      control={settings && <Segmented label="Default scheduled job thread" value={settings.sessionMode} disabled={busyMode !== undefined} onChange={(sessionMode) => save('sessionMode', sessionMode)} opts={[
          { value: 'persistent', label: 'One ongoing thread' },
          { value: 'fresh', label: 'New thread each run' },
        ]} />}>
      {!settings && !readError && <SettingsSkeleton rows={1} />}
      {readError && <SettingsErrorRow message={readError} onRetry={() => void refresh()} />}
      {saveError('sessionMode')}
    </SettingsRow>
    <SettingsRow label="Ask before agents create scheduled jobs"
      tip="When off, agents can save jobs immediately. Changing, running or deleting a job always asks."
      disabled={!settings} control={<Switch on={settings?.requireCreateApproval ?? false} disabled={!settings} busy={pending.has('requireCreateApproval')} aria-label="Ask before agents create scheduled jobs"
        onChange={(requireCreateApproval) => { if (settings) save('requireCreateApproval', requireCreateApproval); }} />}>
      {saveError('requireCreateApproval')}
    </SettingsRow>
    <SettingsRow label="Agent Runs in scheduled runs"
      control={settings && <Segmented label="Agent Runs in scheduled runs" value={settings.agentRuns} disabled={busyAgentRuns !== undefined}
        onChange={(value) => save('agentRuns', value)} opts={[
          { value: 'off', label: 'Off' },
          { value: 'ask', label: 'Ask each time' },
          { value: 'allow', label: 'Allowed' },
        ]} />}>
      {!settings && !readError && <SettingsSkeleton rows={1} />}
      {saveError('agentRuns')}
    </SettingsRow>
  </>;
}
