import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import { isWorkflowScriptRun, type RunSummaryV1, type WorkflowRunDtoV1 } from 'michi-shared';
import { ActionMenu } from '../../ui/ActionMenu';
import { DrawerShell, type DrawerShellProps } from '../../ui/DrawerShell';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { useSeenOnScreen } from '../../../hooks/useSeenOnScreen';
import {
  chatLabel,
  shallowArrayEqual,
  useChatProjects,
  useNodesSelector,
} from '../../../state/chatStore';
import type { ChatNodeState } from '../../../state/chatTypes';
import { findTreeIdForNode } from '../../../state/tree';
import {
  backgroundWorkCount,
  backgroundWorkNeedsYouCount,
  hasNonRunningActiveRun,
  selectBackgroundWork,
  threadConversationIds,
  type BackgroundWork,
  type BackgroundWorkKeep,
} from '../../../state/backgroundWork';
import {
  useBackgroundSubagentLiveness,
  useBackgroundTasks,
  useOptionalWorkflowDomain,
  useWorkflowRunsForNodes,
} from '../../../state/workflowDomain';
import { useOptionalRunsDomain, useRunIndex } from '../../../state/runsDomain';
import type { BackgroundWorkFocus, OpenBackgroundWorkDetail } from './backgroundWorkEvents';
import { MultiModelWorkCard } from './MultiModelWorkCard';
import { SubagentCard } from './SubagentCard';
import { CommandCard } from './CommandCard';
import { WorkflowWorkCard } from './WorkflowWorkCard';
import { GLYPH_BOX, useFinishedFold, WORK_CARD } from './workCardParts';
import { workflowDisplayName } from './workflowCardModel';
import { RUNTIME_LABEL } from '../workflows/workflowPresentation';
import { CheckIcon } from '../icons';
import { DisclosureChevron } from '../primitives';
import './WorkflowWorkCard.css';
import { SkeletonList } from '../../ui/Loading';
import { useConversationAgentRunsLookup } from '../agentRuns/useConversationAgentRuns';
import { agentRunIdentityOfSession, agentRunSessionId } from '../agentRuns/agentRunSubagent';
import { RunChildren } from './RunChildren';
import { runsNestedUnderCards, workflowCardDraws, type RunCard } from './runNesting';

/**
 * Background work: what a conversation's subagents, workflows and background
 * commands (CommandCard) are doing,
 * in a right drawer. A workflow is a card (what it is, where it is, its
 * controls and approvals, then one line per agent, opened in place; a
 * multi-model run lists its steps with one row per branch); the
 * subagents are one card in the same language (SubagentCard), a line each
 * that expands to its detail (task, steps, result). The header says what
 * needs you and what runs; the scope is a
 * quiet menu beside it. Opened only by a user click (pane-title badge,
 * in-chat card); live while open. Which items it lists is
 * `selectBackgroundWork`; finished work it lists while other work runs
 * folds behind one line, or the subagents' Finished band (`foldedItems`).
 * The Runs a card's Run started nest under that card (RunChildren, from the
 * unified Run tree): an Agent Run whose card is above it in the tree is
 * listed there, not again on its own.
 */

type Scope = 'conversation' | 'thread';

const DRAWER_WIDTH = 640;

const ellipsis: React.CSSProperties = { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

const BODY: React.CSSProperties = { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' };

function itemKey(nodeId: string, focus: BackgroundWorkFocus): string {
  return JSON.stringify([nodeId, focus.kind, focus.kind === 'subagent' ? focus.sessionId : focus.kind === 'command' ? focus.taskId : focus.runKey]);
}

/** An item the drawer lists: its conversation and the item. */
interface ListedItem {
  nodeId: string;
  focus: BackgroundWorkFocus;
}

function parseItemKey(key: string): ListedItem | null {
  try {
    const [nodeId, kind, id] = JSON.parse(key) as unknown[];
    if (typeof nodeId !== 'string' || typeof id !== 'string') return null;
    if (kind === 'subagent') return { nodeId, focus: { kind, sessionId: id } };
    if (kind === 'command') return { nodeId, focus: { kind, taskId: id } };
    if (kind === 'workflow') return { nodeId, focus: { kind, runKey: id } };
  } catch {
    // Not an item key.
  }
  return null;
}

/** selectBackgroundWork's `keep`, per conversation. */
function keepByNode(items: Iterable<ListedItem>): Map<string, BackgroundWorkKeep> {
  const byNode = new Map<string, { subagentIds: Set<string>; runKeys: Set<string>; taskIds: Set<string> }>();
  for (const { nodeId, focus } of items) {
    let keep = byNode.get(nodeId);
    if (!keep) {
      keep = { subagentIds: new Set(), runKeys: new Set(), taskIds: new Set() };
      byNode.set(nodeId, keep);
    }
    if (focus.kind === 'subagent') keep.subagentIds.add(focus.sessionId);
    else if (focus.kind === 'command') keep.taskIds.add(focus.taskId);
    else keep.runKeys.add(focus.runKey);
  }
  return byNode;
}

/** Items listed since the current open request (see the drawer's sticky ref). */
interface StickyItems {
  /** The request's requestSeq. */
  token: number;
  items: Map<string, ListedItem>;
  /** Item keys `foldedItems` folded when they were first listed. */
  folded: Set<string>;
  /** The card lists (bandKey) that have had something running, which `closedLists` keeps open. */
  ran: Set<string>;
}

interface WorkGroupValue {
  node: ChatNodeState;
  title: string;
  loading: boolean;
  current: boolean;
  /** What the group lists: `all`, less the Agent Runs nested under another card. */
  work: BackgroundWork;
  /** Everything selectBackgroundWork keeps for the conversation; the header counts it. */
  all: BackgroundWork;
  /** Item keys behind the section's fold line (foldedItems). */
  folded: ReadonlySet<string>;
  /** The card lists whose band starts closed (closedLists). */
  closedLists: ClosedLists;
}

type ListCard = 'subagents' | 'commands';
type ClosedLists = Readonly<Record<ListCard, boolean>>;

function bandKey(nodeId: string, card: ListCard): string {
  return JSON.stringify([nodeId, card, 'ran']);
}

/**
 * Which card lists start with their band closed: the subagents' and the
 * commands' when nothing in them has run since the current request opened
 * the drawer, all finished, failed ones too (the band counts those). One
 * that ran while open stays open after it finishes, as `foldedItems` keeps
 * what the user watched in view. Opening again decides afresh.
 */
function closedLists(nodeId: string, work: BackgroundWork, sticky: StickyItems | undefined): ClosedLists {
  const closed = (card: ListCard, items: ReadonlyArray<{ active: boolean }>) =>
    items.length > 0 && !items.some((item) => item.active) && !sticky?.ran.has(bandKey(nodeId, card));
  return { subagents: closed('subagents', work.subagents), commands: closed('commands', work.commands) };
}

/**
 * Which listed items fold behind their section's "N finished" line: the
 * ones already finished when the drawer first lists them under the current
 * request while other items in their section run. Decided once per item,
 * like the sticky items: one the drawer listed unfolded stays in view (an
 * agent that finishes while the user watches does not slide out of
 * sight), and a new running item does not fold what was already showing.
 * Opening again decides afresh.
 */
function foldedItems(nodeId: string, work: BackgroundWork, sticky: StickyItems | undefined): ReadonlySet<string> {
  const folded = new Set<string>();
  const decide = (key: string, active: boolean, sectionRunning: boolean) => {
    const fold = sticky?.items.has(key) ? sticky.folded.has(key) : !active && sectionRunning;
    if (fold) folded.add(key);
  };
  const subagentsRunning = work.subagents.some((item) => item.active);
  for (const item of work.subagents) {
    decide(itemKey(nodeId, { kind: 'subagent', sessionId: item.subagent.sessionId }), item.active, subagentsRunning);
  }
  const workflowsRunning = work.workflows.some((item) => item.active);
  for (const item of work.workflows) {
    decide(itemKey(nodeId, { kind: 'workflow', runKey: item.runKey }), item.active, workflowsRunning);
  }
  const commandsRunning = work.commands.some((item) => item.active);
  for (const item of work.commands) {
    decide(itemKey(nodeId, { kind: 'command', taskId: item.task.taskId }), item.active, commandsRunning);
  }
  return folded;
}

function runningCount(work: BackgroundWork): number {
  return work.subagents.filter((item) => item.active).length + work.workflows.filter((item) => item.active).length
    + work.commands.filter((item) => item.active).length;
}

/** The Agent Run a subagent item is, when it is one of this backend connection's. */
function agentRunIdOf(item: BackgroundWork['subagents'][number], backendConnectionId: string): string | null {
  const identity = agentRunIdentityOfSession(item.subagent.sessionId);
  return identity?.backendConnectionId === backendConnectionId ? identity.id : null;
}

/** The drawer's items that stand for a Run of the runs feed's connection. */
function runCards(works: readonly BackgroundWork[], backendConnectionId: string): RunCard[] {
  const cards: RunCard[] = [];
  for (const work of works) {
    for (const item of work.workflows) {
      if (item.run.backendConnectionId === backendConnectionId) cards.push({ id: item.run.value.id, kind: 'workflow' });
    }
    for (const item of work.subagents) {
      const id = agentRunIdOf(item, backendConnectionId);
      if (id) cards.push({ id, kind: 'agent' });
    }
  }
  return cards;
}

const NO_IDS: ReadonlySet<string> = new Set();

function sameIds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((id) => b.has(id));
}

/** What nests where: the runs feed's workspace and connection, and the Runs with a workflow card of their own. */
interface RunNesting {
  workspaceId: string;
  backendConnectionId: string;
  isWorkflowCard: (id: string) => boolean;
}

const rowButton: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  width: '100%',
  minWidth: 0,
  boxSizing: 'border-box',
  padding: '6px 8px',
  margin: 0,
  fontFamily: 'var(--ui-font)',
};

function FoldLine({ count, failed, noun, open, controls, onClick }: {
  count: number;
  failed: number;
  noun: string;
  open: boolean;
  controls: string;
  onClick: () => void;
}) {
  const stacked = usePhoneLayout();
  return (
    <button
      type="button"
      data-testid="background-work-fold"
      aria-expanded={open}
      aria-controls={open ? controls : undefined}
      aria-label={`${count} finished ${noun}${failed > 0 ? `, ${failed} failed` : ''}`}
      onClick={onClick}
      className="t-hover-bg-alt background-work-row"
      // A finger-sized target on a phone.
      style={stacked ? { ...rowButton, padding: 8 } : rowButton}
    >
      <DisclosureChevron open={open} style={{ ...GLYPH_BOX, fontSize: 'var(--fs-xs)', color: 'var(--term-faint)' }} />
      <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--term-muted)' }}>{count} finished</span>
      {failed > 0 && <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--term-danger-text)' }}>· {failed} failed</span>}
    </button>
  );
}

/**
 * A conversation's workflow cards: the running ones, then finished ones,
 * those `foldedItems` picked behind one line (useFinishedFold). Workflow
 * cards say what they are, so their section has no label. The subagents
 * fold the same way, behind their card's Finished band.
 */
/** Workflow cards mounted at once from the one the drawer opens on (or the top): about a screenful. */
const EAGER_CARDS = 4;

/**
 * A workflow card past the first screen shows its name until it scrolls
 * into view, then mounts for good. Cards above the one the drawer opens on
 * mount at once, so scrolling up never meets one growing (WebKit does not
 * anchor the scroll).
 */
function LazyCard({ eager, run, children }: { eager: boolean; run: WorkflowRunDtoV1; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [mounted, setMounted] = useState(eager);
  const seen = useSeenOnScreen(ref, !mounted);
  if ((eager || seen) && !mounted) setMounted(true);
  if (mounted || eager || seen) return <>{children}</>;
  return (
    <div ref={ref} data-testid="background-workflow-placeholder" style={{ ...WORK_CARD, minHeight: 132, padding: '14px 16px' }}>
      <div style={{ fontSize: 'var(--fs-sm)', color: 'var(--term-muted)' }}>Workflow · {RUNTIME_LABEL[run.runtime]}</div>
      <div style={{ marginTop: 7, fontSize: 'calc(var(--fs-xl) + 1px)', fontWeight: 600, lineHeight: 1.3, color: 'var(--term-fg)', overflowWrap: 'anywhere' }}>{workflowDisplayName(run.name)}</div>
    </div>
  );
}

function WorkSection<T extends { active: boolean }>({ noun, items, keyOf, isFailed, renderItem, folded, foldKey, foldOpen, onSetFold, expandedKey, onToggle, gap = 0, focusKey = null, eagerAll = true }: {
  /** The fold line's noun: "workflows". */
  noun: string;
  items: readonly T[];
  keyOf: (item: T) => string;
  isFailed: (item: T) => boolean;
  /** `eager`: mount it now, not once it scrolls into view. */
  renderItem: (item: T, key: string, eager: boolean) => React.ReactNode;
  folded: ReadonlySet<string>;
  foldKey: string;
  foldOpen: boolean;
  onSetFold: (key: string, open: boolean) => void;
  expandedKey: string | null;
  onToggle: (key: string) => void;
  /** Space between items (cards). */
  gap?: number;
  /** The item the drawer opens on, when it is in this section. */
  focusKey?: string | null;
  /** Mount every item now: the section is above the item the drawer opens on. */
  eagerAll?: boolean;
}) {
  const listId = useId();
  const { inline, tucked, folds, open, toggle } = useFinishedFold({ items, keyOf, folded, foldKey, foldOpen, onSetFold, expandedKey, onToggle });
  const list: React.CSSProperties | undefined = gap ? { display: 'flex', flexDirection: 'column', gap } : undefined;
  const focusAt = focusKey ? inline.findIndex(({ key }) => key === focusKey) : -1;
  const eagerThrough = eagerAll ? Infinity : Math.max(focusAt, 0) + EAGER_CARDS - 1;
  return (
    <>
      <div style={list}>{inline.map(({ item, key }, index) => renderItem(item, key, index <= eagerThrough))}</div>
      {folds && (
        <>
          <div style={gap ? { marginTop: gap / 2 } : undefined}>
            <FoldLine
              count={tucked.length}
              failed={tucked.filter(({ item }) => isFailed(item)).length}
              noun={noun}
              open={open}
              controls={listId}
              onClick={toggle}
            />
          </div>
          {open && <div id={listId} style={list}>{tucked.map(({ item, key }, index) => renderItem(item, key, inline.length + index <= eagerThrough))}</div>}
        </>
      )}
    </>
  );
}

/**
 * What the open request names inside a run, with the request's requestSeq:
 * a multi-model run's row (a click on a row of its in-chat card).
 */
type RowFocus = { key: string; seq: number; threadKey: string; step?: number };

function WorkGroup({ group, showHeader, expandedKey, onToggle, openFolds, onSetFold, rowFocus, onClose, onMenuOpenChange, focusKey, aboveFocus, nesting }: {
  group: WorkGroupValue;
  /** Null without the runs feed: nothing nests. */
  nesting: RunNesting | null;
  showHeader: boolean;
  expandedKey: string | null;
  /** The item the drawer opens on. */
  focusKey: string | null;
  /** The group comes before the one holding that item. */
  aboveFocus: boolean;
  onToggle: (key: string) => void;
  openFolds: ReadonlySet<string>;
  onSetFold: (key: string, open: boolean) => void;
  rowFocus: RowFocus | null;
  /** Closes the drawer in one frame (TR-39): it is modal, so a pane an item opens stays hidden behind it otherwise. */
  onClose: () => void;
  /** An item's own menu opened or closed (Escape closes that menu first). */
  onMenuOpenChange: (open: boolean) => void;
}) {
  const { node, work, loading, folded } = group;
  const empty = backgroundWorkCount(work) === 0;
  const focus = focusKey ? parseItemKey(focusKey) : null;
  // Its workflows mount at once when the item opened on is below them: in a
  // later group, or one of this group's subagents.
  const workflowsAboveFocus = aboveFocus || (focus?.nodeId === node.nodeId && focus.focus.kind === 'subagent');
  const subagentsFold = JSON.stringify([node.nodeId, 'subagents']);
  // The subagents' list band is open unless closed: what it records is the closing.
  const subagentsClosed = JSON.stringify([node.nodeId, 'subagents', 'closed']);
  const subagentsOpened = JSON.stringify([node.nodeId, 'subagents', 'opened']);
  const workflowsFold = JSON.stringify([node.nodeId, 'workflows']);
  const commandsFold = JSON.stringify([node.nodeId, 'commands']);
  const commandsClosed = JSON.stringify([node.nodeId, 'commands', 'closed']);
  const commandsOpened = JSON.stringify([node.nodeId, 'commands', 'opened']);
  const nestingConnection = nesting?.backendConnectionId;
  // A nested Agent Run expands as one of this conversation's subagents.
  const nestedKeyOf = useCallback((run: RunSummaryV1) => itemKey(node.nodeId, {
    kind: 'subagent', sessionId: agentRunSessionId({ backendConnectionId: nestingConnection ?? '', id: run.id }),
  }), [node.nodeId, nestingConnection]);
  const runChildren = (cardId: string, placement: 'card' | 'row', run?: WorkflowRunDtoV1) => nesting && (
    <RunChildren cardId={cardId} workspaceId={nesting.workspaceId} backendConnectionId={nesting.backendConnectionId}
      draws={run ? workflowCardDraws(run) : undefined} isWorkflowCard={nesting.isWorkflowCard} keyOf={nestedKeyOf}
      expandedKey={expandedKey} onToggle={onToggle} onClose={onClose} placement={placement} />
  );
  return (
    <section data-testid="background-work-group" data-node-id={node.nodeId} aria-label={showHeader ? group.title : undefined} style={{ paddingBottom: showHeader ? 18 : 6 }}>
      {showHeader && (
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, padding: '4px 2px 10px', minWidth: 0 }}>
          <span data-testid="background-work-group-title" style={{ ...ellipsis, fontSize: 'var(--fs-lg)', fontWeight: 600, color: 'var(--term-fg)' }}>{group.title}</span>
          {group.current && <span style={{ flexShrink: 0, fontSize: 'var(--fs-xs)', color: 'var(--term-muted)' }}>this conversation</span>}
        </div>
      )}
      {loading && empty && (
        <SkeletonList rows={2} label="Loading background work…" slowAfterMs={false} />
      )}
      {work.workflows.length > 0 && (
        <WorkSection
          noun="workflows"
          items={work.workflows}
          keyOf={(item) => itemKey(node.nodeId, { kind: 'workflow', runKey: item.runKey })}
          isFailed={(item) => item.run.value.status === 'failed'}
          renderItem={(item, key, eager) => (
            // One element whether or not Runs nest under it, so the card keeps its state when they arrive.
            <div key={key} data-testid="background-run-family">
              {item.run.value.runtime === 'michi' && item.run.value.multiModel && !isWorkflowScriptRun(item.run.value)
                ? <MultiModelWorkCard runKey={item.runKey} rowKey={key} expanded={expandedKey === key}
                  focus={rowFocus?.key === key ? rowFocus : undefined} onClose={onClose} onMenuOpenChange={onMenuOpenChange} />
                : (
                  <LazyCard eager={eager || expandedKey === key} run={item.run.value}>
                    <WorkflowWorkCard runKey={item.runKey} rowKey={key} expanded={expandedKey === key} onToggle={onToggle} />
                  </LazyCard>
                )}
              {item.run.backendConnectionId === nestingConnection && runChildren(item.run.value.id, 'card', item.run.value)}
            </div>
          )}
          focusKey={focusKey}
          eagerAll={workflowsAboveFocus}
          folded={folded}
          foldKey={workflowsFold}
          foldOpen={openFolds.has(workflowsFold)}
          onSetFold={onSetFold}
          expandedKey={expandedKey}
          onToggle={onToggle}
          gap={12}
        />
      )}
      {work.commands.length > 0 && (
        <div style={work.workflows.length > 0 ? { marginTop: 12 } : undefined}>
          <CommandCard
            items={work.commands}
            keyOf={(item) => itemKey(node.nodeId, { kind: 'command', taskId: item.task.taskId })}
            folded={folded}
            foldKey={commandsFold}
            listKey={commandsClosed}
            openedKey={commandsOpened}
            closedByDefault={group.closedLists.commands}
            openFolds={openFolds}
            onSetFold={onSetFold}
            expandedKey={expandedKey}
            onToggle={onToggle}
            workspaceId={node.projectId}
            nodeId={node.nodeId}
          />
        </div>
      )}
      {work.subagents.length > 0 && (
        <div style={work.workflows.length > 0 || work.commands.length > 0 ? { marginTop: 12 } : undefined}>
          <SubagentCard
            items={work.subagents}
            keyOf={(item) => itemKey(node.nodeId, { kind: 'subagent', sessionId: item.subagent.sessionId })}
            folded={folded}
            foldKey={subagentsFold}
            listKey={subagentsClosed}
            openedKey={subagentsOpened}
            closedByDefault={group.closedLists.subagents}
            openFolds={openFolds}
            onSetFold={onSetFold}
            expandedKey={expandedKey}
            onToggle={onToggle}
            renderChildren={nestingConnection === undefined ? undefined : (item) => {
              const id = agentRunIdOf(item, nestingConnection);
              return id && runChildren(id, 'row');
            }}
          />
        </div>
      )}
    </section>
  );
}

const NO_FOLDS: ReadonlySet<string> = new Set();

const SCOPES: Array<{ value: Scope; label: string }> = [
  { value: 'conversation', label: 'This conversation' },
  { value: 'thread', label: 'Whole thread' },
];

/** The scope, as a quiet menu beside the title: secondary to what it lists. */
function ScopeMenu({ scope, onChange, open, onOpenChange, phone }: {
  scope: Scope;
  onChange: (scope: Scope) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  phone: boolean;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const label = SCOPES.find((entry) => entry.value === scope)?.label ?? '';
  return (
    <>
      <button
        ref={anchor}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Show background work for: ${label}`}
        onClick={() => onOpenChange(!open)}
        className="t-hover-bg-alt background-work-scope"
        style={{
          display: 'inline-flex', alignItems: 'center', gap: 5, flexShrink: 0,
          // A finger-sized target on a phone.
          padding: phone ? '8px 10px' : '4px 7px',
        }}
      >
        {label}
        <span aria-hidden style={{ fontSize: 'var(--fs-2xs)' }}>▾</span>
      </button>
      <AnimatePresence>{open && anchor.current && (
        <ActionMenu
          key="scope"
          anchor={anchor.current}
          onClose={() => onOpenChange(false)}
          label="Show background work for"
          width={208}
          items={SCOPES.map(({ value, label: text }) => ({
            id: value,
            label: text,
            checked: value === scope,
            icon: <span aria-hidden style={{ width: 14, flexShrink: 0, display: 'inline-flex', justifyContent: 'center', color: 'var(--term-accent)' }}>{value === scope && <CheckIcon size="sm" />}</span>,
            onSelect: () => onChange(value),
          }))}
        />
      )}</AnimatePresence>
    </>
  );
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
  const focusKey = request.focus ? itemKey(request.nodeId, request.focus) : null;
  const [scope, setScope] = useState<Scope>('conversation');
  const [expandedKey, setExpandedKey] = useState<string | null>(focusKey);
  // Fold lines and card bands the user (or an expanded item) opened, and the card list bands they closed.
  const [openFolds, setOpenFolds] = useState<ReadonlySet<string>>(NO_FOLDS);
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);
  // Item menus open now (a multi-model card's Replace model): Escape is theirs while any is.
  const [itemMenus, setItemMenus] = useState(0);
  const onItemMenuOpenChange = useCallback((value: boolean) => setItemMenus((count) => count + (value ? 1 : -1)), []);
  const [appliedSeq, setAppliedSeq] = useState(requestSeq);
  if (appliedSeq !== requestSeq) {
    // A new open request: back to its conversation, its focus expanded.
    setAppliedSeq(requestSeq);
    setScope('conversation');
    setScopeMenuOpen(false);
    setExpandedKey(focusKey);
    setOpenFolds(NO_FOLDS);
  }
  const onSetFold = useCallback((key: string, value: boolean) => setOpenFolds((current) => {
    if (current.has(key) === value) return current;
    const next = new Set(current);
    if (value) next.add(key);
    else next.delete(key);
    return next;
  }), []);

  // The history rule applies when the drawer opens: what it has listed since
  // the current request stays listed while it stays open, so an item the
  // user reads does not vanish the moment it finishes, nor when the scope
  // switches and back (items are per conversation; keepByNode applies them
  // only to the conversations listed). A ref, not state: recording what was
  // listed must not re-render.
  const stickyToken = requestSeq;
  const sticky = useRef<StickyItems>({ token: stickyToken, items: new Map(), folded: new Set(), ran: new Set() });
  if (sticky.current.token !== stickyToken) sticky.current = { token: stickyToken, items: new Map(), folded: new Set(), ran: new Set() };

  const requestNodeId = request.nodeId;
  // The thread of the requested conversation, whichever thread is active.
  const rootNodeId = useMemo(() => {
    if (!activeProject) return null;
    const treeId = findTreeIdForNode(requestNodeId, activeProject);
    return activeProject.trees.find((tree) => tree.id === treeId)?.rootNodeId ?? null;
  }, [activeProject, requestNodeId]);
  const edges = activeProject?.edges;
  const selectNodes = useCallback((nodes: Record<string, ChatNodeState>) => {
    const ids = scope === 'thread' ? threadConversationIds(rootNodeId, edges ?? [], nodes) : [requestNodeId];
    return ids.flatMap((id) => {
      const node = nodes[id];
      return node && !node.deletedAt && node.kind === 'chat' ? [node] : [];
    });
  }, [scope, rootNodeId, edges, requestNodeId]);
  const nodes = useNodesSelector(selectNodes, shallowArrayEqual);
  const idsKey = nodes.map((node) => node.nodeId).join('\u0000');
  const nodeIds = useMemo(() => (idsKey ? idsKey.split('\u0000') : []), [idsKey]);
  const runs = useWorkflowRunsForNodes(nodeIds);
  // Which background agents a live process still tracks (same feed).
  const liveness = useBackgroundSubagentLiveness();
  const backgroundTasks = useBackgroundTasks();
  const agentRuns = useConversationAgentRunsLookup();

  // Keep the workspace's workflow runs live while the drawer is open (the
  // subscription is shared with the dashboard's).
  const subscribeWorkspace = useOptionalWorkflowDomain()?.subscribeWorkspace;
  const workspaceId = activeProject?.id;
  useEffect(() => {
    if (!open || !workspaceId || !subscribeWorkspace) return;
    return subscribeWorkspace(workspaceId);
  }, [open, workspaceId, subscribeWorkspace]);
  // And its Run tree, which says what nests under which card.
  const subscribeRunTree = useOptionalRunsDomain()?.subscribeWorkspace;
  useEffect(() => {
    if (!open || !workspaceId || !subscribeRunTree) return;
    return subscribeRunTree(workspaceId);
  }, [open, workspaceId, subscribeRunTree]);
  const runIndex = useRunIndex(workspaceId);

  const requestFocus = request.focus;
  const requestSubagentIds = request.subagentIds;
  const rowFocus = useMemo<RowFocus | null>(() => {
    if (!focusKey || requestFocus?.kind !== 'workflow') return null;
    return requestFocus.threadKey !== undefined ? { key: focusKey, threadKey: requestFocus.threadKey, step: requestFocus.step, seq: requestSeq } : null;
  }, [focusKey, requestFocus, requestSeq]);
  const works = useMemo(() => {
    const listed = sticky.current.token === stickyToken ? sticky.current : undefined;
    const kept: ListedItem[] = listed ? [...listed.items.values()] : [];
    if (requestFocus) kept.push({ nodeId: requestNodeId, focus: requestFocus });
    for (const sessionId of requestSubagentIds ?? []) kept.push({ nodeId: requestNodeId, focus: { kind: 'subagent', sessionId } });
    const expanded = expandedKey ? parseItemKey(expandedKey) : null;
    if (expanded) kept.push(expanded);
    const keep = keepByNode(kept);
    return nodes.map((node) => selectBackgroundWork(node, runs, keep.get(node.nodeId), liveness(node.projectId, node.nodeId), backgroundTasks(node.projectId, node.nodeId), agentRuns(node)));
  }, [nodes, runs, liveness, backgroundTasks, agentRuns, requestFocus, requestSubagentIds, requestNodeId, expandedKey, stickyToken]);
  // What nests, as sets that keep their identity while only Runs' states change.
  const nestCache = useRef<{ nested: ReadonlySet<string>; workflowCards: ReadonlySet<string> }>({ nested: NO_IDS, workflowCards: NO_IDS });
  const { nested, workflowCards } = useMemo(() => {
    const cached = nestCache.current;
    const cards = runIndex ? runCards(works, runIndex.backendConnectionId) : [];
    const nextNested = runIndex ? runsNestedUnderCards(cards, runIndex) : NO_IDS;
    const nextCards = new Set(cards.filter((card) => card.kind === 'workflow').map((card) => card.id));
    const value = {
      nested: sameIds(nextNested, cached.nested) ? cached.nested : nextNested,
      workflowCards: sameIds(nextCards, cached.workflowCards) ? cached.workflowCards : nextCards,
    };
    if (value.nested === cached.nested && value.workflowCards === cached.workflowCards) return cached;
    nestCache.current = value;
    return value;
  }, [works, runIndex]);
  const nestingConnection = runIndex?.backendConnectionId;
  const nesting = useMemo<RunNesting | null>(() => (workspaceId && nestingConnection !== undefined
    ? { workspaceId, backendConnectionId: nestingConnection, isWorkflowCard: (id) => workflowCards.has(id) }
    : null), [workspaceId, nestingConnection, workflowCards]);
  const groups = useMemo<WorkGroupValue[]>(() => {
    const listed = sticky.current.token === stickyToken ? sticky.current : undefined;
    return nodes.map((node, index) => {
      const all = works[index];
      const work = nested.size === 0 || nestingConnection === undefined ? all : {
        ...all,
        subagents: all.subagents.filter((item) => {
          const id = agentRunIdOf(item, nestingConnection);
          return id === null || !nested.has(id);
        }),
      };
      return {
        node,
        title: node.title || chatLabel(node),
        // A partial page (historyBefore) is loaded: what it holds is what the drawer lists.
        loading: node.messagesLoaded === false && !node.historyBefore,
        current: node.nodeId === requestNodeId,
        work,
        all,
        folded: foldedItems(node.nodeId, work, listed),
        closedLists: closedLists(node.nodeId, work, listed),
      };
    });
  }, [nodes, works, nested, nestingConnection, requestNodeId, stickyToken]);
  useEffect(() => {
    const current = sticky.current;
    if (current.token !== stickyToken) return;
    const record = (nodeId: string, focus: BackgroundWorkFocus, folded: ReadonlySet<string>) => {
      const key = itemKey(nodeId, focus);
      if (current.items.has(key)) return;
      current.items.set(key, { nodeId, focus });
      if (folded.has(key)) current.folded.add(key);
    };
    for (const { node, work, folded } of groups) {
      if (work.subagents.some((item) => item.active)) current.ran.add(bandKey(node.nodeId, 'subagents'));
      if (work.commands.some((item) => item.active)) current.ran.add(bandKey(node.nodeId, 'commands'));
      for (const item of work.subagents) record(node.nodeId, { kind: 'subagent', sessionId: item.subagent.sessionId }, folded);
      for (const item of work.workflows) record(node.nodeId, { kind: 'workflow', runKey: item.runKey }, folded);
      for (const item of work.commands) record(node.nodeId, { kind: 'command', taskId: item.task.taskId }, folded);
    }
  }, [groups, stickyToken]);
  const shown = scope === 'thread'
    ? groups.filter((group) => group.loading || backgroundWorkCount(group.work) > 0)
    : groups;
  const focusNodeId = focusKey ? parseItemKey(focusKey)?.nodeId : undefined;
  const focusGroup = focusNodeId ? shown.findIndex((group) => group.node.nodeId === focusNodeId) : -1;
  // A nested Agent Run counts as it did on its own.
  const running = groups.reduce((sum, group) => sum + runningCount(group.all), 0);
  // Runs that wait on the user (an approval or a question): the header says these first.
  const waiting = groups.reduce((sum, { all }) => sum + backgroundWorkNeedsYouCount(all), 0);
  const countWord = groups.some(({ all }) => hasNonRunningActiveRun(all.subagents)) ? 'active' : 'running';
  const nothing = shown.every((group) => !group.loading && backgroundWorkCount(group.work) === 0);

  const onToggle = useCallback((key: string) => setExpandedKey((current) => (current === key ? null : key)), []);

  // Scroll the focused item into view once per request, as soon as it is
  // rendered (its conversation may still be loading when the drawer opens).
  // A ref, not state: store pushes can re-render before a state reset lands.
  const listRef = useRef<HTMLDivElement>(null);
  const scrolledFor = useRef<string | null>(null);
  useEffect(() => {
    if (!open || !focusKey) return;
    const token = `${requestSeq}\u0000${focusKey}`;
    if (scrolledFor.current === token) return;
    const rows = listRef.current?.querySelectorAll<HTMLElement>('[data-background-work-key]') ?? [];
    const row = Array.from(rows).find((element) => element.dataset.backgroundWorkKey === focusKey);
    if (!row) return;
    scrolledFor.current = token;
    row.scrollIntoView?.({ block: 'start' });
  }, [open, focusKey, requestSeq, groups]);

  const phone = usePhoneLayout();

  return (
    <DrawerShell
      open={open}
      onClose={onClose}
      motion={motion}
      onPresenceChange={onPresenceChange}
      title="Background work"
      width={DRAWER_WIDTH}
      closeOnEscape={itemMenus === 0}
      titleBadge={running > 0 || waiting > 0 ? (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10, fontSize: 'var(--fs-sm)', fontFamily: 'var(--ui-font)', whiteSpace: 'nowrap' }}>
          {waiting > 0 && (
            <span data-testid="background-work-waiting" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--term-waiting-text)' }}>
              <span aria-hidden className="term-dot-i" style={{ background: 'var(--term-select)', opacity: 1 }} />{waiting} needs you
            </span>
          )}
          {running > 0 && (
            <span data-testid="background-work-running" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: 'var(--term-muted)' }}>
              {running} {countWord}
            </span>
          )}
        </span>
      ) : undefined}
      headerActions={<ScopeMenu scope={scope} onChange={setScope} open={scopeMenuOpen} onOpenChange={setScopeMenuOpen} phone={phone} />}
    >
      <div data-testid="background-work-body" style={BODY}>
        <div ref={listRef} data-testid="background-work-list" className="term-scrollbar" style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '14px 14px 24px' }}>
          {nothing ? (
            <div style={{ padding: '28px 18px', textAlign: 'center', display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontSize: 'var(--fs-md)', color: 'var(--term-mid)' }}>
                {scope === 'thread' ? 'Nothing is running in this thread.' : 'Nothing is running in this conversation.'}
              </span>
              <span style={{ fontSize: 'var(--fs-sm)', color: 'var(--term-muted)' }}>
                Subagents and workflows an agent starts show up here while they run, along with everything from its latest reply.
              </span>
            </div>
          ) : shown.map((group, index) => (
            <WorkGroup key={group.node.nodeId} group={group} showHeader={scope === 'thread'} expandedKey={expandedKey} onToggle={onToggle} openFolds={openFolds} onSetFold={onSetFold}
              rowFocus={rowFocus} onClose={closeAtOnce} onMenuOpenChange={onItemMenuOpenChange} focusKey={focusKey} aboveFocus={index < focusGroup} nesting={nesting} />
          ))}
        </div>
      </div>
    </DrawerShell>
  );
}
