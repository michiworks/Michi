import { useSyncExternalStore } from 'react';

/**
 * What the open Space page tells the topbar: its title for the breadcrumb,
 * its "Open beside chat" action and its ⋯ menu (Page actions), whose button
 * the top bar draws. Null while no Space page is open.
 */
export interface SpaceTopbarState {
  title: string;
  onOpenBeside: () => void;
  /** Opens the page's ⋯ menu under the top bar's button, or closes it. */
  onToggleActions?: (anchor: HTMLElement) => void;
  /** Whether that menu is open. */
  actionsOpen?: boolean;
}

let current: SpaceTopbarState | null = null;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const snapshot = () => current;

export function publishSpaceTopbar(next: SpaceTopbarState | null): void {
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

export function useSpaceTopbar(): SpaceTopbarState | null {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/**
 * The top bar's ⋯ button, for the page: its menu hangs from it, and a panel
 * the menu opened gives the keyboard back to it when it closes (ST-10).
 */
let actionsButton: HTMLElement | null = null;
export function setSpaceActionsButton(button: HTMLElement | null): void { actionsButton = button; }
export function spaceActionsButton(): HTMLElement | null { return actionsButton?.isConnected ? actionsButton : null; }
