import { useEffect, useRef } from 'react';
import { activeTreeRootNodeId, useChatActions, useChatPanes, useChatProjects } from './chatStore';
import { paneSlotKey } from './paneState';
import { findTreeIdForNode } from './tree';
import { boundReviewPaneId } from './boundReviewPanes';
import { planPhonePaneBudget } from './phonePaneBudget';

/** Owned by TerminalShell, including while Map hides the Dashboard. */
export function usePhonePaneLifecycle(phone: boolean) {
  const { activeProject } = useChatProjects();
  const { openPanes, tabPanes, focusedPane } = useChatPanes();
  const { closePane, openPane } = useChatActions();
  const histories = useRef(new Map<string, string[]>());
  const panes = tabPanes ?? openPanes;
  const scope = activeProject ? paneSlotKey(activeProject.id, activeProject.activeTreeId) : null;
  useEffect(() => {
    if (!scope || !activeProject) return;
    const recent = histories.current.get(scope) ?? [];
    const plan = planPhonePaneBudget({
      recent, openPanes: panes, focused: focusedPane,
      // Closing a chat also closes its bound Review, which the budget must preserve.
      evictable: id => !!activeProject.activeTreeId
        && findTreeIdForNode(id, activeProject) === activeProject.activeTreeId
        && !panes.includes(boundReviewPaneId(id)),
    });
    // Remember touches on desktop too, without closing any of its panes.
    histories.current.set(scope, plan.recent);
    if (!phone) return;
    for (const id of plan.close) closePane(id, 'phone-budget');
    if (!panes.length && recent.length) {
      const root = activeTreeRootNodeId(activeProject);
      if (root) openPane(root);
    }
  }, [phone, scope, activeProject, panes, focusedPane, closePane, openPane]);
}
