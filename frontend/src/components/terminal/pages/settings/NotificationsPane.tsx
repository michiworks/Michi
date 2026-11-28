import { useId } from 'react';
import { usePrefs } from '../../../../state/prefs';
import { useCompanionName } from '../../../../state/companion/companionName';
import { Switch } from '../../../ui/controls';
import { HIDE_DOCK_LABEL, OPEN_AT_LOGIN_LABEL, TRAY_LABEL, TRAY_SECTION_TITLE } from './residencyCopy';
import { SettingsRow, SettingsSection } from './SettingsSection';
import { useSettingsPhone } from './settingsPhone';
import { useDesktopResidency } from './useDesktopResidency';

/**
 * The one notification level (DESIGN P4): every notification Michi raises,
 * in any window or from the desktop app while none is open, is an attention
 * record the backend decided, presented through the attention policy
 * (services/attention/policy.ts, shared attentionLevelAllows). The stored
 * value `approval-only` is "Only when something needs me". Michi keeps no
 * quiet hours: it stays quiet about what you are looking at.
 */
export const NOTIFICATION_OPTIONS: Array<{ value: 'all' | 'approval-only' | 'off'; label: string; description: string }> = [
  { value: 'all', label: 'All', description: 'also when a conversation or a scheduled job with Notify finishes, and Michi’s updates.' },
  { value: 'approval-only', label: 'Only when something needs me', description: 'approvals, questions, what needs you in Today, and a task of yours that failed.' },
  { value: 'off', label: 'Off', description: 'No notifications.' },
];

export function NotificationsPane() {
  const { prefs, setPref } = usePrefs();
  const name = useCompanionName();
  const levelId = useId();
  return (
    <>
      <SettingsSection title="Notifications">
        <SettingsRow label="Notify me" labelFor={levelId}
          tip={`One level for every notification: your conversations, ${name}, scheduled jobs and agent runs, windows open or closed. `
            + NOTIFICATION_OPTIONS.filter((option) => option.value !== 'off').map((option) => `${option.label}: ${option.description}`).join(' ')}
          control={(
            <select id={levelId} className="ui-select settings-row__select" value={prefs.notifications}
              onChange={(event) => setPref('notifications', event.target.value as typeof prefs.notifications)}>
              {NOTIFICATION_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          )} />
        <SettingsRow
          label="Sounds" disabled={prefs.notifications === 'off'} reason={prefs.notifications === 'off' && 'Needs notifications'}
          tip="A short tone when a notification appears: one when an agent needs you, another when it finishes."
          control={(
            <Switch
              on={prefs.notificationSounds}
              disabled={prefs.notifications === 'off'}
              aria-label="Notification sounds"
              onChange={(value) => setPref('notificationSounds', value)}
            />
          )}
        />
      </SettingsSection>
      <TraySection name={name} />
    </>
  );
}

/**
 * The menu bar or notification area (DESIGN-v2 §5): what stays of Michi once
 * its windows are closed, where it shows its status and what needs you. Stay
 * there, hide the Dock icon (macOS) and open at login (Windows). "Keep Michi
 * running after you quit" is the machine's, on Settings › Machines' Local row.
 * Each row shows only where this install can offer it; a phone leaves the
 * desktop app's section out.
 */
function TraySection({ name }: { name: string }) {
  const phone = useSettingsPhone();
  const control = useDesktopResidency();
  if (phone) return null;
  const residency = control.residency;
  const residencyRows = control.available && residency;

  return (
    <SettingsSection title={TRAY_SECTION_TITLE}>
      {!control.available && <SettingsRow label={TRAY_LABEL} description="Available in the Michi desktop app." />}
      {control.available && !residency && !control.error && <p className="settings-row__note" role="status">Checking…</p>}
      {residencyRows && (
        <>
          <SettingsRow label={TRAY_LABEL}
            tip={residency.tray.supported ? `Closing the last window keeps Michi running there, with ${name}’s status and what needs you.` : undefined}
            description={!residency.tray.supported && (residency.reason ?? 'Not available on this install.')}
            control={residency.tray.supported && (
              <Switch on={residency.tray.enabled} busy={control.busy} aria-label={TRAY_LABEL}
                onChange={(on) => { void control.set({ tray: on }); }} />
            )} />
          {residency.hideDock.supported && (
            <SettingsRow label={HIDE_DOCK_LABEL}
              disabled={!residency.tray.enabled} description={`Needs “${TRAY_LABEL}”.`}
              control={<Switch on={residency.hideDock.enabled} disabled={!residency.tray.enabled} busy={control.busy} aria-label={HIDE_DOCK_LABEL}
                onChange={(on) => { void control.set({ hideDock: on }); }} />} />
          )}
          {residency.openAtLogin.supported && (
            <SettingsRow label={OPEN_AT_LOGIN_LABEL}
              control={<Switch on={residency.openAtLogin.enabled} busy={control.busy} aria-label={OPEN_AT_LOGIN_LABEL}
                onChange={(on) => { void control.set({ openAtLogin: on }); }} />} />
          )}
        </>
      )}
      {control.error && <p className="settings-row__note" role="alert">{control.error}</p>}
    </SettingsSection>
  );
}
