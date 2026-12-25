import { useCallback } from 'react';
import type { CompanionItemDto } from 'michi-shared';
import { markCompanionItemsSeen } from '../../../state/companion/companionStore';
import { closeCompanionPanel } from '../../../state/companion/companionPanel';
import { companionScheduledRunTarget } from '../../../state/companion/companionToday';
import { noteCompanionTodayItemOpened } from '../../../state/companion/companionTodayLine';
import { requestOpenScheduledRun } from '../../../state/attentionOpenRequests';
import { showPeerApproval } from '../../../state/peerApprovals';
import { useOpenCompanionTarget } from './companionTargets';

/** After `count` frames: what a reveal set in motion (the workspace it switched to) has rendered. */
function nextFrames(count: number): Promise<void> {
  return new Promise((resolve) => {
    const step = (left: number) => (left <= 0 ? resolve() : requestAnimationFrame(() => step(left - 1)));
    step(count);
  });
}

/**
 * How a Today item opens, the one path: a row's click in the panel and the
 * line's previous and next (CompanionTodayLine) both call it. `narrow` is the
 * panel over the page (the phone layout), where opening an item closes it.
 * Each open is noted for the line, with the conversation it opened in.
 */
export function useOpenCompanionItem(narrow: boolean): (item: CompanionItemDto) => void {
  const openTarget = useOpenCompanionTarget();
  return useCallback((item: CompanionItemDto) => {
    if (item.status === 'new') markCompanionItemsSeen([{ id: item.id, version: item.version }]);
    // A new thread another machine asks to start: no conversation yet, so the corner card that answers it comes up.
    if (typeof item.facts.peerApproval === 'string') {
      if (narrow) closeCompanionPanel();
      noteCompanionTodayItemOpened(item, null);
      showPeerApproval(item.facts.peerApproval);
      return;
    }
    const scheduled = companionScheduledRunTarget(item);
    if (scheduled) {
      if (narrow) closeCompanionPanel();
      noteCompanionTodayItemOpened(item, null);
      requestOpenScheduledRun(scheduled);
      return;
    }
    if (!item.target) return;
    const target = item.target;
    // Over the page in a narrow window an item closes the panel, a link here and a
    // conversation as it opens (revealNode); Settings opens above it and a tab in it.
    if (narrow && target.kind === 'url') closeCompanionPanel();
    // What Michi found for it opens beside it (owner, 2026-11-23, Q6): its conversation first, in its
    // workspace, then the item's own page, which opens in that workspace's browser pane.
    const work = item.work;
    if (!narrow && work && work.state !== 'running' && target.kind !== 'companion' && target.kind !== 'settings') {
      noteCompanionTodayItemOpened(item, work.nodeId);
      void (async () => {
        await openTarget({ kind: 'node', workspaceId: work.workspaceId, nodeId: work.nodeId });
        await nextFrames(2);
        await openTarget(target);
      })();
      return;
    }
    noteCompanionTodayItemOpened(item, target.kind === 'node' ? target.nodeId : null);
    void openTarget(target);
  }, [narrow, openTarget]);
}
