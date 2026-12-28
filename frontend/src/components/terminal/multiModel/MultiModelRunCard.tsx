import React, { useCallback, useRef, useState } from 'react';
import {
  MULTI_MODEL_LIMITS,
  MULTI_MODEL_STEP_IN_FLIGHT,
  chatPermissionChoiceParts,
  joinAnd,
  type MultiModelPlanEdit,
  type MultiModelRunView,
  type MultiModelStepStatus,
  type MultiModelThreadView,
  type WorkflowRunDtoV1,
} from 'michi-shared';
import { WORKFLOW_START_REQUESTED_LABEL } from '../workflows/workflowPresentation';
import { WorkflowApprovals } from '../workflows/WorkflowApprovals';
import { StepRunChildren, threadRunId, useCardRuns, workflowStepRunId } from '../workflows/StepRunChildren';
import { MenuPresence } from '../../ContextMenu';
import MarkdownContent from '../../MarkdownContent';
import { Button } from '../../ui/controls';
import { CjkWrap } from '../../ui/CjkWrap';
import { useOptionalChatActions, useStructuralSelector } from '../../../state/chatStore';
import type { ChatNodeState } from '../../../state/chatTypes';
import type { WorkflowPendingKind } from '../../../state/workflowDomain';
import type { AgentResourceIdentity } from '../../../state/agentIdentity';
import { workspaceBackendApiBase } from '../../../config/backendConnections';
import { effectiveChatPermissionChoice, usePermissionPreferences } from '../../../hooks/usePermissionPreferences';
import { formatMessageTime } from '../../../lib/messageTime';
import { useNow } from '../../../hooks/useNow';
import { cardClickOpens } from '../../../lib/cardClick';
import { firstControlIn, useFocusAfterAction } from '../../../hooks/useFocusAfterAction';
import {
  addendumOutcome,
  answersAreIn,
  approvalForRow,
  branches,
  branchesInFlight,
  childNodeIds,
  formatDuration,
  liveThreads,
  permissionText,
  runActions,
  runApprovals,
  runChip,
  stepLabel,
  stepName,
  stepSummaryText,
  synthesisNote,
  threadElapsed,
  threadLatest,
} from './multiModelPresentation';
import { Seat, SeatFold, SeatGrid, SeatLink, SeatLinks, type SeatProps } from '../Seat';
import { MarkIcon, type WorkMark } from '../WorkRow';
import type { FindProbe } from '../findFolds';
import { roleNode } from './compareRun';
import { CompareDrawerCard } from './CompareDrawerCard';
import { MultiModelModelPicker, useReadyModels } from './MultiModelModelPicker';
import { ApprovalLine, rowActions, threadLabel, threadPick, type CompareSkin, type DrawerFocus } from './multiModelCardParts';
import { ModelAvatar } from './ModelAvatar';
import { ChevronDownIcon, CloseIcon, ColumnsIcon, StopIcon } from '../icons';
import { useMultiModelCommands, type MultiModelCommands } from './useMultiModelCommands';
import './MultiModelSeats.css';

/**
 * A multi-model run in the chat that proposed it: a seat per model, which
 * keeps its place from the plan to its answer. While proposed a seat picks
 * its model; then it says what the branch does, its answer's opening or why
 * it failed, and opens in place under its row on the longest text the run
 * carries. The synthesis is one seat under them. A review is its branch's
 * next state; the answer before it stays in what the seat opens to.
 * Branch approvals are answered on their seat. Read-only (a Scheduled-only
 * transcript) keeps the seats, Side by side and the answers to approvals,
 * and drops the plan and run controls. The Background work drawer shows a
 * Compare's rows instead (CompareDrawerCard).
 */

const CONTEXT_WORD = { fork: 'With context', fresh: 'Fresh' } as const;
const CONTEXT_EXPLAINED = {
  fork: "With context: inherits this conversation's history",
  fresh: 'Fresh: only the prompt the agent wrote',
} as const;

type CallerPermission = Pick<ChatNodeState, 'projectId' | 'permissionMode' | 'permissionApproveForMe'>;
const sameCallerPermission = (a: CallerPermission | undefined, b: CallerPermission | undefined) => a === b
  || (!!a && !!b && a.projectId === b.projectId && a.permissionMode === b.permissionMode && a.permissionApproveForMe === b.permissionApproveForMe);

/** The caller's permission as it would run now, global setting first (the backend resolves it again at each branch's creation). */
function LivePermissionText({ nodeId, view }: { nodeId: string; view: MultiModelRunView }) {
  // Structural fields only, so the caller's streaming reply leaves the line alone.
  const caller = useStructuralSelector(useCallback((nodes: Record<string, ChatNodeState>) => {
    const node = nodes[nodeId];
    return node && { projectId: node.projectId, permissionMode: node.permissionMode, permissionApproveForMe: node.permissionApproveForMe };
  }, [nodeId]), sameCallerPermission);
  const preferences = usePermissionPreferences(caller ? workspaceBackendApiBase(caller.projectId) : undefined);
  // Until a remote backend's settings arrive, the mode it resolved for the plan.
  if (!caller || preferences.loading) return <>{permissionText(view)}</>;
  const { mode, approveForMe } = chatPermissionChoiceParts(effectiveChatPermissionChoice(preferences, caller));
  return <>{permissionText({ permissionMode: mode, approveForMe: approveForMe || undefined })}</>;
}

/** Whose model the open picker picks, what its list hangs under, and the end of the seat it is in. */
interface OpenPicker { key: string; anchor: HTMLElement; through?: HTMLElement | null }
/** The picker of "+ Add model". */
const ADD = 'add';

const CARD_CLASS = 'chat-ground seat-ground mm-seats';

/** Three across; two and four go two by two. */
const columnsFor = (count: number): 2 | 3 => (count === 2 || count === 4 ? 2 : 3);

/** Where SeatGrid put a seat: its foot stands right under it. */
interface Spot { index: number; count: number; columns: number }
const ALONE: Spot = { index: 0, count: 1, columns: 2 };

function footStyle({ index, count, columns }: Spot): React.CSSProperties {
  const row = Math.floor(index / columns);
  const inRow = Math.min(columns, count - row * columns);
  return { '--seat-order': row * 10 + 3 + (index % columns), '--seat-order-narrow': index * 2, '--seat-span': 6 / inRow } as React.CSSProperties;
}

/**
 * The end of a seat's tile: its own controls, which a button cannot hold, and
 * the Runs its branch spawned. Every seat has one, so tiles side by side end
 * together. A press beside its controls is the seat's.
 */
function SeatFoot({ seatKey, mark, spot, opens, children }: { seatKey: string; mark: WorkMark | null; spot: Spot; opens?: boolean; children?: React.ReactNode }) {
  return (
    <div
      className="mm-seat-foot"
      data-testid="mm-seat-foot"
      data-key={seatKey}
      data-mark={mark ?? undefined}
      style={footStyle(spot)}
      onClick={opens ? (event) => {
        if (!cardClickOpens(event)) return;
        event.currentTarget.parentElement?.querySelector<HTMLElement>(`button.seat[data-key="${seatKey}"]`)?.click();
      } : undefined}
    >
      {children}
    </div>
  );
}

const footOf = (seat: HTMLElement) => seat.parentElement?.querySelector<HTMLElement>(`.mm-seat-foot[data-key="${seat.dataset.key}"]`);

function CardHead({ mark, title, children }: { mark?: WorkMark; title: string; children?: React.ReactNode }) {
  return (
    <div className="seat-ground__head">
      {mark && <span className="mm-head-mark" data-mark={mark}><MarkIcon mark={mark} /></span>}
      <h3 className="mm-title">{title}</h3>
      {children}
    </div>
  );
}

function Prose({ text }: { text: string }) {
  return <MarkdownContent text={text} size="sm" style={{ fontSize: 'var(--fs-lg)', lineHeight: 1.55 }} />;
}

// ─── plan ───────────────────────────────────────────────────────────────

function PlanSeat({ thread, name, controls, pending, spot, open, onPick, onEdit, removable = true, contextTag = true, onSwitchContext }: {
  thread: MultiModelThreadView;
  /** The compare skin's synthesis: "Synthesis", with its model under it. */
  name?: string;
  controls: boolean;
  pending: boolean;
  spot: Spot;
  /** Its picker is open. */
  open: boolean;
  onPick: (anchor: HTMLElement, through?: HTMLElement | null) => void;
  onEdit: (edit: MultiModelPlanEdit) => void;
  /** Remove shows with the controls (the compare skin keeps its only branch, and its synthesis). */
  removable?: boolean;
  /** The With context / Fresh tag (the compare skin's synthesis has none). */
  contextTag?: boolean;
  /** The compare skin's branch: a click on the tag switches the context, then explains the new one. */
  onSwitchContext?: () => void;
}) {
  const [explain, setExplain] = useState(false);
  // × and Undo swap for each other once the edit lands; focus follows to whichever shows.
  const toggleRef = useRef<HTMLButtonElement>(null);
  const contextRef = useRef<HTMLButtonElement>(null);
  const focusAfter = useFocusAfterAction(pending);
  const edit = (change: MultiModelPlanEdit) => { focusAfter(() => toggleRef.current); onEdit(change); };
  const switchContext = onSwitchContext && (() => { setExplain(true); focusAfter(() => contextRef.current); onSwitchContext(); });
  const label = threadLabel(thread);
  const picks = controls && !thread.removed;
  const pickButton: SeatProps['button'] & { 'data-picker-toggle': string } = {
    'aria-label': `Replace ${label}`,
    'aria-expanded': open,
    'aria-haspopup': 'dialog',
    'data-picker-toggle': '',
    title: thread.promptPreview || undefined,
    disabled: pending,
    onClick: (event) => onPick(event.currentTarget, footOf(event.currentTarget)),
  };
  return (
    <>
      <Seat
        size="l"
        mark={null}
        lead={name ? undefined : <ModelAvatar runtimeId={thread.runtimeId} label={thread.runtimeLabel} />}
        corner={picks ? <ChevronDownIcon size="sm" /> : undefined}
        sub={name ? label : thread.modelLabel}
        second={thread.removed ? undefined : thread.promptPreview}
        className={thread.removed ? 'is-removed' : undefined}
        data-testid="mm-plan-row"
        data-key={thread.key}
        button={picks ? pickButton : null}
      >
        {name ?? thread.runtimeLabel}
      </Seat>
      <SeatFoot seatKey={thread.key} mark={null} spot={spot}>
        {thread.removed ? controls && (
          <SeatLinks>
            <button ref={toggleRef} type="button" className="seat-link" data-strong="" disabled={pending} aria-label={`Undo removing ${label}`} onClick={() => edit({ op: 'restore', key: thread.key })}>Undo</button>
          </SeatLinks>
        ) : (contextTag || (controls && removable)) && (
          <div className="mm-tags">
            {contextTag && (
              <button ref={contextRef} type="button" className="seat-link" title={CONTEXT_EXPLAINED[thread.context]} aria-expanded={explain}
                disabled={switchContext ? pending : undefined} onClick={switchContext ?? (() => setExplain((value) => !value))}>
                {CONTEXT_WORD[thread.context]}
              </button>
            )}
            {controls && removable && (
              <button ref={toggleRef} type="button" className="t-icon-btn t-rest-ink mm-remove" title="Remove" aria-label={`Remove ${label}`} disabled={pending} onClick={() => edit({ op: 'remove', key: thread.key })}><CloseIcon size="sm" /></button>
            )}
          </div>
        )}
        {explain && !thread.removed && <p className="mm-explain">{CONTEXT_EXPLAINED[thread.context]}</p>}
      </SeatFoot>
    </>
  );
}

function PlanCard({ run, view, identity, pending, error, controls, cardRef, focusAfter, compare }: {
  run: WorkflowRunDtoV1;
  view: MultiModelRunView;
  identity: AgentResourceIdentity;
  pending?: WorkflowPendingKind;
  error?: string;
  controls: MultiModelCommands | null;
  cardRef: React.RefObject<HTMLElement | null>;
  /** Start and Cancel replace this card: focus goes to the pressed control while it stays, else the next card. */
  focusAfter: (find: () => HTMLElement | null | undefined) => void;
  compare?: CompareSkin;
}) {
  const chat = useOptionalChatActions();
  const ready = useReadyModels(identity.backendConnectionId, run.workspaceId);
  const [picker, setPicker] = useState<OpenPicker | null>(null);
  const closePicker = useCallback(() => setPicker(null), []);
  const addRef = useRef<HTMLSpanElement>(null);
  const live = liveThreads(view);
  const busy = !!pending;
  const addDisabled = busy || live.length >= MULTI_MODEL_LIMITS.threads || view.threads.length >= MULTI_MODEL_LIMITS.rows;
  const synthesisRow = compare?.synthesis ?? null;
  const unavailable = compare?.unavailable ?? [];
  const startRequested = run.scriptPlan?.startRequested;
  // The compare skin's plan always has a branch: compare.js runs one to five.
  const removable = !compare || live.length > 1;
  const switchContext = compare && controls ? compare.commands?.context : undefined;
  const swapFocus = (pressed: HTMLElement) => focusAfter(() => (pressed.isConnected ? pressed : firstControlIn(cardRef.current)));
  const edit = (change: MultiModelPlanEdit) => {
    // The compare skin's removed branch leaves the plan (no Undo): focus goes on to Add model.
    if (compare && change.op === 'remove') focusAfter(() => addRef.current?.querySelector('button') ?? firstControlIn(cardRef.current));
    controls?.edit(change);
  };
  const pickFor = (key: string) => (anchor: HTMLElement, through?: HTMLElement | null) => (
    setPicker((current) => (current?.key === key ? null : { key, anchor, through })));
  const count = view.threads.length;
  const columns = columnsFor(count);
  const replacing = !picker || picker.key === ADD ? undefined
    : picker.key === synthesisRow?.key ? synthesisRow : view.threads.find((thread) => thread.key === picker.key);
  return (
    <section ref={cardRef} tabIndex={-1} className={CARD_CLASS} data-testid="multi-model-card" data-phase="proposed" aria-label={`Multi-model plan ${view.title}${startRequested ? '' : ', needs you'}`}>
      <CardHead mark={startRequested ? undefined : 'waiting'} title={view.title} />
      {startRequested && <p className="mm-line" role="status">{WORKFLOW_START_REQUESTED_LABEL}</p>}
      <SeatGrid label="Models" columns={columns}>
        {view.threads.map((thread, index) => (
          <PlanSeat
            key={thread.key}
            thread={thread}
            controls={!!controls}
            pending={busy}
            spot={{ index, count, columns }}
            open={picker?.key === thread.key}
            onPick={pickFor(thread.key)}
            onEdit={edit}
            removable={removable}
            onSwitchContext={switchContext && (() => switchContext(thread.key, thread.context === 'fork' ? 'fresh' : 'fork'))}
          />
        ))}
      </SeatGrid>
      {synthesisRow ? (
        // The compare skin writes its synthesis on a model of its own.
        <SeatGrid className="mm-synthesis">
          <PlanSeat
            thread={synthesisRow}
            name="Synthesis"
            controls={!!controls}
            pending={busy}
            spot={ALONE}
            open={picker?.key === synthesisRow.key}
            onPick={pickFor(synthesisRow.key)}
            onEdit={edit}
            removable={false}
            contextTag={false}
          />
        </SeatGrid>
      ) : !compare && (
        <p className="mm-flow">
          <span aria-hidden="true">{['Answer', ...(view.reviewRounds > 0 ? [`Review ×${view.reviewRounds}`] : []), `Synthesis by ${view.callerRuntimeLabel}`].join(' → ')}</span>
          <span className="sr-only">{`Answer, ${view.reviewRounds > 0 ? `review ×${view.reviewRounds}, ` : ''}then the synthesis, written by ${view.callerRuntimeLabel}`}</span>
        </p>
      )}
      {!startRequested && unavailable.length > 0 && <p className="mm-line" data-tone="waiting" role="status">{joinAnd(unavailable)} can&apos;t run now. Pick another model to start.</p>}
      {error && <p role="alert" className="mm-line" data-tone="failed">{error}</p>}
      <p className="mm-made">
        Same permissions as this chat ({chat ? <LivePermissionText nodeId={view.callerNodeId} view={view} /> : permissionText(view)})
      </p>
      {controls && (
        <div className="mm-acts">
          {!startRequested && <Button busy={pending === 'start'} busyLabel="Starting…" variant="primary" disabled={live.length === 0 || (busy && pending !== 'start') || unavailable.length > 0}
            title={live.length === 0 ? 'Add a model first' : unavailable.length > 0 ? 'Pick another model for the one that can’t run now' : undefined}
            onClick={(event) => { swapFocus(event.currentTarget); controls.start(); }}>
            {`Start ${branches(live.length)}`}
          </Button>}
          <span ref={addRef}>
            <Button variant="ghost" disabled={addDisabled} aria-expanded={picker?.key === ADD} data-picker-toggle="" onClick={(event) => pickFor(ADD)(event.currentTarget)}>＋ Add model</Button>
          </span>
          <Button variant="ghost" className="mm-acts__end" disabled={busy} onClick={(event) => { swapFocus(event.currentTarget); controls.cancel(); }}>Cancel</Button>
        </div>
      )}
      <MenuPresence>
        {picker && (picker.key === ADD || replacing) && (
          <MultiModelModelPicker
            key={picker.key}
            anchor={picker.anchor}
            through={picker.through}
            title={replacing ? `Replace ${threadLabel(replacing)}` : 'Add a model'}
            ready={ready.state}
            workflowAccess={run.scriptPlan?.roles.find((role) => role.key === picker.key)?.access}
            onLoad={ready.load}
            current={replacing ? threadPick(replacing) : undefined}
            // The compare skin's synthesis does not answer beside the branches: any model is free for it.
            taken={replacing && replacing === synthesisRow ? [] : live.filter((thread) => thread !== replacing).map(threadPick)}
            onClose={closePicker}
            onPick={(pick) => {
              setPicker(null);
              controls?.edit(replacing ? { op: 'replace', key: replacing.key, pick } : { op: 'add', pick });
            }}
          />
        )}
      </MenuPresence>
    </section>
  );
}

// ─── progress ───────────────────────────────────────────────────────────

/** A step's status in its seat's corner; intentional stops are not failures. */
const MARK: Record<MultiModelStepStatus, WorkMark> = {
  pending: 'pending', queued: 'pending', running: 'running', waiting: 'waiting', completed: 'done', failed: 'failed',
  stopped: 'stopped', skipped: 'stopped', cancelled: 'stopped', interrupted: 'stopped',
};

/** What an opened seat reads: each step that said something, the latest first, named once there are two. */
interface Said { step: number; name: string; text: string; markdown?: boolean; failed?: boolean }

function saidBy(view: MultiModelRunView, thread: MultiModelThreadView): Said[] {
  return thread.steps.flatMap((state, step): Said[] => {
    const name = stepName(view, step);
    // The longest the run carries: the start of the answer, or while it runs the last of what it wrote.
    const text = state.excerpt ?? state.summary;
    if (text) return [{ step, name, text, markdown: true }];
    if (!state.error) return [];
    return [{ step, name, text: state.status === 'skipped' && step > 0 ? `Didn't take part: ${state.error}` : state.error, failed: state.status === 'failed' }];
  }).reverse();
}

function SaidText({ said }: { said: readonly Said[] }) {
  return (
    <>
      {said.map((part) => (
        <div key={part.step} className="mm-said" data-step={part.step} data-tone={part.failed ? 'failed' : undefined}>
          {said.length > 1 && <div className="mm-said__step">{part.name}</div>}
          {part.markdown ? <Prose text={part.text} /> : part.text}
        </div>
      ))}
    </>
  );
}

/** The opening of a text its seat opens to: find reads the whole of it there, once. */
const opening = (text: string) => <span data-find-skip=""><CjkWrap text={text} /></span>;

/** A branch, from Start to its answer and the reviews after it; or the compare skin's synthesis. */
function AnswerSeat({ run, view, thread, spot, now, pending, controls, onAnswer, picking, onPick, onOpenDrawer, onOpenBranch, compare, ended, synthesis, children }: {
  run: WorkflowRunDtoV1;
  view: MultiModelRunView;
  thread: MultiModelThreadView;
  spot: Spot;
  now: number;
  pending?: WorkflowPendingKind;
  controls: MultiModelCommands | null;
  onAnswer?: MultiModelCommands['answer'];
  /** Its Replace model is open. */
  picking?: boolean;
  onPick?: (anchor: HTMLElement) => void;
  onOpenDrawer?: (focus?: DrawerFocus) => void;
  onOpenBranch?: (childNodeId: string) => void;
  compare?: CompareSkin;
  /** Every branch has ended: the answers stand side by side. */
  ended?: boolean;
  /** The compare skin's synthesis, on a model of its own: what it says once written, why it never was. */
  synthesis?: { text?: string; note?: string };
  /** The Runs its branch spawned (StepRunChildren). */
  children?: React.ReactNode;
}) {
  // Its latest step that ran; before one did, the answer it is to give.
  const step = threadLatest(thread, now)?.step ?? 0;
  const state = thread.steps[step];
  if (!state) return null;
  const { status } = state;
  const mark = MARK[status];
  const label = stepLabel(synthesis ? 'synthesis' : step === 0 ? 'answer' : 'review', status);
  const elapsed = threadElapsed(state, now);
  const waits = status === 'waiting';
  const approval = waits ? approvalForRow(run, thread.key, step) : undefined;
  const openBranch = onOpenBranch && thread.childNodeId ? () => onOpenBranch(thread.childNodeId!) : undefined;
  const { retry, replace, stop: stopControl } = rowActions(view, thread, step, controls, pending, compare);
  // The multi-model run's seats have no Stop (its drawer does); the compare skin's do.
  const stop = compare ? stopControl : undefined;
  const said = synthesis?.text ? [{ step: 0, name: label, text: synthesis.text, markdown: true }] : saidBy(view, thread);

  let second: SeatProps['second'];
  let tone: SeatProps['secondTone'];
  if (waits) {
    second = `Waiting for you: ${!approval ? 'your answer in the branch' : approval.detail ? approval.title : 'your approval'}`;
    tone = 'waiting';
  } else if (status === 'failed') {
    second = <CjkWrap text={state.error ?? label} />;
    tone = 'failed';
  } else if (status === 'completed') {
    const text = stepSummaryText(synthesis ? { summary: synthesis.text } : state);
    second = text ? opening(text) : label;
  } else if (MULTI_MODEL_STEP_IN_FLIGHT.has(status)) {
    // A review says it is one: its seat showed an answer already.
    second = state.now && step > 0 ? `${label} · ${state.now}` : state.now ?? label;
  } else {
    second = synthesis ? synthesis.note : state.error ?? label;
  }

  const stopLink = stop && <SeatLink disabled={stop.disabled} onClick={() => controls!.stopThread(thread.key)}>Stop</SeatLink>;
  const replaceLink = replace && (
    <SeatLink disabled={replace.disabled} aria-expanded={!!picking} data-picker-toggle="" onClick={(event) => onPick?.(event.currentTarget)}>Replace model</SeatLink>
  );
  // What waits, and what ended without an answer, is dealt with on the seat; the rest in what it opens to.
  const fixes = !waits && status !== 'completed' && !!(retry || replace);
  const find: FindProbe = (query) => said.some((part) => query.text(part.text));
  return (
    <>
      <SeatFold
        foldKey={`mm:${run.id}:${thread.key}`}
        size="l"
        mark={mark}
        spoken={label}
        lead={synthesis ? undefined : <ModelAvatar runtimeId={thread.runtimeId} label={thread.runtimeLabel} />}
        sub={synthesis ? threadLabel(thread) : thread.modelLabel}
        end={elapsed === undefined ? undefined : formatDuration(elapsed)}
        second={second}
        secondTone={tone}
        data-testid={ended ? 'mm-col' : 'mm-row'}
        data-key={thread.key}
        data-step={String(step)}
        // The whole text takes the place of its opening.
        data-whole={status === 'completed' && said.length > 0 ? '' : undefined}
        find={find}
        body={(
          <>
            {/* Why it failed stays on the seat. */}
            <SaidText said={status === 'failed' ? said.filter((part) => part.step !== step) : said} />
            <SeatLinks>
              {openBranch && !waits && <SeatLink strong onClick={openBranch}>Open branch</SeatLink>}
              {!waits && stopLink}
              {!waits && !fixes && replaceLink}
              {onOpenDrawer && <SeatLink end onClick={() => onOpenDrawer({ threadKey: thread.key, step })}>Open in Background work</SeatLink>}
            </SeatLinks>
          </>
        )}
      >
        {synthesis ? 'Synthesis' : thread.runtimeLabel}
      </SeatFold>
      <SeatFoot seatKey={thread.key} mark={mark} spot={spot} opens>
        {approval && (
          <ApprovalLine approval={approval} busy={pending === 'answer'} onAnswer={onAnswer} onOpenBranch={openBranch}
            stop={stop && <button type="button" className="linkbtn" disabled={stop.disabled} onClick={() => controls!.stopThread(thread.key)}>Stop</button>} />
        )}
        {waits && !approval && (openBranch || stopLink) && (
          <SeatLinks>
            {openBranch && <SeatLink strong onClick={openBranch}>Open branch</SeatLink>}
            {stopLink}
          </SeatLinks>
        )}
        {state.notice && <p className="mm-notice" data-tone="waiting">{state.notice}</p>}
        {fixes && (
          <SeatLinks>
            {retry && <SeatLink strong disabled={retry.disabled} onClick={() => controls!.retryThread(thread.key)}>Retry</SeatLink>}
            {replaceLink}
          </SeatLinks>
        )}
        {children}
      </SeatFoot>
    </>
  );
}

/** Scroll the caller's pane to one of its messages (TPane's michi:scroll-to-message, which flashes it). */
function scrollToMessage(nodeId: string, messageId: string): void {
  window.dispatchEvent(new CustomEvent('michi:scroll-to-message', { detail: { nodeId, messageId } }));
}

/** The multi-model run's own synthesis, which the chat that asked writes as its next reply. */
function ChatSynthesis({ run, view, now, retry, onOpenDrawer }: {
  run: WorkflowRunDtoV1;
  view: MultiModelRunView;
  now: number;
  /** The run's Retry, when it re-runs the synthesis or its addendum. */
  retry?: React.ReactNode;
  onOpenDrawer?: (focus?: DrawerFocus) => void;
}) {
  const { status, summary, error, addenda, messageId } = view.synthesis;
  const note = synthesisNote(view);
  const addendum = addendumOutcome(view);
  const writing = status === 'queued' || status === 'running';
  const mark: WorkMark = writing ? 'running' : status === 'completed' ? 'done' : status === 'failed' ? 'failed' : note ? 'stopped' : 'pending';
  const elapsed = threadElapsed(view.synthesis, now);
  // Once an addendum exists, the latest reply the run wrote is where to read it.
  const writtenId = addenda ? view.lastMessageId ?? messageId : messageId;
  const words = writing ? `${view.callerModelLabel} is writing the synthesis…` : note?.text;
  const seat = {
    size: 'l',
    mark,
    sub: `${view.callerRuntimeLabel} · ${view.callerModelLabel}`,
    end: elapsed === undefined ? undefined : formatDuration(elapsed),
    second: summary ? opening(stepSummaryText({ summary })) : words,
    secondTone: mark === 'failed' ? 'failed' : 'muted',
    'data-testid': 'mm-synthesis',
    'data-key': 'synthesis',
  } as const;
  const told = summary ?? error;
  return (
    <>
      {told || (onOpenDrawer && mark !== 'pending') ? (
        <SeatFold
          {...seat}
          foldKey={`mm:${run.id}:synthesis`}
          data-whole={summary ? '' : undefined}
          find={(query) => query.text(told)}
          body={(
            <>
              {summary ? <div className="mm-said"><Prose text={summary} /></div> : error}
              {onOpenDrawer && <SeatLinks><SeatLink end onClick={() => onOpenDrawer()}>Open in Background work</SeatLink></SeatLinks>}
            </>
          )}
        >
          Synthesis
        </SeatFold>
      ) : <Seat {...seat}>Synthesis</Seat>}
      <SeatFoot seatKey="synthesis" mark={mark} spot={ALONE} opens>
        {status === 'completed' && (writtenId
          ? <SeatLinks><SeatLink strong onClick={() => scrollToMessage(view.callerNodeId, writtenId)}>Synthesis below ↓</SeatLink></SeatLinks>
          : <p className="mm-notice">Synthesis below</p>)}
        {addendum && <p className="mm-notice" data-tone={addendum.tone === 'fail' ? 'failed' : undefined} data-testid="mm-addendum">{addendum.text}</p>}
        {retry && <div className="mm-retry">{retry}</div>}
      </SeatFoot>
    </>
  );
}

/** A run at work or done says only its time: its seats show the rest. */
const QUIET_CHIP: ReadonlySet<string> = new Set(['Running', 'Done']);

function ProgressCard({ run, view, identity, pending, error, controls, onAnswer, onOpenDrawer, cardRef, compare }: {
  run: WorkflowRunDtoV1;
  view: MultiModelRunView;
  identity: AgentResourceIdentity;
  pending?: WorkflowPendingKind;
  error?: string;
  controls: MultiModelCommands | null;
  onAnswer?: MultiModelCommands['answer'];
  onOpenDrawer?: (focus?: DrawerFocus) => void;
  cardRef: React.RefObject<HTMLElement | null>;
  compare?: CompareSkin;
}) {
  const chat = useOptionalChatActions();
  const branchRuns = useCardRuns(run);
  const childrenOf = (thread: MultiModelThreadView) => {
    const node = compare ? roleNode(run, thread.key) : undefined;
    const id = node ? workflowStepRunId(run.id, node, branchRuns) : threadRunId(branchRuns, thread.childNodeId);
    return id ? <StepRunChildren runId={id} workspaceId={run.workspaceId} /> : null;
  };
  const ready = useReadyModels(identity.backendConnectionId, run.workspaceId);
  const [picker, setPicker] = useState<OpenPicker | null>(null);
  const closePicker = useCallback(() => setPicker(null), []);
  const now = useNow(1_000, view.phase === 'running');
  const live = liveThreads(view);
  const chip = runChip(run, view, now);
  const children = childNodeIds(view);
  const onOpenBranch = chat ? (childNodeId: string) => chat.openPanesSideBySide(view.callerNodeId, [childNodeId], { focusNodeId: childNodeId }) : undefined;
  const { stopAll, retry: runRetry } = runActions(view, { readOnly: !controls, busy: !!pending });
  // The workflow engine retries a step, not the run: the compare skin's Retry is on its seats.
  const retry = compare ? undefined : runRetry;
  // Stop is for the branches: with only the synthesis left, there is nothing to stop here.
  const stopBranches = stopAll && branchesInFlight(view) ? stopAll : undefined;
  // Run Retry sits by what it re-runs: a failed synthesis or addendum on its seat, the rest under the title.
  const retryInSynthesis = retry?.target === 'synthesis' || retry?.target === 'addendum';
  // What the run itself asks (a spent budget, a replay gone another way): on no seat, so under them.
  const asks = runApprovals(run);
  // A paused run says why, unless its ask already does.
  const detail = view.phase !== 'running' || (run.status === 'paused' && asks.length === 0) ? run.statusDetail : undefined;
  const runRetryButton = retry && controls && (
    <Button size="sm" variant="secondary" disabled={retry.disabled} onClick={controls.retryRun}>
      {retry.target === 'rows' && view.phase === 'completed' ? 'Retry failed' : 'Retry'}
    </Button>
  );
  const count = live.length;
  const columns = columnsFor(count);
  const ended = answersAreIn(view);
  const synthesisRow = compare?.synthesis;
  const shared = { run, view, now, pending, controls, onAnswer, onOpenDrawer, onOpenBranch, compare };
  const pickFor = (key: string) => (anchor: HTMLElement) => setPicker((current) => (current?.key === key ? null : { key, anchor }));
  // Its branch may start again while the list is open: then there is nothing to replace.
  const replacing = picker ? live.find((thread) => (
    thread.key === picker.key && !!rowActions(view, thread, threadLatest(thread, now)?.step ?? 0, controls, undefined, compare).replace)) : undefined;
  return (
    <section
      ref={cardRef}
      tabIndex={-1}
      className={CARD_CLASS}
      data-testid="multi-model-card"
      data-phase={view.phase}
      aria-label={`Multi-model ${view.title}, ${chip.label.toLowerCase()}`}
    >
      <CardHead mark={chip.tone === 'wait' ? 'waiting' : undefined} title={view.title}>
        <span className="mm-chip" data-testid="mm-chip" data-tone={chip.tone}>
          <span className={QUIET_CHIP.has(chip.label) ? 'sr-only' : undefined}>{chip.label}</span>
          {chip.time && <span>{chip.time}</span>}
        </span>
        {chat && children.length > 0 && (
          <button type="button" className="t-icon-btn t-rest-ink" title="Side by side" aria-label="Side by side" onClick={() => chat.openPanesSideBySide(view.callerNodeId, children)}><ColumnsIcon size="lg" /></button>
        )}
        {stopBranches && controls && (
          <button type="button" className="t-icon-btn t-rest-ink" title="Stop all" aria-label="Stop all" aria-busy={pending === 'stop' || undefined} disabled={stopBranches.disabled} onClick={controls.stop}><StopIcon size="lg" filled /></button>
        )}
      </CardHead>
      {(detail || (runRetryButton && !retryInSynthesis)) && (
        <div className="mm-line mm-status">
          {detail && <span>{detail}</span>}
          {!retryInSynthesis && runRetryButton}
        </div>
      )}
      <SeatGrid label="Answers" columns={columns} className="mm-answers">
        {live.map((thread, index) => (
          <AnswerSeat
            key={thread.key}
            {...shared}
            thread={thread}
            spot={{ index, count, columns }}
            picking={picker?.key === thread.key}
            onPick={pickFor(thread.key)}
            ended={ended}
          >
            {childrenOf(thread)}
          </AnswerSeat>
        ))}
      </SeatGrid>
      {count === 3 && <div className="mm-join" aria-hidden="true" />}
      <SeatGrid className="mm-synthesis">
        {!compare ? <ChatSynthesis run={run} view={view} now={now} retry={retryInSynthesis ? runRetryButton : undefined} onOpenDrawer={onOpenDrawer} />
          : synthesisRow && (
            <AnswerSeat {...shared} thread={synthesisRow} spot={ALONE} synthesis={{ text: compare.synthesisText, note: synthesisNote(view)?.text }}>
              {childrenOf(synthesisRow)}
            </AnswerSeat>
          )}
      </SeatGrid>
      {asks.length > 0 && <div className="mm-asks"><WorkflowApprovals run={{ ...run, approvals: asks }} busy={pending === 'answer'} onAnswer={onAnswer} /></div>}
      {error && <p role="alert" className="mm-line" data-tone="failed">{error}</p>}
      <p className="mm-made mm-made--run">
        {/* The compare skin's run says its permission once its plan carries it (scriptPlan.permission). */}
        {(!compare || compare.permission) && <span title="Same permissions as this chat">{permissionText(view)}</span>}
        {view.startedAt !== undefined && <span data-testid="mm-start-time">{formatMessageTime(view.startedAt)}</span>}
      </p>
      <MenuPresence>
        {picker && replacing && (
          <MultiModelModelPicker
            key={picker.key}
            anchor={picker.anchor}
            title={`Replace ${threadLabel(replacing)}`}
            ready={ready.state}
            workflowAccess={run.scriptPlan?.roles.find((role) => role.key === replacing.key)?.access}
            onLoad={ready.load}
            current={threadPick(replacing)}
            taken={live.filter((other) => other !== replacing).map(threadPick)}
            onClose={closePicker}
            onPick={(pick) => { setPicker(null); controls?.replaceThread(replacing.key, pick); }}
          />
        )}
      </MenuPresence>
    </section>
  );
}

/** A proposal that was cancelled or replaced before Start: one line. */
function CancelledPlanCard({ run, view, cardRef }: { run: WorkflowRunDtoV1; view: MultiModelRunView; cardRef: React.RefObject<HTMLElement | null> }) {
  const replaced = run.statusDetail === 'Replaced by a newer plan';
  return (
    <section ref={cardRef} tabIndex={-1} className={`${CARD_CLASS} is-compact`} data-testid="multi-model-card" data-phase="cancelled" aria-label={`Multi-model plan ${view.title}, ${replaced ? 'replaced' : 'cancelled'}`}>
      <CardHead title={view.title}><span className="mm-chip">{replaced ? 'Replaced by a newer plan' : 'Plan cancelled'}</span></CardHead>
    </section>
  );
}

/** A run the receipt could not fetch (MultiModelReceipt): the same one line. */
export function MultiModelLoadError({ retrying, onRetry }: { retrying: boolean; onRetry: () => void }) {
  return (
    <section className={`${CARD_CLASS} is-compact`} data-testid="multi-model-card-error" aria-label="Multi-model plan, couldn't load">
      <CardHead title="Multi-model plan">
        <span className="mm-chip">Couldn&apos;t load it</span>
        <Button busy={retrying} busyLabel="Loading…" variant="ghost" size="sm" onClick={onRetry}>Retry</Button>
      </CardHead>
    </section>
  );
}

export function MultiModelRunCard({ run, identity, pending, error, readOnly, onOpenDrawer, compare, inDrawer }: {
  /** Inside the Background work drawer a Compare keeps its rows. */
  inDrawer?: boolean;
  run: WorkflowRunDtoV1;
  identity: AgentResourceIdentity;
  pending?: WorkflowPendingKind;
  error?: string;
  /** A Scheduled-only transcript: no plan or run controls; its approvals can still be answered. */
  readOnly?: boolean;
  /** Open the Background work drawer on the run, or on one branch's step. */
  onOpenDrawer?: (focus?: DrawerFocus) => void;
  /** A Compare on the script workflow engine (CompareRunCard): `run.multiModel` is its view. */
  compare?: CompareSkin;
}) {
  const multiModelCommands = useMultiModelCommands(compare ? null : identity);
  const commands = compare ? compare.commands : multiModelCommands;
  const cardRef = useRef<HTMLElement>(null);
  const focusAfter = useFocusAfterAction(!!pending);
  const view = run.multiModel;
  if (!view) return null;
  const controls = readOnly ? null : commands;
  if (view.phase === 'proposed') {
    return <PlanCard run={run} view={view} identity={identity} pending={pending} error={error} controls={controls} cardRef={cardRef} focusAfter={focusAfter} compare={compare} />;
  }
  if (view.phase === 'cancelled' && view.startedAt === undefined) return <CancelledPlanCard run={run} view={view} cardRef={cardRef} />;
  if (inDrawer && compare) {
    return <CompareDrawerCard run={run} view={view} identity={identity} pending={pending} error={error} controls={controls} onAnswer={commands?.answer} cardRef={cardRef} compare={compare} />;
  }
  return <ProgressCard run={run} view={view} identity={identity} pending={pending} error={error} controls={controls} onAnswer={commands?.answer} onOpenDrawer={onOpenDrawer} cardRef={cardRef} compare={compare} />;
}
