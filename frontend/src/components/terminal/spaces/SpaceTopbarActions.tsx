import React from 'react';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { setSpaceActionsButton, useSpaceTopbar } from '../../../state/pages/spaceTopbar';
import { openNewChatSheet, useCurrentSpaceScope } from '../../../state/spaceConversations/store';
import type { PageId } from '../../../state/commands';
import { TopbarIconButton } from '../TopbarIconButton';
import { ColumnsIcon, MessageSquarePlusIcon, MoreIcon } from '../icons';

/**
 * Spaces actions, three icons always shown, left of the agent's button (owner
 * 2026-12-23): Start a task opens the sheet on the page on screen; a page (not
 * a home) opens beside the chat; ⋯ is the page's own menu (Page actions, with
 * Page settings in it), which the page draws under this button. A phone shows
 * one pane at a time, so it has no beside. The agent is the Topbar's one
 * <name> button, as in every area (DESIGN-v2 §1.2).
 */
export function SpaceTopbarActions({ page }: { page: PageId }) {
  const space = useSpaceTopbar();
  const scope = useCurrentSpaceScope();
  const phone = usePhoneLayout();
  const beside = page === 'space' && !phone ? space?.onOpenBeside : undefined;
  const toggleActions = page === 'space' ? space?.onToggleActions : undefined;
  const actionsRef = React.useRef<HTMLButtonElement | null>(null);
  const holdActions = React.useCallback((button: HTMLButtonElement | null) => { actionsRef.current = button; setSpaceActionsButton(button); }, []);
  if (!scope && !beside && !toggleActions) return null;
  return (
    <span className="space-topbar-actions">
      {scope && (
        <TopbarIconButton onClick={() => openNewChatSheet()} active={false} label="Start a task from this page" tooltip="Start a task" className="topbar-start-task">
          <MessageSquarePlusIcon />
        </TopbarIconButton>
      )}
      {beside && (
        <TopbarIconButton onClick={beside} label="Open beside chat" tooltip="Open beside chat" className="topbar-space-action">
          <ColumnsIcon />
        </TopbarIconButton>
      )}
      {toggleActions && (
        <TopbarIconButton buttonRef={holdActions} onClick={() => { if (actionsRef.current) toggleActions(actionsRef.current); }} hasPopup="menu" expanded={!!space?.actionsOpen}
          label="Page actions" tooltip="Page actions" className="topbar-space-action">
          <MoreIcon />
        </TopbarIconButton>
      )}
    </span>
  );
}
