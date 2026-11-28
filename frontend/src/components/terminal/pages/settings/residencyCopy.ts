import { IS_MAC } from '../../../../lib/platform';

/**
 * Names of the rows for when Michi's windows are closed and after it quits
 * (DESIGN-v2 §1.5, §5): Settings › Notifications and Settings › Machines show
 * them, Settings search finds them, and the link from Settings › Scheduled
 * jobs points at one, so all of them read these.
 */

/** Settings › Notifications' section for the menu bar (macOS) or notification area (Windows). */
export const TRAY_SECTION_TITLE = IS_MAC ? 'Menu bar' : 'Notification area';

/** The menu bar on a Mac; the notification area on Windows. */
export const TRAY_LABEL = IS_MAC ? 'Keep Michi in the menu bar' : 'Keep Michi in the notification area';

export const HIDE_DOCK_LABEL = 'Hide the Dock icon when no windows are open';

export const OPEN_AT_LOGIN_LABEL = 'Open Michi at login';

/** The background service (macOS LaunchAgent), on Settings › Machines' Local row. */
export const KEEP_RUNNING_LABEL = 'Keep Michi running after you quit';
