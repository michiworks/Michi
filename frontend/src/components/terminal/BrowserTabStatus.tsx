import { useEffect, useRef, useState } from 'react';
import { useChatProjects } from '../../state/chatStore';
import { useCompanionTopbarCount } from '../../state/companion/companionStore';
import { isSystemWorkspace } from '../../state/assistant/systemWorkspace';
import { useWorkspaceTurnRunning } from '../../state/nodeStatusHooks';
import { getElectron } from '../../lib/electronBridge';
import { pagePreviewRoute } from '../../lib/pagePreviewRoute';
import { faviconLink, faviconMarkColors, statusFaviconsFor, type FaviconMarkColors } from '../../lib/statusFavicon';

/**
 * What the browser tab shows: something waits for the user (the Topbar
 * badge's count), else a turn of the active workspace runs, else idle.
 * Waiting wins over running.
 */
export type BrowserTabState = 'waiting' | 'running' | 'idle';

/** The tab's name with no workspace of the user's open. */
const NO_WORKSPACE_TITLE = 'Michi';

/** `(N) <workspace>` while N things wait for the user, else `<workspace>`; `Michi` with no workspace. */
export function browserTabTitle(workspaceName: string | null | undefined, waiting: number): string {
  const name = workspaceName?.trim() || NO_WORKSPACE_TITLE;
  return waiting > 0 ? `(${waiting}) ${name}` : name;
}

export function browserTabState(waiting: number, running: boolean): BrowserTabState {
  if (waiting > 0) return 'waiting';
  return running ? 'running' : 'idle';
}

/**
 * The tab status belongs to a browser tab of the app shell. Electron keeps
 * its window title: macOS draws no title bar, the tray icon already shows
 * that something waits, and no tab shows the favicon. A page preview names
 * its own tab (PagePreview).
 */
export function browserTabStatusApplies(): boolean {
  return !getElectron() && !pagePreviewRoute(window.location.search);
}

/**
 * Writes `title` to the document and marks the favicon for `state`, while
 * `enabled`. Unmounting puts back the title and icon it found (the landing
 * page after sign-out). Only the document's title and icon are written.
 */
export function useBrowserTabStatus(title: string, state: BrowserTabState, colors: FaviconMarkColors, enabled: boolean): void {
  const { waiting, running, halo } = colors;
  /** index.html's icon: its href attribute to restore, and the URL to draw from. */
  const plainIcon = useRef<{ link: HTMLLinkElement; href: string; src: string } | null>(null);

  // Declared first, so it reads the document before the effects below write to it.
  useEffect(() => {
    if (!enabled) return;
    const titleBefore = document.title;
    const link = faviconLink();
    const href = link?.getAttribute('href');
    plainIcon.current = link && href ? { link, href, src: link.href } : null;
    return () => {
      document.title = titleBefore;
      const plain = plainIcon.current;
      if (plain && plain.link.getAttribute('href') !== plain.href) plain.link.setAttribute('href', plain.href);
      plainIcon.current = null;
    };
  }, [enabled]);

  useEffect(() => {
    if (enabled && document.title !== title) document.title = title;
  }, [enabled, title]);

  useEffect(() => {
    const plain = plainIcon.current;
    if (!enabled || !plain) return;
    const show = (href: string) => {
      if (plain.link.getAttribute('href') !== href) plain.link.setAttribute('href', href);
    };
    if (state === 'idle') {
      show(plain.href);
      return;
    }
    let current = true;
    void statusFaviconsFor(plain.src).href(state, { waiting, running, halo }).then((href) => {
      if (current && href) show(href);
    });
    return () => { current = false; };
  }, [enabled, state, waiting, running, halo]);
}

/**
 * The browser tab names the active workspace and shows when Michi waits for
 * the user or is running, so several Michi tabs tell apart. It renders
 * nothing and only reads state: a background stream never moves focus or
 * the active tree. `tokens` are the palette's CSS variables (cssVarsFor).
 */
export function BrowserTabStatus({ tokens }: { tokens: Readonly<Record<string, string>> }) {
  const [enabled] = useState(browserTabStatusApplies);
  const { activeProject } = useChatProjects();
  // The assistant's hidden workspace is not one of the user's (systemWorkspace.ts).
  const workspace = activeProject && !isSystemWorkspace(activeProject) ? activeProject : null;
  const waiting = useCompanionTopbarCount();
  const running = useWorkspaceTurnRunning(workspace?.id);
  useBrowserTabStatus(
    browserTabTitle(workspace?.name, waiting),
    browserTabState(waiting, running),
    faviconMarkColors(tokens),
    enabled,
  );
  return null;
}
