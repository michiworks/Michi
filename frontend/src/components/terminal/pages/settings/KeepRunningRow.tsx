import { IS_MAC } from '../../../../lib/platform';
import { confirmDialog } from '../../../ui/ConfirmDialog';
import { Switch } from '../../../ui/controls';
import type { BackgroundServiceControl } from '../../scheduled/useBackgroundService';
import { KEEP_RUNNING_LABEL } from './residencyCopy';
import { SettingsRow } from './SettingsSection';

/**
 * Whether "Keep Michi running after you quit" shows: the service is the
 * macOS LaunchAgent, so only where the desktop app has its bridge and either
 * says it is supported or runs on a Mac (where it says why it isn't). The
 * link to it in Settings › Scheduled jobs follows the same rule.
 */
export function keepRunningShown(service: Pick<BackgroundServiceControl, 'available' | 'status'>): boolean {
  return service.available && (!!service.status?.supported || IS_MAC);
}

/** The local backend stops when the app quits: the background service is offered here and turned off. */
export function stopsOnQuit(service: Pick<BackgroundServiceControl, 'available' | 'status'>): boolean {
  return service.available && !!service.status?.supported && !service.status.enabled;
}

/**
 * "Keep Michi running after you quit" on Settings › Machines' Local row: the
 * background service keeps this computer's backend up after Quit and starts it
 * at login. It belongs to the machine, not to notifications: scheduled jobs,
 * phone access and the agent's notifications all depend on it.
 */
export function KeepRunningRow({ service, name }: { service: BackgroundServiceControl; name: string }) {
  const status = service.status;
  const enabled = !!status?.enabled;

  const toggle = async (next: boolean) => {
    const confirmed = await confirmDialog(next
      ? {
          title: 'Keep Michi running after you quit?',
          message: `Michi’s backend will keep running after you quit the app and start when you log in, so scheduled jobs run on time and ${name} can still notify you. Open chats reconnect in a moment.`,
          confirmLabel: 'Keep running',
        }
      : {
          title: 'Stop the background service?',
          message: `Michi’s backend will stop when you quit the app. Scheduled jobs run, and ${name} notifies you, only while Michi is open. Open chats reconnect in a moment.`,
          confirmLabel: 'Stop service',
        });
    if (confirmed) await service.setEnabled(next);
  };

  return (
    <SettingsRow className="remote-machine__keep" label={KEEP_RUNNING_LABEL}
      tip={status?.supported ? `Michi’s backend keeps running after you quit and starts when you log in, so scheduled jobs run on time, phone access stays on and ${name} can notify you. `
        + 'Your Mac still pauses it while it sleeps; a job that was due then runs once when the Mac wakes.' : undefined}
      description={!status ? <span role="status">Checking…</span>
        : !status.supported ? status.reason ?? 'Not available on this install.'
          : enabled && !status.running && !service.busy ? <span role="status">Not running right now</span> : undefined}
      control={status?.supported && <>
        {service.busy && <span className="settings-row__state" role="status">{enabled ? 'Stopping…' : 'Starting…'}</span>}
        <Switch on={enabled} busy={service.busy} aria-label={KEEP_RUNNING_LABEL}
          onChange={(next) => { if (!service.busy) void toggle(next); }} />
      </>}>
      {service.error && <p role="alert" className="settings-row__note">{service.error}</p>}
    </SettingsRow>
  );
}
