import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DrawerShell, type DrawerShellProps } from '../../ui/DrawerShell';
import { shallowArrayEqual, useChatProjects, useNodesSelector } from '../../../state/chatStore';
import type { ChatNodeState } from '../../../state/chatTypes';
import { findTreeIdForNode } from '../../../state/tree';
import { threadConversationIds } from '../../../state/backgroundWork';
import { openedWork } from '../../../state/needsYou';
import { useOptionalWorkflowDomain } from '../../../state/workflowDomain';
import { useOptionalRunsDomain } from '../../../state/runsDomain';
import { AgentInside } from './AgentInside';
import type { OpenBackgroundWorkDetail } from './backgroundWorkEvents';
import { CommandInside } from './CommandInside';
import { InsideContext, type InsideEntry, type InsideValue } from './insideContext';
import { ScopeMenu, type WorkScope } from './ScopeMenu';
import { newWorkflowMemory, RunStepActions, WorkflowInside, WorkflowStepInside, type WorkflowMemory } from './WorkflowInside';
import type { BranchFocus } from './MultiModelInside';
import { itemKey, type WorkRef } from './workKeys';
import { FOLDED, newListMemory, WorkList, type ListFolds } from './WorkList';
import './backgroundWork.css';

/**
 * Background work: what a conversation's agents, workflows and commands are
 * doing, in a right drawer of levels. It opens on the list (WorkList) and a
 * click goes inside an item, which takes the whole drawer; "‹ All" goes back
 * to the list as it was left. A request that names an item lands inside it.
 * Opened only by a user click; live while open.
 */

const DRAWER_WIDTH = 560;

/** One level in: what it shows, and the name of the level it was entered from. */
interface Level { entry: InsideEntry; from: string }

function levelsOf(request: OpenBackgroundWorkDetail): readonly Level[] {
  return request.focus ? [{ entry: { at: 'item', ref: { nodeId: request.nodeId, focus: request.focus } }, from: 'All' }] : [];
}

function entryKey(entry: InsideEntry): string {
  return entry.at === 'item' ? itemKey(entry.ref.nodeId, entry.ref.focus) : JSON.stringify([entry.nodeId, 'step', entry.runKey, entry.stepId]);
}

/** Everything one open request starts afresh. */
function newVisit(requestSeq: number) {
  return { seq: requestSeq, list: newListMemory(), workflows: new Map<string, WorkflowMemory>() };
}

export interface BackgroundWorkDrawerProps extends Pick<DrawerShellProps, 'open' | 'onClose' | 'motion' | 'onPresenceChange'> {
  /** Closes the drawer in one frame, once a chat or pane opened from it shows (TR-39). */
  closeAtOnce?: () => void;
  request: OpenBackgroundWorkDetail;
  /** Bumps on every open request, so opening again re-applies its focus. */
  requestSeq: number;
}

export default function BackgroundWorkDrawer({ open, onClose, closeAtOnce = onClose, motion, onPresenceChange, request, requestSeq }: BackgroundWorkDrawerProps) {
  const { activeProject } = useChatProjects();
  const workspaceId = activeProject?.id;
  const [scope, setScope] = useState<WorkScope>('conversation');
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);
  const [folds, setFolds] = useState<ListFolds>(FOLDED);
  const [levels, setLevels] = useState(() => levelsOf(request));
  const [visit, setVisit] = useState(() => newVisit(requestSeq));
  // Menus of the item inside that are open: Escape is theirs while any is.
  const [menus, setMenus] = useState(0);
  if (visit.seq !== requestSeq) {
    setVisit(newVisit(requestSeq));
    setScope('conversation');
    setScopeMenuOpen(false);
    setFolds(FOLDED);
    setLevels(levelsOf(request));
  }

  // Keep the workspace's workflow runs, and its Run tree, live while the drawer is open.
  const subscribeWorkspace = useOptionalWorkflowDomain()?.subscribeWorkspace;
  const subscribeRunTree = useOptionalRunsDomain()?.subscribeWorkspace;
  useEffect(() => (open && workspaceId ? subscribeWorkspace?.(workspaceId) : undefined), [open, workspaceId, subscribeWorkspace]);
  useEffect(() => (open && workspaceId ? subscribeRunTree?.(workspaceId) : undefined), [open, workspaceId, subscribeRunTree]);

  // The thread of the requested conversation, whichever thread is active.
  const homeNodeId = request.nodeId;
  const rootNodeId = useMemo(() => {
    if (!activeProject) return null;
    const treeId = findTreeIdForNode(homeNodeId, activeProject);
    return activeProject.trees.find((tree) => tree.id === treeId)?.rootNodeId ?? null;
  }, [activeProject, homeNodeId]);
  const edges = activeProject?.edges;
  const threadIds = useNodesSelector(
    useCallback((nodes: Record<string, ChatNodeState>) => threadConversationIds(rootNodeId, edges ?? [], nodes), [rootNodeId, edges]),
    shallowArrayEqual,
  );
  const nodeIds = useMemo(() => (scope === 'thread' ? threadIds : [homeNodeId]), [scope, threadIds, homeNodeId]);

  // Listed whatever turn they ran in: what the request names, and what was gone into from the list.
  const { focus, subagentIds } = request;
  const kept = useMemo<WorkRef[]>(() => [
    ...(focus ? [{ nodeId: homeNodeId, focus }] : []),
    ...(subagentIds ?? []).map((sessionId) => ({ nodeId: homeNodeId, focus: { kind: 'subagent', sessionId } as const })),
  ], [focus, subagentIds, homeNodeId]);

  const level = levels[levels.length - 1];
  const enter = useCallback((entry: InsideEntry, from: string) => setLevels((current) => [...current, { entry, from }]), []);
  const openItem = useCallback((ref: WorkRef) => enter({ at: 'item', ref }, 'All'), [enter]);
  const openRun = useCallback((nodeId: string, sessionId: string) => openItem({ nodeId, focus: { kind: 'subagent', sessionId } }), [openItem]);
  const back = useCallback(() => setLevels((current) => current.slice(0, -1)), []);

  // Seen while it is shown: what ends meanwhile does not then ask to be looked at.
  const shownKey = level && entryKey(level.entry);
  useEffect(() => {
    if (!shownKey) return;
    openedWork.mark(shownKey);
    visit.list.left = shownKey;
    return () => openedWork.mark(shownKey);
  }, [shownKey, visit]);

  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useLevelFocus(slot, levels.length, requestSeq);
  const inside = useMemo<InsideValue>(() => ({
    slot, enter, close: closeAtOnce, onMenuOpenChange: (value) => setMenus((count) => count + (value ? 1 : -1)),
  }), [slot, enter, closeAtOnce]);
  const branch = useMemo<BranchFocus | undefined>(() => (focus?.kind === 'workflow' && focus.threadKey !== undefined
    ? { threadKey: focus.threadKey, step: focus.step, seq: requestSeq } : undefined), [focus, requestSeq]);

  return (
    <DrawerShell
      open={open} onClose={onClose} motion={motion} onPresenceChange={onPresenceChange}
      title="Background work" width={DRAWER_WIDTH} closeOnEscape={menus === 0} phoneClose
      onBack={level ? back : undefined} backLabel={level?.from}
      headerActions={(
        <>
          <span ref={setSlot} className="bgw-actions" />
          {!level && threadIds.length > 1 && <ScopeMenu scope={scope} onChange={setScope} open={scopeMenuOpen} onOpenChange={setScopeMenuOpen} />}
        </>
      )}
    >
      <InsideContext.Provider value={inside}>
        <div data-testid="background-work-body" className="bgw">
          {level
            ? <Inside key={shownKey} entry={level.entry} workspaceId={workspaceId} workflows={visit.workflows} branch={levels.length === 1 ? branch : undefined} />
            : <WorkList key={visit.seq} nodeIds={nodeIds} homeNodeId={homeNodeId} workspaceId={workspaceId} scope={scope} memory={visit.list} kept={kept}
              folds={folds} onFolds={setFolds} onOpen={openItem} onOpenRun={openRun} onClose={closeAtOnce} />}
        </div>
      </InsideContext.Provider>
    </DrawerShell>
  );
}

/** The control pressed left with its level: focus goes to the way back, or into the drawer on the list (whose row takes it first). */
function useLevelFocus(slot: HTMLElement | null, depth: number, requestSeq: number) {
  const last = useRef({ depth, requestSeq });
  useEffect(() => {
    const before = last.current;
    last.current = { depth, requestSeq };
    if (before.depth === depth || before.requestSeq !== requestSeq) return;
    const panel = slot?.closest<HTMLElement>('[role="dialog"]');
    if (!panel || (document.activeElement !== panel && panel.contains(document.activeElement))) return;
    (panel.querySelector<HTMLElement>('.drawer-shell-level') ?? panel).focus({ preventScroll: true });
  }, [slot, depth, requestSeq]);
}

function Inside({ entry, workspaceId, workflows, branch }: { entry: InsideEntry; workspaceId: string | undefined; workflows: Map<string, WorkflowMemory>; branch?: BranchFocus }) {
  if (entry.at === 'step') return <WorkflowStepInside runKey={entry.runKey} stepId={entry.stepId} />;
  const { ref: { nodeId, focus }, step } = entry;
  if (focus.kind === 'subagent') return <AgentInside nodeId={nodeId} sessionId={focus.sessionId} actions={step && <RunStepActions {...step} />} gone={step && <WorkflowStepInside {...step} />} />;
  if (focus.kind === 'command') return workspaceId ? <CommandInside workspaceId={workspaceId} nodeId={nodeId} taskId={focus.taskId} /> : null;
  let memory = workflows.get(focus.runKey);
  if (!memory) workflows.set(focus.runKey, memory = newWorkflowMemory());
  return <WorkflowInside nodeId={nodeId} runKey={focus.runKey} memory={memory} focus={branch} />;
}
