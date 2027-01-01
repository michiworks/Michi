import { useCallback, useEffect, useState } from 'react';

const OPEN_PANE_FIND = 'michi:open-pane-find';

/** Opens find in a pane: ⌘F's, in the focused one (TerminalShell), and a File pane's menu. */
export function openPaneFind(nodeId: string): void {
  window.dispatchEvent(new CustomEvent(OPEN_PANE_FIND, { detail: { nodeId } }));
}

/**
 * Whether find is open in this pane. Each ask opens it, or, while it is open,
 * bumps `focusNonce` so PaneFind takes the focus again. It closes with the
 * pane's focus.
 */
export function usePaneFindCommand(nodeId: string, focused: boolean) {
  const [open, setOpen] = useState(false);
  const [focusNonce, setFocusNonce] = useState(0);
  useEffect(() => {
    const onOpen = (event: Event) => {
      const detail = (event as CustomEvent).detail as { nodeId?: string };
      if (detail?.nodeId !== nodeId) return;
      setOpen(true);
      setFocusNonce((n) => n + 1);
    };
    window.addEventListener(OPEN_PANE_FIND, onOpen as EventListener);
    return () => window.removeEventListener(OPEN_PANE_FIND, onOpen as EventListener);
  }, [nodeId]);
  useEffect(() => {
    if (!focused && open) setOpen(false);
  }, [focused, open]);
  const close = useCallback(() => setOpen(false), []);
  return { open, focusNonce, close };
}
