import { useCallback, useEffect, useMemo, useState } from 'react';
import { modalOpen } from '../../lib/backStack';
import { isInBotMode, useBotModeNodeIds } from '../bots/botModeShown';
import { isCompanionPanelShowing, useCompanionPanelShownNodeIds } from '../companion/companionPanel';
import {
  isDashboardUncovered, isPageUncovered, isPanePresenceDashboardVisible, usePanePresenceDashboardVisible,
} from '../panePresenceVisibility';

/**
 * What this window shows of a conversation, for everything that asks whether
 * the user already has it in front of them (the Needs you notice, toasts and
 * OS notifications, completions and failures counted as seen). Three surfaces
 * show one: a pane of the Dashboard strip, the Companion panel open on Chat
 * (companionPanel.ts), and Bot mode (botModeShown.ts: a Bot's main chat, a
 * task promoted beside it, the task session in its panel). isNodeShownInWindow
 * is the one rule over the three and isNodeSeenInWindow its stricter form;
 * a consumer reads those, or their hooks below, never one surface alone.
 */

/** Share of a pane's width that must be inside the strip, as Dashboard's paneOnScreen. */
const ON_SCREEN_SHARE = 0.6;

type Paint = 'shown' | 'hidden' | 'unmeasured' | 'unpainted';

/** A pane its strip lays out: 'shown' with at least 60% of it inside, 'unmeasured' without a layout (jsdom, first frame). */
function stripPaint(pane: HTMLElement, strip: HTMLElement): Exclude<Paint, 'unpainted'> {
  const paneBox = pane.getBoundingClientRect();
  const stripBox = strip.getBoundingClientRect();
  if (paneBox.width <= 0 || stripBox.width <= 0) return 'unmeasured';
  const inside = Math.min(paneBox.right, stripBox.right) - Math.max(paneBox.left, stripBox.left);
  return inside >= Math.min(paneBox.width, stripBox.width) * ON_SCREEN_SHARE ? 'shown' : 'hidden';
}

/**
 * How the Dashboard strip paints a pane: 'hidden' when it hides the pane
 * (phone layout, behind a zoom) or keeps it scrolled out of view; 'unmeasured' when
 * it is painted without a layout to measure (jsdom, first frame).
 */
function panePaint(paneId: string): Paint {
  if (typeof document === 'undefined') return 'unpainted';
  const strip = document.querySelector<HTMLElement>('[data-pane-strip]');
  if (!strip) return 'unpainted';
  const pane = Array.from(strip.children).find((child): child is HTMLElement =>
    child instanceof HTMLElement && child.dataset.nodeId === paneId);
  if (!pane) return 'unpainted';
  if (pane.getAttribute('aria-hidden') === 'true' || pane.style.visibility === 'hidden') return 'hidden';
  return stripPaint(pane, strip);
}

/** Where Bot mode puts a conversation (BotMode.tsx): the main column, a page on its right, or a phone page. */
const BOT_MODE_FRAMES = '[data-bot-pane], [data-bot-panel], [data-bot-page]';

/** Bot mode's strip of panes (the main chat and the tasks beside it), when it is up on a desktop. */
function botModeStrip(): HTMLElement | null {
  return document.querySelector<HTMLElement>('[data-bot-pane]')?.parentElement ?? null;
}

/**
 * How Bot mode paints a conversation: 'hidden' on a phone page under the top
 * of the stack (hidden and inert) or in a pane its strip keeps scrolled out
 * of view, as the Dashboard's; 'unmeasured' without a layout to measure.
 */
function botModePaint(nodeId: string): Paint {
  if (typeof document === 'undefined') return 'unpainted';
  const frame = Array.from(document.querySelectorAll<HTMLElement>(BOT_MODE_FRAMES)).find((candidate) =>
    Array.from(candidate.querySelectorAll<HTMLElement>('.terminal-pane')).some((pane) => pane.dataset.nodeId === nodeId));
  if (!frame) return 'unpainted';
  // The frame's own state, as for a Dashboard pane: a layer over the whole page is the stricter rule's to ask about.
  if (frame.getAttribute('aria-hidden') === 'true' || frame.hasAttribute('inert')) return 'hidden';
  const strip = frame.dataset.botPane !== undefined ? frame.parentElement : null;
  if (strip) return stripPaint(frame, strip);
  return frame.getBoundingClientRect().width > 0 ? 'shown' : 'unmeasured';
}

/**
 * Bot mode shows the conversation: the Bots area is the current page and has
 * it up on a page that is not hidden (isInBotMode), and its strip does not
 * keep it scrolled away.
 */
function isBotModeShowing(nodeId: string): boolean {
  return isInBotMode(nodeId) && botModePaint(nodeId) !== 'hidden';
}

/**
 * The conversations of `nodeIds` (what Bot mode has up, useBotModeNodeIds) Bot mode shows right
 * now: what presence reports as `visible` for them (usePanePresenceIntegration.ts), as
 * panesShownInWindow is for the Dashboard's panes, so the server's "on screen" is this window's.
 */
export function botConversationsShownInWindow(nodeIds: readonly string[]): string[] {
  return nodeIds.filter(isBotModeShowing);
}

/**
 * This window shows the pane: the Dashboard page is up, the strip does not
 * hide it or keep it scrolled away, and it is open in the active tree's
 * layout — `openPanes` from usePaneState (single-page mode already reduces it
 * to its page) or, without that list, painted in the strip.
 */
export function isPaneShownInWindow(paneId: string, openPanes?: readonly string[]): boolean {
  if (!isPanePresenceDashboardVisible()) return false;
  const paint = panePaint(paneId);
  if (paint === 'hidden') return false;
  return openPanes ? openPanes.includes(paneId) : paint !== 'unpainted';
}

/**
 * The panes of `openPanes` (the active tree's layout, as for isPaneShownInWindow) this window
 * shows right now: what presence reports as `visible` (usePanePresenceIntegration.ts), so the
 * server's "on screen" is the same as this window's.
 */
export function panesShownInWindow(openPanes: readonly string[]): string[] {
  return openPanes.filter((paneId) => isPaneShownInWindow(paneId, openPanes));
}

/**
 * Stricter than isPaneShownInWindow, for a mark that is saved (a failure
 * viewed, useFailureSeen): nothing lies over the Dashboard, neither a layer
 * the shell owns (isDashboardUncovered) nor any other modal (a confirm, the
 * first-run or key gate, a lightbox, a bottom sheet: backStack's modalOpen),
 * the pane is open in `openPanes`, and the strip has laid it out with at
 * least 60% inside. A pane not painted or measured yet does not count.
 */
export function isPaneSeenInWindow(paneId: string, openPanes: readonly string[]): boolean {
  return isDashboardUncovered() && !modalOpen() && openPanes.includes(paneId) && panePaint(paneId) === 'shown';
}

/**
 * isPaneSeenInWindow for a conversation on either surface that can be seen
 * this way: a Dashboard pane, or Bot mode with nothing over the Bots area
 * (no shell layer, no other modal) and the conversation laid out on screen.
 * A conversation the Companion panel shows does not count, as before.
 */
export function isNodeSeenInWindow(nodeId: string, openPanes: readonly string[]): boolean {
  return isPaneSeenInWindow(nodeId, openPanes)
    || (isPageUncovered() && !modalOpen() && isInBotMode(nodeId) && botModePaint(nodeId) === 'shown');
}

/** The pane strip settles (a scroll, a resize) for this long before what it shows is measured. */
export const PANE_STRIP_SETTLE_MS = 300;
/** A second look after the layout changes, once the strip's open/close motion is over. */
const PANE_STRIP_RECHECK_MS = 1_000;

/**
 * Calls `look` once the pane strip has had time to settle: PANE_STRIP_SETTLE_MS
 * and PANE_STRIP_RECHECK_MS from now, and PANE_STRIP_SETTLE_MS after it last
 * moved (a strip scroll, `michi:dashboard-scroll`; a window resize; a size
 * change of the strip or its panes, such as a dragged pane width). The strip
 * is the Dashboard's or Bot mode's, whichever is up when it is called.
 * Returns the cleanup. Presence (usePanePresenceIntegration), useFailureSeen
 * and the hooks below measure what the strip shows on these beats.
 */
export function watchPaneStrip(look: () => void): () => void {
  const timers = [setTimeout(look, PANE_STRIP_SETTLE_MS), setTimeout(look, PANE_STRIP_RECHECK_MS)];
  let settling: ReturnType<typeof setTimeout> | null = null;
  const moved = () => {
    if (settling) clearTimeout(settling);
    settling = setTimeout(() => { settling = null; look(); }, PANE_STRIP_SETTLE_MS);
  };
  window.addEventListener('michi:dashboard-scroll', moved);
  window.addEventListener('resize', moved);
  // Bot mode's strip tells of its scroll itself; the Dashboard's sends the window event above.
  const botStrip = botModeStrip();
  botStrip?.addEventListener('scroll', moved, { passive: true });
  const strips = [document.querySelector<HTMLElement>('[data-pane-strip]'), botStrip].filter((strip): strip is HTMLElement => !!strip);
  const resizes = strips.length && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(moved) : null;
  if (resizes) {
    for (const strip of strips) {
      resizes.observe(strip);
      for (const pane of Array.from(strip.children)) resizes.observe(pane);
    }
  }
  return () => {
    for (const timer of timers) clearTimeout(timer);
    if (settling) clearTimeout(settling);
    window.removeEventListener('michi:dashboard-scroll', moved);
    window.removeEventListener('resize', moved);
    botStrip?.removeEventListener('scroll', moved);
    resizes?.disconnect();
  };
}

/**
 * The window shows the conversation: its pane is shown, the Companion panel
 * shows it (V, open on Chat), or Bot mode shows it on screen.
 */
export function isNodeShownInWindow(nodeId: string, openPanes?: readonly string[]): boolean {
  return isCompanionPanelShowing(nodeId) || isBotModeShowing(nodeId) || isPaneShownInWindow(nodeId, openPanes);
}

/** Counts the strip's beats (watchPaneStrip) while `watching`, starting over when `layout` changes. */
function useStripBeat(watching: boolean, layout: string): number {
  const [beat, setBeat] = useState(0);
  useEffect(() => {
    if (!watching) return undefined;
    return watchPaneStrip(() => setBeat((value) => value + 1));
  }, [watching, layout]);
  return beat;
}

/**
 * isNodeShownInWindow for a component that renders from it (the Needs you
 * notice leaves out what the window shows): the function is a new one
 * whenever its answers may have changed, so it belongs in a dependency list.
 * That is when the Dashboard comes or goes, the layout (`openPanes`, from
 * usePaneState), the Companion panel or what Bot mode has up changes, and on
 * the strip's beats while a strip is up.
 */
export function useNodeShownInWindow(openPanes: readonly string[]): (nodeId: string) => boolean {
  const dashboardVisible = usePanePresenceDashboardVisible();
  const inPanel = useCompanionPanelShownNodeIds();
  const inBotMode = useBotModeNodeIds();
  const beat = useStripBeat(dashboardVisible || inBotMode.length > 0, `${openPanes.join('\u0000')}\u0001${inBotMode.join('\u0000')}`);
  return useCallback(
    (nodeId: string) => isNodeShownInWindow(nodeId, openPanes),
    // Listed for what the rule reads outside React: each one changes its answers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [openPanes, dashboardVisible, inPanel, inBotMode, beat],
  );
}

/**
 * The conversations a surface other than a Dashboard pane shows now: the
 * Companion panel's (none, or V) and the ones Bot mode has on screen. The
 * window records their completions as seen while it is in front
 * (useShownNodesSeen): presence does not report the panel, and reports Bot
 * mode's only to a backend that takes presence.
 */
export function useSurfaceShownNodeIds(): readonly string[] {
  const inPanel = useCompanionPanelShownNodeIds();
  const inBotMode = useBotModeNodeIds();
  const beat = useStripBeat(inBotMode.length > 0, inBotMode.join('\u0000'));
  return useMemo(() => {
    const onScreen = botConversationsShownInWindow(inBotMode);
    return onScreen.length ? [...new Set([...inPanel, ...onScreen])] : inPanel;
    // A beat measures Bot mode's strip again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inPanel, inBotMode, beat]);
}
