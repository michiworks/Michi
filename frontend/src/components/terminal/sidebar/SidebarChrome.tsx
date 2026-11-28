import React, { useCallback, useId } from 'react';
import { useChatProjects } from '../../../state/chatStore';
import type { ChatNodeState } from '../../../state/chatTypes';
import { usePrefs } from '../../../state/prefs';
import { countUnread } from '../../../state/sidebarSelectors';
import { useUnreadSelector } from '../../../state/nodeStatusHooks';
import { useVisibleRemoteRecoveryIssues, type RemoteRecoveryIssue } from '../../../state/remoteRecovery';
import { kbd } from '../../../lib/platform';
import { HoverTip } from '../../ui/Popover';
import { OPEN_SETTINGS_SECTION_EVENT } from '../scheduled/metaAgent/metaAgentNav';
import { SearchIcon } from '../icons';
import { tabStripKeyTarget } from '../tabKeys';

const VIEWS = [
  { view: 'structure', label: 'By project' },
  { view: 'activity', label: 'Recent' },
] as const;

/** The panel the view tabs control; its id comes from SidebarViewTabs. */
export function SidebarViewPanel({ tabsId, children }: { tabsId: string; children: React.ReactNode }) {
  const { prefs } = usePrefs();
  return (
    <div className="sidebar-view-panel" role="tabpanel" id={`${tabsId}-panel`} aria-labelledby={`${tabsId}-${prefs.sidebarView}`}>
      {children}
    </div>
  );
}

/**
 * By project / Recent: the sidebar's two views (the `sidebarView` pref, also
 * ⌥⌘U). Recent carries the unread count, so a finished reply is findable
 * from either view. It counts only what Recent lists (selectUnreadTotal).
 * In the narrow drawer, Search sits at the row's right end so the drawer
 * doesn't repeat the Topbar's New chat (+) button on a separate row.
 */
export function SidebarViewTabs({ id, onOpenPalette, searchDisabled = false }: {
  id: string;
  onOpenPalette?: () => void;
  searchDisabled?: boolean;
}) {
  const { prefs, setPref } = usePrefs();
  const { projects, focusedNodeId } = useChatProjects();
  // Walks only the workspaces holding an unread candidate (selectUnreadTotal).
  const unreadSelector = useCallback(
    (nodes: Record<string, ChatNodeState>, candidates: ReadonlySet<string> | null) => countUnread(projects, nodes, focusedNodeId, candidates),
    [projects, focusedNodeId],
  );
  const unread = useUnreadSelector(unreadSelector);
  const select = (view: (typeof VIEWS)[number]['view'], focus = false) => {
    if (prefs.sidebarView !== view) setPref('sidebarView', view);
    if (focus) document.getElementById(`${id}-${view}`)?.focus();
  };
  return (
    <div className="sidebar-view-bar">
      <div className="sidebar-view-tabs" role="tablist" aria-label="Sidebar view">
        {VIEWS.map(({ view, label }, index) => {
          const selected = prefs.sidebarView === view;
          const count = view === 'activity' && unread > 0 ? unread : 0;
          return (
            <button
              key={view}
              id={`${id}-${view}`}
              type="button"
              role="tab"
              className="t-underline-tab sidebar-view-tabs__tab"
              aria-label={count ? `${label}, ${count} unread` : undefined}
              aria-selected={selected}
              aria-controls={`${id}-panel`}
              tabIndex={selected ? 0 : -1}
              onClick={() => select(view)}
              onKeyDown={(event) => {
                const next = tabStripKeyTarget(event, index, VIEWS.length);
                if (next === null) return;
                event.preventDefault();
                select(VIEWS[next].view, true);
              }}
            >
              {label}
              {count > 0 && <span className="sidebar-view-tabs__count" aria-hidden="true">{count > 9 ? '9+' : count}</span>}
            </button>
          );
        })}
      </div>
      {onOpenPalette && (
        <HoverTip label="Search" kbd={kbd('mod', 'K')} disabled={searchDisabled}>
          <button
            type="button"
            className="t-icon-btn sidebar-view-search"
            aria-label="Search"
            disabled={searchDisabled}
            onClick={onOpenPalette}
          >
            <SearchIcon />
          </button>
        </HoverTip>
      )}
    </div>
  );
}

/** A stable id for one sidebar's tabs and the panel they control. */
export function useSidebarViewTabsId(): string {
  return `sidebar-view-${useId().replace(/[^\w-]/g, '')}`;
}

function offlineLabel(issues: readonly RemoteRecoveryIssue[]): string {
  return issues.length === 1 ? `${issues[0].name} offline` : `${issues.length} machines offline`;
}

/** Opens Settings on the Machines page (TerminalShell listens). */
function openMachinesSettings(): void {
  window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_SECTION_EVENT, { detail: { section: 'machines' } }));
}

/**
 * The sidebar foot: a remote machine that went offline or failed to connect,
 * once it has stayed that way past the recovery grace period (the same issues
 * the topbar's recovery button reports). Nothing while every machine is fine.
 */
export function SidebarConnectionChip() {
  const issues = useVisibleRemoteRecoveryIssues();
  if (issues.length === 0) return null;
  const label = offlineLabel(issues);
  return (
    <div className="sidebar-foot">
      <button
        type="button"
        className="sidebar-conn-chip"
        aria-label={`${label}, open Machines settings`}
        aria-haspopup="dialog"
        title={issues.map((issue) => issue.diagnostic.message || issue.name).join('\n')}
        onClick={openMachinesSettings}
      >
        <span className="sidebar-conn-chip__dot" aria-hidden="true" />
        <span className="sidebar-conn-chip__label">{label}</span>
      </button>
    </div>
  );
}
