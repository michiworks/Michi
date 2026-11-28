import { EASE } from '../../motion/tokens';

export const PANE_ENTER_MS = 220;
export const PANE_EXIT_MS = 160;
export const PANE_EASE = `cubic-bezier(${EASE.drawer.join(', ')})`;

/** Closing down to one pane (TR-20): the leaving pane fades, then the survivor expands. */
export const SINGLE_PANE_EXIT = { exit: 110, exitLayout: 180 } as const;

/**
 * Sent on window when the docked Michi panel leaves the strip its room as a
 * pane among several would (TR-25): each pane strip measures its new width at
 * once and moves its panes into the room as they move when a pane closes.
 */
export const PANE_DOCK_RELEASE_EVENT = 'michi:pane-dock-release';

/** Detail of PANE_DOCK_RELEASE_EVENT: `animate: false` when the room is taken under the opaque panel. */
export interface PaneDockReleaseDetail { animate?: boolean }

/**
 * Sent on window in the commit the docked Michi panel takes its room: each
 * pane strip measures its new width at once, so the first painted frame
 * already has the panes at their new widths.
 */
export const PANE_DOCK_CLAIM_EVENT = 'michi:pane-dock-claim';

/**
 * How a new pane's content settles inside its entry surface while the pane
 * track slides it in: it rises 4px over the track's time. Reveal populated
 * content, never a white wrapper behind transparent text: it moves, never
 * fades.
 */
export function paneEntrance(): { frames: Keyframe[]; duration: number } {
  return {
    frames: [{ opacity: 1, transform: 'translateY(4px)' }, { opacity: 1, transform: 'translate(0px, 0px)' }],
    duration: PANE_ENTER_MS,
  };
}
