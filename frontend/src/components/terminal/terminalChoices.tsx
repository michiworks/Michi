import React, { useEffect, useMemo, useState } from 'react';
import type { TerminalListResponse, TerminalSummary } from 'michi-shared';
import { useChatPanes } from '../../state/chatStore';
import type { TerminalPaneItem } from '../../state/paneItems';
import type { TerminalTarget } from '../../state/terminalTarget';
import { listTerminals } from '../../services/api/terminals';

/** The backend terminals this workspace can use, when it uses them (state/terminalTarget.ts). */
function useBackendTerminals(connectionId: string | null): TerminalListResponse | null {
  const [list, setList] = useState<TerminalListResponse | null>(null);
  useEffect(() => {
    setList(null);
    if (connectionId === null) return;
    const controller = new AbortController();
    listTerminals(connectionId, controller.signal).then(setList, (error: unknown) => {
      if (!controller.signal.aborted) setList({ available: false, reason: 'unsupported', message: error instanceof Error ? error.message : 'Terminals are unavailable.', terminals: [] });
    });
    return () => controller.abort();
  }, [connectionId]);
  return list;
}

/**
 * What a new Terminal can be here, for PaneChooser and the phone title menu:
 * off (with the backend's reason) when the backend has none for this window,
 * and the running terminals that no pane of this window shows. A null target
 * asks nothing. The list is read once per mount, as the chooser opens; until
 * it arrives, loading is true and neither off nor the backend's terminals is known.
 */
export function useTerminalChoices(target: TerminalTarget | null) {
  const { paneItems = {}, openPanes, tabPanes } = useChatPanes();
  const backendConnectionId = target?.transport === 'backend' ? target.connectionId : null;
  const backendTerminals = useBackendTerminals(backendConnectionId);
  const loading = backendConnectionId !== null && backendTerminals === null;
  const terminalOff = backendConnectionId !== null && backendTerminals !== null && !backendTerminals.available ? backendTerminals : null;

  const detachedTerminals = useMemo(() => {
    // In single-page mode openPanes holds only the tab on screen; the other tabs are open too (paneState.ts).
    const open = new Set(tabPanes ?? openPanes);
    return Object.values(paneItems).filter(
      (entry): entry is TerminalPaneItem => entry.kind === 'terminal' && !open.has(entry.id),
    );
  }, [paneItems, openPanes, tabPanes]);

  // Terminals the backend runs that no pane of this window holds: another
  // window's, or ones whose pane this window lost (a reload of another tab).
  const otherTerminals = useMemo((): TerminalSummary[] => {
    if (!backendTerminals?.available) return [];
    const held = new Set(Object.values(paneItems).flatMap((entry) => entry.kind === 'terminal' ? [entry.surfaceId] : []));
    return backendTerminals.terminals.filter((terminal) => !held.has(terminal.terminalId));
  }, [backendTerminals, paneItems]);

  return { backendConnectionId, loading, terminalOff, detachedTerminals, otherTerminals };
}

/** Why Terminal is off here, under the choice that names it. */
export function TerminalOffNote({ off, style, ...rest }: { off: TerminalListResponse } & Omit<React.HTMLAttributes<HTMLDivElement>, 'role' | 'children'>) {
  return (
    // The backend's reason can name a folder longer than the pane is wide.
    <div role="note" {...rest} style={{ overflowWrap: 'anywhere', ...style }}>
      {off.reason === 'phone-off'
        ? <>Terminals run on the machine Michi runs on, with your account, so the phone access link can&apos;t open them unless you allow it. Turn on <strong>Settings › Phone access › Terminal</strong> on your computer.</>
        : off.message}
    </div>
  );
}
