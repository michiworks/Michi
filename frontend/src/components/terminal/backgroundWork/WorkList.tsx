import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { isTerminalRunStatus } from 'michi-shared';
import { chatLabel, shallowArrayEqual, useNodesSelector } from '../../../state/chatStore';
import type { ChatNodeState } from '../../../state/chatTypes';
import { selectBackgroundWork } from '../../../state/backgroundWork';
import { conversationTurn, needsYou, openedWork } from '../../../state/needsYou';
import { useOptionalAgentDomain } from '../../../state/agentDomain';
import { agentResourceKey } from '../../../state/agentIdentity';
import { useBackgroundSubagentLiveness, useBackgroundTasks, useWorkflowRunsForNodes } from '../../../state/workflowDomain';
import { useRunIndex, type RunIndex } from '../../../state/runsDomain';
import { SkeletonList } from '../../ui/Loading';
import { agentRunIdentityOfSession } from '../agentRuns/agentRunSubagent';
import type { LocatedAgentRun } from '../agentRuns/agentRunSelectors';
import { hasWorktreeChanges, useRunsWithChanges } from '../agentRuns/runChanges';
import { useConversationAgentRunsLookup } from '../agentRuns/useConversationAgentRuns';
import { CheckIcon, TurningChevronRightIcon } from '../icons';
import { NeedsYouCard } from './NeedsYouCard';
import { NestedWorkRows } from './NestedWorkRows';
import { runsNestedUnderCards, workflowCardDraws } from './runNesting';
import { WorkClock } from './workClock';
import { workItems, workSections, type WorkItem } from './workItems';
import { itemKey, keepByNode, type WorkRef } from './workKeys';
import { useFocusRow, WorkListRow } from './WorkListRow';

/** Running rows before "N more"; one more than this shows them all. */
const ROWS_SHOWN = 6;

/** Which folds of the list are open. */
export interface ListFolds { more: boolean; done: boolean }
export const FOLDED: ListFolds = { more: false, done: false };

/** What the list keeps while the drawer is on another level, and across renders. */
export interface ListMemory {
  /** Every item listed since the drawer was opened: it stays listed (selectBackgroundWork's keep). */
  listed: Map<string, WorkRef>;
  /** Items that ran, or needed the person, while it was open: done, they stay in view. */
  watched: Set<string>;
  scrollTop: number;
  /** The item left from last, whose row takes focus. */
  left: string | null;
}

export function newListMemory(): ListMemory {
  return { listed: new Map(), watched: new Set(), scrollTop: 0, left: null };
}

const NO_IDS: ReadonlySet<string> = new Set();

/** The same set as before while its members are, so memoized rows keep still. */
function useStableSet(next: ReadonlySet<string>): ReadonlySet<string> {
  const last = useRef(next);
  if (last.current !== next && (last.current.size !== next.size || [...next].some((id) => !last.current.has(id)))) last.current = next;
  return last.current;
}

function sameItem(a: WorkItem, b: WorkItem): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof WorkItem>;
  // Its key says what its ref does.
  keys.delete('ref');
  return [...keys].every((key) => a[key] === b[key]);
}

/** Each item as it was while nothing it shows changed, so an agent's event renders its own row or card only. */
function useStableItems(next: readonly WorkItem[]): readonly WorkItem[] {
  const last = useRef(new Map<string, WorkItem>());
  return useMemo(() => {
    const items = next.map((item) => {
      const before = last.current.get(item.key);
      return before && sameItem(before, item) ? before : item;
    });
    last.current = new Map(items.map((item) => [item.key, item]));
    return items;
  }, [next]);
}

/** Runs above one that still runs: they keep their place among the running ones, so it keeps its own under them. */
function runsAboveRunning(index: RunIndex | null, ownPlace: ReadonlySet<string>): ReadonlySet<string> {
  if (!index) return NO_IDS;
  const above = new Set<string>();
  for (const run of Object.values(index.byId)) {
    if (isTerminalRunStatus(run.status) || ownPlace.has(run.id)) continue;
    let parent = run.parentRunId;
    while (parent !== null && !above.has(parent)) {
      above.add(parent);
      parent = index.byId[parent]?.parentRunId ?? null;
    }
  }
  return above;
}

function useWorkSections({ nodeIds, homeNodeId, workspaceId, memory, kept }: {
  nodeIds: readonly string[];
  /** The conversation the drawer was opened on: only another one's items say whose they are. */
  homeNodeId: string;
  workspaceId: string | undefined;
  memory: ListMemory;
  kept: readonly WorkRef[];
}) {
  const selectNodes = useCallback((nodes: Record<string, ChatNodeState>) => nodeIds.flatMap((id) => {
    const node = nodes[id];
    return node && !node.deletedAt && node.kind === 'chat' ? [node] : [];
  }), [nodeIds]);
  const nodes = useNodesSelector(selectNodes, shallowArrayEqual);
  const runs = useWorkflowRunsForNodes(nodeIds);
  // Which background agents a live process still tracks (same feed).
  const liveness = useBackgroundSubagentLiveness();
  const backgroundTasks = useBackgroundTasks();
  const agentRuns = useConversationAgentRunsLookup();
  const located = useOptionalAgentDomain()?.state.runs;
  const runIndex = useRunIndex(workspaceId);
  const opened = useSyncExternalStore(openedWork.subscribe, openedWork.version);

  const works = useMemo(() => {
    const keep = keepByNode([...memory.listed.values(), ...kept]);
    return nodes.map((node) => selectBackgroundWork(node, runs, keep.get(node.nodeId), liveness(node.projectId, node.nodeId), backgroundTasks(node.projectId, node.nodeId), agentRuns(node)));
  }, [nodes, runs, liveness, backgroundTasks, agentRuns, memory, kept]);

  // Only a Run whose changes would make a card is asked for them.
  const candidates = useMemo(() => {
    void opened;
    const found: LocatedAgentRun[] = [];
    nodes.forEach((node, index) => {
      const turn = conversationTurn(node);
      for (const { subagent, active } of works[index].subagents) {
        const identity = active ? null : agentRunIdentityOfSession(subagent.sessionId);
        const resource = identity && located?.[agentResourceKey(identity)];
        if (!resource || !hasWorktreeChanges(resource)) continue;
        const openedAt = openedWork.at(itemKey(node.nodeId, { kind: 'subagent', sessionId: subagent.sessionId }));
        if (needsYou({ changes: true, endedAt: subagent.endedAt, openedAt }, turn)) found.push(resource);
      }
    });
    return found;
  }, [nodes, works, located, opened]);
  const withChanges = useRunsWithChanges(candidates);

  const items = useStableItems(useMemo(() => {
    void opened;
    return nodes.flatMap((node, index) => workItems(node, works[index], {
      openedAt: openedWork.at, withChanges, from: node.nodeId === homeNodeId ? undefined : node.title || chatLabel(node),
    }));
  }, [nodes, works, withChanges, homeNodeId, opened]));

  const sections = useMemo(() => {
    const ownPlace = new Set(items.flatMap((item) => (item.run && item.runId ? [item.runId] : [])));
    const above = runsAboveRunning(runIndex, ownPlace);
    const family = (item: WorkItem) => !!item.runId && above.has(item.runId);
    const placed = workSections(items, family);
    // Those with their Runs listed under them: what runs, and a card whose own Runs may still.
    return { ...placed, asking: placed.needs.filter((item) => item.active || family(item)) };
  }, [items, runIndex]);

  const connection = runIndex?.backendConnectionId;
  const nested = useStableSet(useMemo(() => {
    const under = new Set(runsNestedUnderCards([...sections.running, ...sections.asking].flatMap((item) => (item.runId
      ? [item.run ? { id: item.runId, kind: 'workflow' as const, draws: workflowCardDraws(item.run.value) } : { id: item.runId, kind: 'agent' as const }]
      : [])), runIndex));
    // What needs the person has its card on top, whatever started it.
    for (const item of sections.needs) if (item.runId) under.delete(item.runId);
    return under;
  }, [sections, runIndex]));
  // Runs with a row or card of their own: not repeated under what started them.
  const placed = useStableSet(useMemo(() => new Set(items.flatMap((item) => (item.runId && !nested.has(item.runId) ? [item.runId] : []))), [items, nested]));

  useEffect(() => {
    for (const item of items) {
      if (!memory.listed.has(item.key)) memory.listed.set(item.key, item.ref);
      if (item.active || item.reason) memory.watched.add(item.key);
    }
  }, [items, memory]);

  const loading = nodes.some((node) => node.messagesLoaded === false && !node.historyBefore);
  return { items, sections, nested, placed, connection, loading };
}

function Section({ id, title, count, children }: { id: string; title: string; count: number; children: React.ReactNode }) {
  return (
    <section className="bgw-section" data-testid="background-work-section" data-section={id} aria-label={`${title}, ${count}`}>
      <h3 className="bgw-section__title">{title} <span>{count}</span></h3>
      {children}
    </section>
  );
}

/** A line that opens more of the list in place. */
export function MoreLine({ children, open, onToggle, mark, testId }: { children: React.ReactNode; open: boolean; onToggle: () => void; mark?: React.ReactNode; testId?: string }) {
  return (
    <button type="button" className="bgw-fold" data-testid={testId} aria-expanded={open} onClick={onToggle}>
      {mark}{children}<TurningChevronRightIcon size="sm" groupClassName="bgw-fold__chev" />
    </button>
  );
}

function rowProps(item: WorkItem) {
  return { itemKey: item.key, kind: item.kind, seed: item.seed, title: item.title, state: item.state, active: item.active, startedAt: item.startedAt, durationMs: item.durationMs, from: item.from };
}

/**
 * What a conversation, or its whole thread, has going in the background:
 * what needs the person on cards, what runs one row each, and what is done
 * behind one line. Which items there are is selectBackgroundWork; which
 * section each is in, workSections.
 */
export function WorkList({ nodeIds, homeNodeId, workspaceId, scope, memory, kept, folds, onFolds, onOpen, onOpenRun, onClose }: {
  nodeIds: readonly string[];
  homeNodeId: string;
  workspaceId: string | undefined;
  scope: 'conversation' | 'thread';
  memory: ListMemory;
  kept: readonly WorkRef[];
  folds: ListFolds;
  onFolds: (folds: ListFolds) => void;
  onOpen: (ref: WorkRef) => void;
  onOpenRun: (nodeId: string, sessionId: string) => void;
  onClose: () => void;
}) {
  const { items, sections, nested, placed, connection, loading } = useWorkSections({ nodeIds, homeNodeId, workspaceId, memory, kept });
  const { needs, running, done, asking } = sections;
  const byKey = useRef(new Map<string, WorkRef>());
  byKey.current = new Map(items.map((item) => [item.key, item.ref]));
  const open = useCallback((key: string) => {
    const ref = byKey.current.get(key);
    if (ref) onOpen(ref);
  }, [onOpen]);
  const elsewhere = useCallback((id: string) => placed.has(id), [placed]);

  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (root.current) root.current.scrollTop = memory.scrollTop; }, [memory]);
  useFocusRow(root, memory.left);

  const top = running.filter((item) => !item.runId || !nested.has(item.runId) || !!item.run);
  const capped = top.length > ROWS_SHOWN + 1;
  const shown = capped && !folds.more ? top.slice(0, ROWS_SHOWN) : top;
  const watched = done.filter((item) => memory.watched.has(item.key));
  const doneShown = folds.done ? done : watched;
  const failed = done.filter((item) => item.state === 'failed').length;
  const startedBy = (item: WorkItem) => item.runId && workspaceId && connection !== undefined && (
    <NestedWorkRows runId={item.runId} workflow={item.run?.value} nodeId={item.ref.nodeId} workspaceId={workspaceId}
      backendConnectionId={connection} elsewhere={elsewhere} onOpenRun={onOpenRun} onClose={onClose} />
  );
  const ticking = needs.some((item) => item.active) || running.length > 0;

  return (
    <div ref={root} className="bgw-scroll term-scrollbar" data-testid="background-work-list" onScroll={(event) => { memory.scrollTop = event.currentTarget.scrollTop; }}>
      {items.length === 0 ? (loading
        ? <SkeletonList rows={2} label="Loading background work…" slowAfterMs={false} />
        : <p className="bgw-empty">{scope === 'thread' ? 'Nothing running in this thread' : 'Nothing running in this chat'}</p>
      ) : (
        <WorkClock ticking={ticking}>
          {needs.length > 0 && (
            <Section id="needs" title="Needs you" count={needs.length}>
              {needs.map((item) => (
                <React.Fragment key={item.key}>
                  <NeedsYouCard item={item} onOpen={open} onClose={onClose} />
                  {asking.includes(item) && startedBy(item)}
                </React.Fragment>
              ))}
            </Section>
          )}
          {running.length > 0 && (
            <Section id="running" title="Running" count={running.filter((item) => item.active).length || running.length}>
              {shown.map((item) => (
                <React.Fragment key={item.key}>
                  <WorkListRow {...rowProps(item)} run={item.run} onOpen={open} />
                  {startedBy(item)}
                </React.Fragment>
              ))}
              {capped && <MoreLine testId="background-work-more" open={folds.more} onToggle={() => onFolds({ ...folds, more: !folds.more })}>{folds.more ? 'Show less' : `${top.length - ROWS_SHOWN} more`}</MoreLine>}
            </Section>
          )}
          {done.length > 0 && (
            <section className="bgw-section" data-testid="background-work-section" data-section="done" aria-label={`Done, ${done.length}`}>
              <MoreLine testId="background-work-done" mark={<CheckIcon size="md" />} open={folds.done} onToggle={() => onFolds({ ...folds, done: !folds.done })}>
                <span>{done.length} done{failed > 0 && <span className="bgw-fold__failed">, {failed} failed</span>}</span>
              </MoreLine>
              {doneShown.map((item) => <WorkListRow key={item.key} {...rowProps(item)} quiet onOpen={open} />)}
            </section>
          )}
        </WorkClock>
      )}
    </div>
  );
}
