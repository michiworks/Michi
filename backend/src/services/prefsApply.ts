/**
 * Makes server prefs written outside PUT /prefs take effect
 * (docs/features/settings-sync.md): what PUT /prefs runs after a write
 * (server.ts onPrefsWritten), the notification level the desktop notifier
 * reads from SQLite, and open windows reading their prefs again.
 */
import { isChatNotificationLevel, type ServerPrefKey } from 'michi-shared';
import { setNotificationLevel } from './attention/notificationLevel';
import { notifyServerPrefsChanged } from './chatSettingEvents';
import { log } from './logger';
import { readPrefs } from './prefsConfig';

let prefsWritten: (() => Promise<void> | void) | null = null;

/** server.ts registers what PUT /prefs runs after a write, so prefs merged from another machine run it too. */
export function setPrefsWrittenHandler(handler: () => Promise<void> | void): void {
  prefsWritten = handler;
}

/**
 * After `keys` changed in config.json without PUT /prefs (settings sync): runs the handler, updates the
 * notification level copy and tells open windows. Never throws: the prefs are already written, and each
 * step that fails is logged without keeping the others from running.
 */
export async function applyChangedPrefs(keys: readonly ServerPrefKey[]): Promise<void> {
  if (keys.length === 0) return;
  try {
    await prefsWritten?.();
  } catch (error) {
    log.warn('workspace', 'applying changed prefs failed', { keys: keys.join(','), error: String(error) });
  }
  if (keys.includes('notifications')) {
    try {
      const level = readPrefs()?.notifications;
      if (isChatNotificationLevel(level)) setNotificationLevel(level);
    } catch (error) {
      log.warn('workspace', 'updating the notification level failed', { error: String(error) });
    }
  }
  notifyServerPrefsChanged();
}
