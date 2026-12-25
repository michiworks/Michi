import { useOverlaySwap } from '../ui/useOverlaySwap';
import { askOf } from './chatBlocks/questionText';
import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useIsPresent } from 'motion/react';
import { toast } from 'sonner';
import type { PermissionOption, UserInputAnswer, UserInputApprovalFact } from 'michi-shared';
import { isAssistantConversation, useChatActions, useChatPanes, useChatProjects, useNodesSelector, useStructuralSelector } from '../../state/chatStore';
import type { ChatNodeState } from '../../state/chatTypes';
import { usePendingWaits } from '../../state/nodeStatusHooks';
import { useCompanionName } from '../../state/companion/companionName';
import { byWaitStart, type PendingWait } from '../../state/askUserSelectors';
import { useNow } from '../../hooks/useNow';
import { formatWaitAge, spokenWaitAge } from '../../lib/duration';
import { WORKFLOW_NEEDS_YOU_CHIP } from './workflows/workflowPresentation';
import './workflows/runChip.css';
import { Button } from '../ui/controls';
import { usePhoneLayout } from '../../hooks/usePhoneLayout';
import { NoticeHeader, NoticeMotion, NoticeTab, shrinkOnEscape, useAnnounceNew, useNoticeMinimized } from './shellNoticeParts';
import { useStillLayer } from '../../motion/reducedMotion';
import { DUR, TRANSITION } from '../../motion/tokens';
import { useHeightSettle } from '../../motion/useHeightSettle';
import { approvalChoices, permissionChoices, permissionCopy, permissionDecisionLook, permissionOptionLabel, permissionTool, permissionWeightLook, type PermissionCopy } from './permissionCopy';
import { useAgentRunPermissionWaits, useAnswerAgentRunPermission, RUN_PERMISSION_OPTIONS, type AgentRunPermissionWait } from './agentRuns/agentRunPermissionWaits';
import { HelpIcon, LaptopIcon, ShieldIcon } from './icons';
import { ApprovalFact } from './chatBlocks/ApprovalBody';
import { CommandDetail } from './CommandDetail';
import { useApprovalArm } from './approvalArm';
import { useNodeShownInWindow } from '../../state/attention/targetVisibility';
import { usePanePresenceDashboardVisible } from '../../state/panePresenceVisibility';
import { answerPeerApproval, onShowPeerApproval, usePeerApprovals, type PeerApprovalWait } from '../../state/peerApprovals';
import { LOCAL_BACKEND_CONNECTION_ID, remoteConnectionIdsOf } from '../../config/backendConnections';

/**
 * Everything that waits on the user, as one queue, in the shell's notice
 * corner (ShellNotices): the agents' questions and tool approvals of every
 * conversation, and the approvals an Agent Run waits on in a conversation's
 * permission slot, oldest wait first, each with how long it has waited.
 * Today's Needs you is a view of the same order (companionToday.ts).
 *
 * The ask card and the permission slot render in the pane, which is easy to
 * miss: the pane may be closed, in another thread/workspace, or scrolled far
 * above the fold. This notice shows on EVERY page for as long as anything
 * waits. Its head is the item to do next: a question opens its conversation
 * (Answer); an approval is answered in place with Deny or Allow once, the
 * slot's own buttons, and its title opens the conversation. The rest of the
 * queue is listed under it; a row opens its item. Opening an item from the
 * corner moves the head on to the next one after it, so repeated clicks walk
 * the whole queue and come round again; no key is bound to it (owner, §4).
 *
 * Deliberately not gated on the `notifications` pref — that pref governs
 * toasts / OS notifications (transient, dismissible), while this is a state
 * indicator that disappears only when the wait is answered. Because the
 * notice shows them, the questions and approvals it holds raise no toast of
 * their own (chatStore's attention paths; Dashboard's for a Run). It leaves
 * out the conversations the window shows (targetVisibility's one rule: a
 * visible pane, the one the agent's panel shows, what Bot mode has on screen),
 * whose own card already asks, and returns it if they leave unanswered.
 * It can shrink to a tab; something new that is not in front of the user
 * opens it again. New items are read out politely (ShellNotices' live
 * region), never as an alert that interrupts typing, and never one the
 * user already has in front of them.
 */

/** Rows under the head before "All N". */
const REST_ROWS = 3;
/** The head block's slot: the leaving block is positioned against it (index.css `.ask-notice-head [data-leaving]`). */
const HEAD_SLOT: React.CSSProperties = { position: 'relative' };
const HEAD_FROM = { opacity: 0 };
const HEAD_IN = { opacity: 1, transition: TRANSITION.enter };
const HEAD_OUT = { opacity: 0, transition: { duration: DUR.dismiss, ease: 'linear' as const } };

function NoticeHeadLayer({ children }: { children: React.ReactNode }) {
  const present = useIsPresent();
  const still = useStillLayer(present);
  return (
    <motion.div initial={still ? false : HEAD_FROM} animate={HEAD_IN} exit={still ? still.exit : HEAD_OUT} style={still?.style}
      inert={!present} aria-hidden={!present || undefined} data-leaving={present ? undefined : ''}>
      {children}
    </motion.div>
  );
}

function NoticeHeadSwap({ headKey, children }: { headKey: string; children: React.ReactNode }) {
  return (
    <div style={HEAD_SLOT}>
      <AnimatePresence initial={false}>
        <NoticeHeadLayer key={headKey}>{children}</NoticeHeadLayer>
      </AnimatePresence>
    </div>
  );
}

/** Wait ages are to the minute. */
const AGE_TICK_MS = 60_000;

interface QueueItem {
  key: string;
  kind: PendingWait['kind'];
  nodeId: string;
  title: string;
  text: string;
  since: number | null;
  anchorMessageId: string | null;
  options?: readonly PermissionOption[];
  source?: string;
  detail?: string;
  toolCallId?: string;
  run?: AgentRunPermissionWait;
  approval?: PendingWait['approval'];
  /** Something another machine asks to create (peerApprovals.ts), answered here only. */
  peer?: PeerApprovalWait;
}

/** A peer approval as the queue holds it: the machine asked, what it asks, and the first message. */
function peerItem(peer: PeerApprovalWait): QueueItem {
  const { approval } = peer;
  const action = approval.kind === 'agent_run' ? 'Start an Agent Run'
    : approval.kind === 'scheduled_job' ? 'Create a scheduled job' : 'Start a thread';
  const detail = [approval.lead, approval.text].filter(Boolean).join(' · ');
  return {
    key: peer.key, kind: 'approval', nodeId: '', title: approval.machineName || 'Another machine',
    text: `${action} in ${approval.workspaceName || 'a workspace'}`, since: approval.createdAt, anchorMessageId: null,
    options: RUN_PERMISSION_OPTIONS, ...(detail ? { detail } : {}), peer,
  };
}

/** The permission chip carries the target's ordered facts; older backends send runtime and mode. */
function peerPermissionFact(peer: PeerApprovalWait): UserInputApprovalFact {
  const mode = peer.approval.permissionLabel || 'Ask';
  return {
    icon: 'permissions',
    text: (peer.approval.traits ?? [peer.approval.runtimeLabel, mode]).filter(Boolean).join(' · '),
    ...(mode === 'YOLO' ? { tone: 'danger' as const } : mode === 'Trust' ? { tone: 'warn' as const } : {}),
  };
}

const clockOf = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** An item the notice answers itself: a tool approval, or a question that is one of Michi's own approvals. */
const isApproval = (item: QueueItem) => item.kind === 'approval' || !!item.approval;
const kindWord = (item: QueueItem) => (isApproval(item) ? 'approval' : 'question');

/**
 * A question keeps the key it always had, so a tab shrunk with it stays
 * shrunk. An approval's also names its tool call: a runtime numbers its
 * requests anew each session, and a new one under an old number is new.
 */
function waitKey(wait: PendingWait): string {
  if (wait.kind === 'question') return `${wait.nodeId}:${wait.requestId}`;
  return `approval:${wait.nodeId}:${wait.requestId}${wait.toolCallId ? `:${wait.toolCallId}` : ''}`;
}

const sameTitles = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((title, index) => title === b[index]);

/** The thread titles of the conversations the Runs' requests come from. */
function useRunTitles(runs: readonly AgentRunPermissionWait[]): readonly string[] {
  const ids = runs.map((run) => run.nodeId).join('\n');
  const select = useCallback((nodes: Record<string, ChatNodeState>) => (ids ? ids.split('\n').map((id) => nodes[id]?.title ?? '') : []), [ids]);
  return useStructuralSelector(select, sameTitles);
}

/**
 * An approval's words as its permission slot shows them, so it is never
 * answered unread: the action, then the command and the folder it runs in
 * (permissionCopy); an Agent Run's request, its title and detail.
 */
function useApprovalCopy(head: QueueItem | null, projects: readonly { id: string; cwd?: string }[]): PermissionCopy | null {
  const nodeId = head?.kind === 'approval' && !head.run && !head.peer ? head.nodeId : null;
  const toolCallId = head?.toolCallId;
  const tool = useNodesSelector(useCallback((nodes: Record<string, ChatNodeState>) => (
    nodeId ? permissionTool(nodes[nodeId]?.messages ?? [], toolCallId) : undefined
  ), [nodeId, toolCallId]));
  const projectId = useNodesSelector(useCallback((nodes: Record<string, ChatNodeState>) => (nodeId ? nodes[nodeId]?.projectId : undefined), [nodeId]));
  if (head?.kind !== 'approval') return null;
  const request = { title: head.text, ...(head.detail ? { detail: head.detail } : {}) };
  if (head.run || head.peer) return { headline: request.title, detail: request.detail };
  return permissionCopy(request, tool, projects.find((project) => project.id === projectId)?.cwd);
}

/** The head: the one held under the pointer, else the next one after the item last opened from here, else the oldest. */
function pickHead(pending: readonly QueueItem[], queue: readonly QueueItem[], held: string | null, cursor: string | null): QueueItem {
  const kept = held ? pending.find((item) => item.key === held) : undefined;
  if (kept) return kept;
  const at = cursor ? queue.findIndex((item) => item.key === cursor) : -1;
  if (at < 0) return pending[0];
  const after = new Set(queue.slice(at + 1).map((item) => item.key));
  return pending.find((item) => after.has(item.key)) ?? pending[0];
}

export default function AskUserNotice() {
  const { revealNode, resolvePermission, resolveUserInputRequest } = useChatActions();
  const answerRun = useAnswerAgentRunPermission();

  const waits = usePendingWaits();
  const runWaits = useAgentRunPermissionWaits();
  const runTitles = useRunTitles(runWaits);
  // The agent's own conversation goes by its name, not a thread title (§1.5).
  const { projects } = useChatProjects();
  // This machine's backend and every other one whose workspaces this window shows.
  const peerConnections = useMemo(() => [LOCAL_BACKEND_CONNECTION_ID, ...remoteConnectionIdsOf(projects)], [projects]);
  const peerWaits = usePeerApprovals(peerConnections);
  const queue = useMemo<QueueItem[]>(() => [
    ...waits.map((wait) => ({ ...wait, key: waitKey(wait) })),
    ...runWaits.map((run, index) => ({
      key: run.key, kind: 'approval' as const, nodeId: run.nodeId, title: runTitles[index] ?? '', text: run.text, since: run.since,
      anchorMessageId: null, options: RUN_PERMISSION_OPTIONS, ...(run.source ? { source: run.source } : {}), ...(run.detail ? { detail: run.detail } : {}), run,
    })),
    ...peerWaits.map(peerItem),
  ].sort(byWaitStart), [waits, runWaits, runTitles, peerWaits]);
  // Every item counts as seen, so going in and out of a conversation never reads as new.
  const keys = useMemo(() => queue.map((item) => item.key), [queue]);
  const { openPanes, focusedPane } = useChatPanes();
  // A phone has no room beside the chat it opens: while one is open the notice rests as its tab.
  const phone = usePhoneLayout();
  const restIn = useConversationOnPhone(phone, openPanes, focusedPane);
  // What the window shows, on any of its surfaces: a Dashboard pane, the agent's panel, Bot mode.
  const shownInWindow = useNodeShownInWindow(openPanes);
  // A peer approval has no conversation to show it: only this card asks.
  const pending = useMemo(() => queue.filter((item) => !!item.peer || !shownInWindow(item.nodeId)), [queue, shownInWindow]);
  const pendingKeys = useMemo(() => new Set(pending.map((item) => item.key)), [pending]);
  // What arrives in the conversation the user is in shows there already: it neither reopens nor speaks.
  const inView = (key: string) => !pendingKeys.has(key);
  const { minimized, minimize, expand, focus, focusDone } = useNoticeMinimized(keys, { storageKey: 'ask', quiet: inView, restIn });
  const name = useCompanionName();
  const labelFor = useCallback((target: QueueItem) => (
    target.peer ? target.title : isAssistantConversation(projects, target.nodeId) ? name : target.title || 'Untitled thread'
  ), [name, projects]);
  useAnnounceNew(keys, (fresh) => {
    const newest = pending.filter((item) => fresh.includes(item.key)).at(-1);
    return newest ? `${isApproval(newest) ? 'Approval' : 'Question'}: ${labelFor(newest)}` : '';
  }, inView);

  // The item last opened from here: the head moves on past it. Gone with the item.
  const cursor = useRef<string | null>(null);
  if (cursor.current && !keys.includes(cursor.current)) cursor.current = null;
  // While the pointer or the keyboard is on the card, its head stays put (TR-28).
  const [held, setHeld] = useState<string | null>(null);
  // A peer approval asked for by its Today row, or its row here: it comes to the head.
  const [wanted, setWanted] = useState<string | null>(null);
  const wantedItem = wanted ? pending.find((item) => item.key === wanted) : undefined;
  useEffect(() => { if (wanted && !keys.includes(wanted)) setWanted(null); }, [wanted, keys]);
  const head = pending.length > 0 ? (held ? pickHead(pending, queue, held, cursor.current) : wantedItem ?? pickHead(pending, queue, held, cursor.current)) : null;
  const approval = useApprovalCopy(head, projects);
  const hold = useCallback((on: boolean) => setHeld(on && head ? head.key : null), [head]);
  // The held one was answered or opened: the card holds the head that took its place.
  useEffect(() => {
    if (held && head && held !== head.key && !pendingKeys.has(held)) setHeld(head.key);
  }, [held, head, pendingKeys]);

  // The agent asks in its panel (e.g. approving a message it wants to send to
  // another thread), never in a pane of its hidden workspace: revealNode
  // routes its conversation there, as its notifications do (DESIGN-v2 §1.2).
  const open = useCallback((target: QueueItem) => {
    // A peer approval has no conversation to open: its row brings it to the head, where it is answered.
    if (target.peer) { setWanted(target.key); return; }
    cursor.current = target.key;
    // Opened inside a conversation, the card goes back to its tab; elsewhere the conversation it opens rests it.
    if (restIn !== null) minimize(false);
    revealNode(target.nodeId, { messageId: target.anchorMessageId ?? undefined });
  }, [revealNode, restIn, minimize]);
  // Today's row for one (CompanionPanel): the card opens with it at the head.
  const peerKeys = useMemo(() => new Map(peerWaits.map((wait) => [wait.approval.id, wait.key])), [peerWaits]);
  useEffect(() => onShowPeerApproval((approvalId) => {
    const key = peerKeys.get(approvalId);
    if (!key) return;
    setWanted(key);
    expand();
  }), [peerKeys, expand]);
  // The slot's own answer, from here: the pane's permission slot and this notice let it go together.
  // Its buttons stay busy until the wait leaves the queue, or the answer fails.
  const [sending, setSending] = useState<Sending | null>(null);
  const busy = sending && keys.includes(sending.key) ? sending : null;
  useEffect(() => { if (sending && !busy) setSending(null); }, [sending, busy]);
  // An approval asked as a question answers with its choice's label.
  const answer = useCallback((target: QueueItem, optionId: string) => {
    setSending({ key: target.key, optionId });
    const asked = target.approval;
    const answers: UserInputAnswer[] = asked ? [{ ...(asked.id !== undefined ? { id: asked.id } : {}), question: asked.question, answer: optionId }] : [];
    const failed = () => { toast.error('Couldn’t send your answer. Try again.'); return false; };
    const landed = target.peer ? answerPeerApproval(target.peer, optionId).then(() => true, failed)
      : target.run
      ? answerRun(target.run, optionId).then(() => true, failed)
      : asked ? resolveUserInputRequest(target.nodeId, answers)
      : resolvePermission(target.nodeId, optionId);
    void landed.then((ok) => { if (!ok) setSending((current) => (current?.key === target.key ? null : current)); });
  }, [resolvePermission, resolveUserInputRequest, answerRun]);

  // The last wait answered from the card: the keyboard goes back to where it was before it came in,
  // not to the page as the card leaves.
  const cardRef = useRef<HTMLElement | null>(null);
  const focusBefore = useRef<HTMLElement | null>(null);
  const empty = head === null;
  useLayoutEffect(() => {
    if (!empty) return;
    const back = focusBefore.current;
    focusBefore.current = null;
    const active = document.activeElement;
    if (back?.isConnected && active && cardRef.current?.contains(active)) back.focus({ preventScroll: true });
  }, [empty]);

  const swap = useOverlaySwap(minimized ? 'tab' : 'card');
  return (
    <AnimatePresence key={swap.generation} initial={false} mode="popLayout" anchorX="right">
      {head && (minimized ? (
        <NoticeMotion key="ask-tab" noticeKey="ask-tab">
          <NoticeTab
            tone="ask"
            icon={isApproval(head) ? <ShieldIcon /> : <HelpIcon />}
            count={pending.length}
            label={`Needs you, ${pending.length}`}
            onExpand={expand}
            focusOnMount={focus === 'tab'}
            onFocused={focusDone}
          />
        </NoticeMotion>
      ) : (
        <NoticeMotion key="ask" noticeKey="ask">
          <AskNoticeCard
            cardRef={cardRef}
            focusBefore={focusBefore}
            head={head}
            approval={approval}
            rest={pending.filter((item) => item !== head)}
            labelFor={labelFor}
            open={open}
            answer={answer}
            sending={busy?.key === head.key ? busy.optionId : null}
            onHold={hold}
            onMinimize={minimize}
            focusTitle={focus === 'card'}
            onFocused={focusDone}
          />
        </NoticeMotion>
      ))}
    </AnimatePresence>
  );
}

/**
 * The conversation a phone has open, where the notice rests (useNoticeMinimized's
 * `restIn`): the Dashboard's pane on screen. Null on a desktop, on Home and on
 * every other page; Bot mode keeps its card under its caption (BotModeArea).
 */
function useConversationOnPhone(phone: boolean, openPanes: readonly string[], focusedPane: string | null): string | null {
  const dashboard = usePanePresenceDashboardVisible();
  if (!phone || !dashboard || openPanes.length === 0) return null;
  return focusedPane && openPanes.includes(focusedPane) ? focusedPane : openPanes[0];
}

/** An answer on its way: the item and the choice. */
interface Sending { key: string; optionId: string }

function ageOf(item: QueueItem, now: number): { text: string; spoken: string } | undefined {
  if (item.since === null) return undefined;
  // Another machine's request says when it was asked, as a permission card's head does: "devbox · 2:03 AM".
  if (item.peer) return { text: clockOf(item.since), spoken: `, asked at ${clockOf(item.since)}` };
  const waited = Math.max(0, now - item.since);
  return { text: formatWaitAge(waited), spoken: `, waiting ${spokenWaitAge(waited)}` };
}

function AskNoticeCard({ cardRef, focusBefore, head, approval, rest, labelFor, open, answer, sending, onHold, onMinimize, focusTitle, onFocused }: {
  cardRef: React.MutableRefObject<HTMLElement | null>;
  /** Where the keyboard was before it came into the card. */
  focusBefore: React.MutableRefObject<HTMLElement | null>;
  head: QueueItem;
  approval: PermissionCopy | null;
  rest: readonly QueueItem[];
  labelFor: (target: QueueItem) => string;
  open: (target: QueueItem) => void;
  answer: (target: QueueItem, optionId: string) => void;
  /** The head's choice whose answer is on its way. */
  sending: string | null;
  onHold: (on: boolean) => void;
  onMinimize: () => void;
  focusTitle: boolean;
  onFocused: () => void;
}) {
  // While closing, the card keeps its last content but is no longer a
  // target: what it points to has been answered.
  const present = useIsPresent();
  const id = useId();
  const listId = useId();
  const now = useNow(AGE_TICK_MS, present);
  const [showAll, setShowAll] = useState(false);
  // A phone shows the head alone, so the page under the card keeps its room; +N more lists the rest.
  const phoneCard = usePhoneLayout();
  const shown = phoneCard ? 0 : REST_ROWS;
  const rows = showAll ? rest : rest.slice(0, shown);
  const label = labelFor(head);

  // While the pointer or the keyboard is on the card, it holds its head.
  const inside = useRef({ pointer: false, focus: false });
  const held = (change: Partial<typeof inside.current>) => {
    inside.current = { ...inside.current, ...change };
    onHold(inside.current.pointer || inside.current.focus);
  };

  // The head becomes the next item's in place (design-ba/g1 #agent-notice-head-swap, owner 2026-11-30):
  // the old head block fades out as the new one fades in (keyed by the item), both lit the
  // whole way, and the card's height settles from where it was over DUR.move (useHeightSettle) with the
  // card clipping meanwhile. No travel: the head is under the pointer. Under reduced motion the fade
  // stays and the height changes at once.
  useHeightSettle(cardRef, head.key);
  // The next item's buttons arrive where the answered one's were: they wait a moment, and take single clicks only.
  const mayAnswer = useApprovalArm(head.key);

  // The keyboard was on an item that left its place (answered, opened elsewhere, or moved up to the
  // head): it lands on the title, never on the next one's Allow. A head that moved on is still in the
  // document while its block fades out, inert: the keyboard leaves it the same way.
  const focused = useRef<HTMLElement | null>(null);
  const shownKeys = [head.key, ...rows.map((item) => item.key)].join('\n');
  useLayoutEffect(() => {
    const was = focused.current;
    if (!was || (was.isConnected && !was.closest('[data-leaving]'))) return;
    focused.current = null;
    const active = document.activeElement;
    if (!active || active === document.body || active === was || active.closest('[data-leaving]')) {
      Array.from(cardRef.current?.querySelectorAll<HTMLElement>('.shell-notice-title') ?? []).find((title) => !title.closest('[data-leaving]'))?.focus({ preventScroll: true });
    }
  }, [shownKeys, cardRef]);
  const outside = (node: EventTarget | null): node is HTMLElement => node instanceof HTMLElement && !cardRef.current?.contains(node);

  // Allow once and Deny, in the slot's order whatever order the runtime sent them in: Allow once first, on the
  // desktop and the phone (owner 2026-12-23, permissionChoices).
  const once = (option: PermissionOption) => option.kind === 'reject_once' || option.kind === 'allow_once';
  const choices = head.kind === 'approval' ? permissionChoices(head.options ?? []).filter(once) : [];
  // Michi's own approval: its approving choice and its decline, in the slot's order and weights (approve first
  // and primary, approvalChoices). What it risks shows as chips.
  const asked = head.approval?.approval;
  const askedChoices = asked ? approvalChoices(asked).map(({ label, weight }) => ({ label, look: permissionWeightLook(weight) })) : [];
  const askedRisks = asked?.facts?.filter((fact) => fact.tone) ?? [];
  // A long question leads with what it asks, as its card in the conversation does; its context follows.
  // An approval's line is an action, never split.
  const asks = approval || head.approval ? null : askOf(head.text);
  const text = approval ? approval.headline : asks ? `${asks.ask} ${asks.context}` : head.text;
  return (
    <section
      ref={cardRef}
      id={id}
      aria-label="Needs you queue"
      aria-hidden={present ? undefined : true}
      inert={!present}
      className="shell-notice shell-notice--ask ask-notice"
      onKeyDown={shrinkOnEscape(onMinimize)}
      onPointerEnter={() => held({ pointer: true })}
      onPointerLeave={() => held({ pointer: false })}
      onFocus={(event) => {
        focused.current = event.target;
        if (outside(event.relatedTarget)) focusBefore.current = event.relatedTarget;
        held({ focus: true });
      }}
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        // A removed or inert head can blur to nowhere before focus is handed to its successor.
        if ((event.relatedTarget && event.relatedTarget !== document.body) || (event.target.isConnected && !event.target.closest('[inert]'))) {
          focused.current = null;
          if (outside(event.relatedTarget)) focusBefore.current = null;
        }
        held({ focus: false });
      }}
    >
      {/* The head's nested buttons carry the keyboard/AT actions, while its block stays clickable for the mouse. */}
      <div
        className="ask-notice-head"
        onClick={present ? (event) => { if (!(event.target as Element).closest('button')) open(head); } : undefined}
      >
        <NoticeHeadSwap headKey={head.key}>
        <NoticeHeader
          tone="ask"
          icon={isApproval(head) ? <ShieldIcon /> : <HelpIcon />}
          title={label}
          // An approval's buttons answer it; its title opens the conversation (a question's Answer does).
          titleAction={isApproval(head) && !head.peer ? { label: `Open ${label}`, onClick: () => { if (present) open(head); } } : undefined}
          meta={ageOf(head, now)}
          status={(
            <span className="run-chip" style={{ color: WORKFLOW_NEEDS_YOU_CHIP.color, background: WORKFLOW_NEEDS_YOU_CHIP.fill }}>
              <span aria-hidden className="term-dot-i" />{WORKFLOW_NEEDS_YOU_CHIP.label}
            </span>
          )}
          cardId={id}
          minimizeLabel="Shrink Needs you"
          onMinimize={onMinimize}
          focusTitle={focusTitle}
          onFocused={onFocused}
        />
        {text ? <p className="shell-notice-text ask-notice-question">{text}</p> : null}
        {head.peer ? (
          <p className="shell-notice-muted ask-notice-from">
            From <LaptopIcon size="sm" /> {head.peer.approval.fromMachine || 'another machine'}{head.peer.approval.fromTitle ? ` · “${head.peer.approval.fromTitle}”` : ''}
          </p>
        ) : null}
        {approval?.detail ? <CommandDetail className={`ask-notice-detail${head.peer ? ' ask-notice-detail--prose' : ''}`}>{approval.detail}</CommandDetail> : null}
        {head.peer ? <div className="ask-approval-facts ask-notice-facts"><ApprovalFact fact={peerPermissionFact(head.peer)} /></div> : null}
        {askedRisks.length > 0 && <div className="ask-approval-facts ask-notice-facts">{askedRisks.map((fact, i) => <ApprovalFact key={i} fact={fact} />)}</div>}
        {asked?.body?.code ? <CommandDetail className="ask-notice-detail">{asked.body.text}</CommandDetail> : null}
        <div className="shell-notice-foot">
          {asked ? askedChoices.map(({ label: choice, look }) => (
            <Button
              key={choice}
              variant={look.variant}
              size="decision"
              className={`ask-notice-cta ${look.className}`}
              danger={choice === asked.approve && asked.danger}
              busy={sending === choice}
              busyLabel={`${choice}…`}
              aria-disabled={sending !== null || undefined}
              onClick={(e) => {
                e.stopPropagation();
                if (present && sending === null && mayAnswer(e)) answer(head, choice);
              }}
            >
              {choice}
            </Button>
          )) : head.kind === 'question' ? (
            <Button
              variant="primary"
              size="decision"
              className="ask-notice-cta"
              aria-label={`Open ${label} and answer the agent's question`}
              onClick={(e) => {
                e.stopPropagation();
                if (present) open(head);
              }}
            >
              Answer
            </Button>
          ) : choices.map((option) => (
            <Button
              key={option.optionId}
              variant={permissionDecisionLook(option.kind).variant}
              size="decision"
              className={`ask-notice-cta ${permissionDecisionLook(option.kind).className}`}
              disabled={option.disabled}
              busy={sending === option.optionId}
              busyLabel={`${permissionOptionLabel(head, option)}…`}
              aria-disabled={sending !== null || undefined}
              onClick={(e) => {
                e.stopPropagation();
                if (present && sending === null && mayAnswer(e)) answer(head, option.optionId);
              }}
            >
              {permissionOptionLabel(head, option)}
            </Button>
          ))}
          {rest.length > 0 && shown > 0 && <span className="shell-notice-muted">+{rest.length} more</span>}
          {rest.length > shown && (
            <Button
              variant="ghost"
              size="decision"
              className={shown > 0 ? 'shell-notice-end' : undefined}
              aria-expanded={showAll}
              aria-controls={rows.length > 0 ? listId : undefined}
              onClick={(e) => { e.stopPropagation(); setShowAll((value) => !value); }}
            >
              {showAll ? 'Fewer' : shown > 0 ? `All ${rest.length}` : `+${rest.length} more`}
            </Button>
          )}
        </div>
        </NoticeHeadSwap>
      </div>
      {rows.length > 0 && (
        <div className="ask-notice-rest">
          <ul id={listId} className={`ask-notice-list term-scrollbar${showAll ? ' ask-notice-list--all' : ''}`}>
            {rows.map((item) => {
              const age = ageOf(item, now);
              const title = labelFor(item);
              return (
                <li key={item.key}>
                  <button
                    type="button"
                    className="t-row-hover t-row-focus ask-notice-row"
                    aria-label={`${title}, ${kindWord(item)}${age ? age.spoken : ''}`}
                    onClick={() => { if (present) open(item); }}

                  >
                    <span className="ask-notice-row-title">{title}</span>
                    <span className="ask-notice-row-kind"> · {kindWord(item)}</span>
                    {age && <span className="ask-notice-row-age">{age.text}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </section>
  );
}
