import { RunChip } from '../workflows/RunChip';
import { WORKFLOW_START_REQUESTED_LABEL } from '../workflows/workflowPresentation';
import React, { useCallback, useId, useRef, useState } from 'react';
import {
  MULTI_MODEL_LIMITS,
  MULTI_MODEL_STEP_IN_FLIGHT,
  chatPermissionChoiceParts,
  joinAnd,
  type MultiModelModelPick,
  type MultiModelPlanEdit,
  type MultiModelRunView,
  type MultiModelThreadView,
  type WorkflowApprovalDto,
  type WorkflowRunDtoV1,
} from 'michi-shared';
import { useApprovalArm } from '../approvalArm';
import { ToolApprovalButtons, WorkflowApprovals, toolApprovalChoices } from '../workflows/WorkflowApprovals';
import { StepRunChildren, threadRunId, useCardRuns, workflowStepRunId } from '../workflows/StepRunChildren';
import { roleNode } from './compareRun';
import { MenuPresence } from '../../ContextMenu';
import { HoverTip } from '../../ui/Popover';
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
  approvalKindWord,
  approvalText,
  branches,
  branchesInFlight,
  childNodeIds,
  defaultOpenStep,
  ENDED_ROW,
  fixesAtStep,
  formatDuration,
  isLongApproval,
  liveThreads,
  permissionText,
  runActions,
  RUN_CHIP_COLOR,
  runApprovals,
  runChip,
  stepCount,
  stepIcon,
  stepLabel,
  stepName,
  stepStates,
  stepSummaryText,
  synthesisNote,
  threadActions,
  threadBadge,
  threadElapsed,
  threadLatest,
  type ActionOptions,
  type StepState,
  type ThreadActions,
} from './multiModelPresentation';
import { tileStyle } from '../chatBlocks/cardTiles';
import { MultiModelModelPicker, useReadyModels } from './MultiModelModelPicker';
import { AvatarStack, ModelAvatar } from './ModelAvatar';
import { CheckIcon, CloseIcon, ColumnsIcon, ForkIcon, ShuffleIcon } from '../icons';
import { useMultiModelCommands, type MultiModelCommands } from './useMultiModelCommands';
import type { CompareCommands } from './useCompareCommands';
import '../workflows/runChip.css';
import '../workflows/WorkflowRunCard.css';
import './MultiModelRunCard.css';

/**
 * A multi-model run in the chat that proposed it (mock variant A′). While
 * proposed it is the plan: the user removes, restores, replaces or adds
 * models and presses Start. Then the same card shows progress step by step;
 * once every branch has ended, the answers side by side, a column each.
 * Clicking it opens the Background work drawer on the run (a row or a
 * column: on that step). Branch approvals are answered on their row.
 * Read-only (a Scheduled-only transcript) keeps the rows, columns, Side by
 * side and the answers to approvals, and drops the plan and run controls.
 */

export type DrawerFocus = { threadKey: string; step: number };

/**
 * The compare skin (CompareRunCard): a Compare that runs on the script
 * workflow engine. Its commands are the workflow engine's; its synthesis is
 * a row with its own model (swapped like a branch's before Start, with no
 * context tag or Remove). Before Start a branch is removed, added, given
 * another model or another context, as in a multi-model plan (a removed one
 * leaves the plan: no Undo); a click on the context tag switches it. After
 * Start a branch in flight has Stop, one that answered, failed or was
 * stopped has Replace model, a failed row (the synthesis too) has Retry, and
 * the run has no Retry of its own.
 */
export interface CompareSkin {
  commands: CompareCommands | null;
  synthesis: MultiModelThreadView | null;
  /** Rows whose failed step can run again. */
  retryable: ReadonlySet<string>;
  /** Branch rows whose step is queued, running or waiting. */
  stoppable: ReadonlySet<string>;
  /** Branch rows whose step answered, failed or was stopped. */
  replaceable: ReadonlySet<string>;
  /** Models that cannot run now: Start waits until another is picked. */
  unavailable: readonly string[];
  /** The plan says what permission its branches run under: the running card's footer names it. */
  permission: boolean;
}

const CONTEXT_WORD = { fork: 'With context', fresh: 'Fresh' } as const;
const CONTEXT_EXPLAINED = {
  fork: "With context: inherits this conversation's history",
  fresh: 'Fresh: only the prompt the agent wrote',
} as const;

const threadLabel = (thread: Pick<MultiModelThreadView, 'runtimeLabel' | 'modelLabel'>) => `${thread.runtimeLabel} · ${thread.modelLabel}`;
const threadPick = (thread: MultiModelThreadView): MultiModelModelPick => ({ runtimeId: thread.runtimeId, providerId: thread.providerId, modelId: thread.modelId });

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

/** A card's kind: its icon, named on hover (the article's aria-label names it for a screen reader). */
function KindIcon({ kind }: { kind: string }) {
  return <HoverTip label={kind}><span className="mm-kind"><ForkIcon size="lg" /></span></HoverTip>;
}

/** The runtime in bold, then the model it runs, muted. */
function Who({ thread }: { thread: MultiModelThreadView }) {
  return <span className="who"><b>{thread.runtimeLabel}</b> <span className="model">{thread.modelLabel}</span></span>;
}

/** Which picker is open: under a row (replace) or under "+ Add model". */
type PickerTarget = { key: string } | 'add' | null;
/** The open picker, given the row it hangs under. */
type PickerFor = ((row: HTMLElement) => React.ReactNode) | null;

// ─── plan ───────────────────────────────────────────────────────────────

function PlanRow({ thread, controls, pending, picker, onTogglePicker, onEdit, removable = true, contextTag = true, onSwitchContext }: {
  thread: MultiModelThreadView;
  controls: boolean;
  pending: boolean;
  picker: PickerFor;
  onTogglePicker: () => void;
  onEdit: (edit: MultiModelPlanEdit) => void;
  /** Remove shows with the controls (the compare skin keeps its only branch, and its synthesis). */
  removable?: boolean;
  /** The With context / Fresh tag (the compare skin's synthesis has none). */
  contextTag?: boolean;
  /** The compare skin's branch: a click on the tag switches the context, then explains the new one. */
  onSwitchContext?: () => void;
}) {
  const [row, setRow] = useState<HTMLDivElement | null>(null);
  const [explain, setExplain] = useState(false);
  // × and Undo swap for each other once the edit lands; focus follows to whichever shows.
  const toggleRef = useRef<HTMLButtonElement>(null);
  const contextRef = useRef<HTMLButtonElement>(null);
  const focusAfter = useFocusAfterAction(pending);
  const edit = (change: MultiModelPlanEdit) => { focusAfter(() => toggleRef.current); onEdit(change); };
  const switchContext = onSwitchContext && (() => { setExplain(true); focusAfter(() => contextRef.current); onSwitchContext(); });
  const label = threadLabel(thread);
  if (thread.removed) {
    return (
      <div className="mm-prow removed" data-testid="mm-plan-row" data-key={thread.key}>
        <div className="r1">
          <ModelAvatar runtimeId={thread.runtimeId} label={thread.runtimeLabel} />
          <Who thread={thread} />
          {controls && (
            <button ref={toggleRef} type="button" className="linkbtn" disabled={pending} aria-label={`Undo removing ${label}`} onClick={() => edit({ op: 'restore', key: thread.key })}>Undo</button>
          )}
        </div>
      </div>
    );
  }
  return (
    <div ref={setRow} className="mm-prow t-reveal-host" data-testid="mm-plan-row" data-key={thread.key}>
      <div className="r1">
        <ModelAvatar runtimeId={thread.runtimeId} label={thread.runtimeLabel} />
        <Who thread={thread} />
        {thread.promptPreview && <span className="prompt ellip" title={thread.promptPreview}>{thread.promptPreview}</span>}
        {contextTag && (
          <button ref={contextRef} type="button" className="t-text-btn is-bordered ctxq" title={CONTEXT_EXPLAINED[thread.context]} aria-expanded={explain}
            disabled={switchContext ? pending : undefined} onClick={switchContext ?? (() => setExplain((open) => !open))}>
            {CONTEXT_WORD[thread.context]}
          </button>
        )}
        {controls && (
          <span className="acts2">
            <button type="button" className="t-icon-btn t-reveal" title="Replace model" aria-label={`Replace ${label}`} aria-expanded={!!picker} data-picker-toggle disabled={pending} onClick={onTogglePicker}><ShuffleIcon size="sm" /></button>
            {removable && <button ref={toggleRef} type="button" className="t-icon-btn t-reveal" title="Remove" aria-label={`Remove ${label}`} disabled={pending} onClick={() => edit({ op: 'remove', key: thread.key })}><CloseIcon size="sm" /></button>}
          </span>
        )}
      </div>
      {explain && <p className="ctxx">{CONTEXT_EXPLAINED[thread.context]}</p>}
      <MenuPresence>{row && picker?.(row)}</MenuPresence>
    </div>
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
  const [picker, setPicker] = useState<PickerTarget>(null);
  const closePicker = useCallback(() => setPicker(null), []);
  const [addRow, setAddRow] = useState<HTMLDivElement | null>(null);
  const addRef = useRef<HTMLButtonElement>(null);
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
    if (compare && change.op === 'remove') focusAfter(() => addRef.current ?? firstControlIn(cardRef.current));
    controls?.edit(change);
  };
  const togglePicker = (key: string) => setPicker((open) => (open !== null && open !== 'add' && open.key === key ? null : { key }));
  const pickerFor = (target: Exclude<PickerTarget, null>, row: HTMLElement) => {
    const replacing = target === 'add' ? undefined
      : target.key === synthesisRow?.key ? synthesisRow : view.threads.find((thread) => thread.key === target.key);
    return (
      <MultiModelModelPicker
        key="picker"
        anchor={row}
        title={replacing ? `Replace ${threadLabel(replacing)}` : 'Add a model'}
        ready={ready.state}
        workflowAccess={target === 'add' ? undefined : run.scriptPlan?.roles.find((role) => role.key === target.key)?.access}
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
    );
  };
  return (
    <article ref={cardRef} className={`workflow-run-card mm-card${startRequested ? '' : ' is-plan'}`} data-testid="multi-model-card" data-phase="proposed" aria-label={`Multi-model plan ${view.title}${startRequested ? '' : ', needs you'}`}>
      <div className="mm-head">
        <KindIcon kind="Multi-model plan" />
        <h3 className="title ellip">{view.title}</h3>
        {!startRequested && <span className="run-chip" style={{ color: RUN_CHIP_COLOR.wait.color, background: RUN_CHIP_COLOR.wait.fill }}><span className="dot" />Needs you</span>}
      </div>
      {startRequested && <div className="mm-notice" role="status">{WORKFLOW_START_REQUESTED_LABEL}</div>}
      <div className="mm-plan-list">
        {view.threads.map((thread) => (
          <PlanRow
            key={thread.key}
            thread={thread}
            controls={!!controls}
            pending={busy}
            picker={picker !== null && picker !== 'add' && picker.key === thread.key ? (row) => pickerFor(picker, row) : null}
            onTogglePicker={() => togglePicker(thread.key)}
            onEdit={edit}
            removable={removable}
            onSwitchContext={switchContext && (() => switchContext(thread.key, thread.context === 'fork' ? 'fresh' : 'fork'))}
          />
        ))}
        {controls && (
          <div ref={setAddRow} className="addwrap">
            <button ref={addRef} type="button" className="addlink" disabled={addDisabled} aria-expanded={picker === 'add'} data-picker-toggle onClick={() => setPicker((open) => (open === 'add' ? null : 'add'))}>
              ＋ Add model
            </button>
            <MenuPresence>{picker === 'add' && addRow && pickerFor('add', addRow)}</MenuPresence>
          </div>
        )}
      </div>
      {synthesisRow ? (
        // The compare skin writes its synthesis on a model of its own: a row, where the flow's Synthesis would be.
        <div className="mm-plan-list mm-plan-synth">
          <div className="mm-sublabel">Synthesis<span className="sub">after reading every answer</span></div>
          <PlanRow
            thread={synthesisRow}
            controls={!!controls}
            pending={busy}
            picker={picker !== null && picker !== 'add' && picker.key === synthesisRow.key ? (row) => pickerFor(picker, row) : null}
            onTogglePicker={() => togglePicker(synthesisRow.key)}
            onEdit={edit}
            removable={false}
            contextTag={false}
          />
        </div>
      ) : !compare && (
        <div className="mm-flow" aria-label={`Answer, ${view.reviewRounds > 0 ? `review ×${view.reviewRounds}, ` : ''}then the synthesis, written by ${view.callerRuntimeLabel}`}>
          <span className="mm-pill">Answer</span>
          {view.reviewRounds > 0 && <><span className="arrow" aria-hidden>→</span><span className="mm-pill">Review ×{view.reviewRounds}</span></>}
          <span className="arrow" aria-hidden>→</span>
          <span className="mm-pill"><ModelAvatar small runtimeId={view.callerRuntimeId} label={view.callerRuntimeLabel} />Synthesis</span>
        </div>
      )}
      {!startRequested && unavailable.length > 0 && <div className="mm-notice" role="status">{joinAnd(unavailable)} can&apos;t run now. Pick another model to start.</div>}
      <div className="mm-foot">
        <span className="mm-foot__meta">
          Same permissions as this chat ({chat ? <LivePermissionText nodeId={view.callerNodeId} view={view} /> : permissionText(view)})
        </span>
        {controls && (
          <span className="mm-foot__acts">
            <Button variant="ghost" disabled={busy} onClick={(event) => { swapFocus(event.currentTarget); controls.cancel(); }}>Cancel</Button>
            {!startRequested && <Button busy={pending === 'start'} busyLabel="Starting…" variant="primary" disabled={live.length === 0 || (busy && pending !== 'start') || unavailable.length > 0}
              title={live.length === 0 ? 'Add a model first' : unavailable.length > 0 ? 'Pick another model for the one that can’t run now' : undefined}
              onClick={(event) => { swapFocus(event.currentTarget); controls.start(); }}>
              {`Start ${branches(live.length)}`}
            </Button>}
          </span>
        )}
      </div>
      {error && <div role="alert" className="alert">{error}</div>}
    </article>
  );
}

// ─── progress ───────────────────────────────────────────────────────────

function ApprovalLine({ approval, busy, onAnswer, onOpenBranch, stop }: {
  approval: WorkflowApprovalDto;
  busy: boolean;
  onAnswer?: MultiModelCommands['answer'];
  onOpenBranch?: () => void;
  /** The compare skin's Stop for the row, after Open branch. */
  stop?: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const detail = approvalText(approval);
  const long = isLongApproval(approval);
  const toolChoices = toolApprovalChoices(approval);
  const mayAnswer = useApprovalArm(approval.id);
  return (
    <div className="apl" role="group" aria-label={`Approval needed: ${approval.title}`} data-card-click="ignore" data-testid="mm-approval">
      <span className="ak">{approvalKindWord(approval)}</span>
      {detail && (
        <code
          className={open ? 'open agent-verbatim' : 'agent-verbatim'}
          role="button"
          tabIndex={0}
          aria-expanded={open}
          title={open ? 'Click to collapse' : 'Click to show all'}
          onClick={() => setOpen((value) => !value)}
          onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setOpen((value) => !value); } }}
        >
          {detail}
        </code>
      )}
      {onAnswer && (
        <span className="bb">
          {toolChoices ? <ToolApprovalButtons approvalId={approval.id} choices={toolChoices} busy={busy} onAnswer={onAnswer} /> : approval.options.map((option, index) => (
            <button
              key={option.optionId}
              type="button"
              className={index === 0 && !long ? 'qbtn warn' : 'qbtn'}
              disabled={busy}
              onClick={(event) => { if (mayAnswer(event)) onAnswer(approval.id, option.optionId); }}
            >
              {option.name}
            </button>
          ))}
        </span>
      )}
      {(long || onOpenBranch || stop) && (
        <span className="note">
          {long && 'Long request: check it in the branch'}
          {long && onOpenBranch && ' · '}
          {onOpenBranch && <button type="button" className="linkbtn" onClick={onOpenBranch}>Open branch</button>}
          {stop && <>{long || onOpenBranch ? ' · ' : ''}{stop}</>}
        </span>
      )}
    </div>
  );
}

/** A compare skin row's controls (compareRunModel says which rows have each); none read-only, all waiting while a command runs. */
function compareRowActions(compare: CompareSkin, key: string, options: ActionOptions): ThreadActions {
  if (options.readOnly) return {};
  const control = { disabled: !!options.busy };
  return {
    ...(compare.stoppable.has(key) ? { stop: control } : {}),
    ...(compare.retryable.has(key) ? { retry: control } : {}),
    ...(compare.replaceable.has(key) ? { replace: control } : {}),
  };
}

/**
 * A row's controls on one of its steps. Retry and Replace model sit on the
 * step Retry re-runs and the steps skipped after it (mock A′); the compare
 * skin's row has its own: Stop in flight, Replace model once it ended, Retry
 * once it failed.
 */
function rowActions(view: MultiModelRunView, thread: MultiModelThreadView, step: number, controls: MultiModelCommands | null, pending: WorkflowPendingKind | undefined, compare?: CompareSkin): ThreadActions {
  const options = { readOnly: !controls, busy: !!pending };
  if (compare) return compareRowActions(compare, thread.key, options);
  return fixesAtStep(thread, step) ? threadActions(view, thread, options) : {};
}

function ProgressRow({ run, view, thread, step, now, pending, controls, onAnswer, picker, onTogglePicker, onOpenDrawer, onOpenBranch, compare, synthesis, children }: {
  children?: React.ReactNode;
  run: WorkflowRunDtoV1;
  view: MultiModelRunView;
  thread: MultiModelThreadView;
  step: number;
  now: number;
  pending?: WorkflowPendingKind;
  controls: MultiModelCommands | null;
  onAnswer?: MultiModelCommands['answer'];
  picker: PickerFor;
  onTogglePicker: () => void;
  onOpenDrawer?: (focus?: DrawerFocus) => void;
  onOpenBranch?: (childNodeId: string) => void;
  compare?: CompareSkin;
  /** The compare skin's Synthesis row. */
  synthesis?: boolean;
}) {
  const [row, setRow] = useState<HTMLDivElement | null>(null);
  const state = thread.steps[step];
  const kind = step === 0 ? 'answer' : 'review';
  const icon = stepIcon(state.status);
  const label = stepLabel(synthesis ? 'synthesis' : kind, state.status);
  const elapsed = threadElapsed(state, now);
  const approval = state.status === 'waiting' ? approvalForRow(run, thread.key, step) : undefined;
  const openBranch = onOpenBranch && thread.childNodeId ? () => onOpenBranch(thread.childNodeId!) : undefined;
  const actions = rowActions(view, thread, step, controls, pending, compare);
  const { retry, replace } = actions;
  // The multi-model card's rows have no Stop (its drawer does); the compare skin's do.
  const stop = compare ? actions.stop : undefined;
  const open = onOpenDrawer ? () => onOpenDrawer({ threadKey: thread.key, step }) : undefined;
  const summary = state.status === 'completed' ? stepSummaryText(state) : '';
  const stopButton = stop && <button type="button" className="linkbtn" disabled={stop.disabled} onClick={() => controls!.stopThread(thread.key)}>Stop</button>;
  const replaceButton = replace && (
    <button type="button" className="linkbtn" disabled={replace.disabled} aria-expanded={!!picker} data-picker-toggle onClick={onTogglePicker}>Replace model</button>
  );
  let line: React.ReactNode = null;
  if (approval) {
    line = <ApprovalLine approval={approval} busy={pending === 'answer'} onAnswer={onAnswer} onOpenBranch={openBranch} stop={stopButton} />;
  } else if (state.status === 'waiting') {
    line = (
      <div className="line wait" data-card-click="ignore">
        Waiting for your answer in the branch
        {openBranch && <> · <button type="button" className="linkbtn" onClick={openBranch}>Open branch</button></>}
        {stopButton && <> · {stopButton}</>}
      </div>
    );
  } else if (MULTI_MODEL_STEP_IN_FLIGHT.has(state.status) && state.now) {
    line = stopButton
      ? <div className="line now acts"><span className="ellip"><span className="k">❯</span> {state.now}</span><span aria-hidden>·</span>{stopButton}</div>
      : <div className="line now ellip"><span className="k">❯</span> {state.now}</div>;
  } else if (summary) {
    line = replaceButton
      ? <div className="line acts"><span className="ellip" title={summary}>{summary}</span><span aria-hidden>·</span>{replaceButton}</div>
      : <div className="line" title={summary}>{summary}</div>;
  } else if (ENDED_ROW.has(state.status) && (state.error || retry || replace)) {
    const reason = state.error && state.status === 'skipped' && kind === 'review' ? `Didn't take part: ${state.error}` : state.error;
    line = (
      <div className={state.status === 'failed' ? 'line err fixl' : 'line quiet fixl'} data-card-click="ignore">
        {reason}
        {retry && <>{reason ? ' · ' : ''}<button type="button" className="linkbtn" disabled={retry.disabled} onClick={() => controls!.retryThread(thread.key)}>Retry</button></>}
        {replaceButton && <>{reason || retry ? ' · ' : ''}{replaceButton}</>}
      </div>
    );
  } else if (stopButton || replaceButton) {
    // The compare skin's row with nothing to say yet (queued, or an answer without a summary): its control alone.
    line = <div className="line quiet fixl" data-card-click="ignore">{stopButton || replaceButton}</div>;
  }
  const head = (
    <>
      <ModelAvatar runtimeId={thread.runtimeId} label={thread.runtimeLabel} />
      <Who thread={thread} />
      <span className={`st ${icon.tone}`}>
        {icon.icon === 'dot' ? <span className={icon.tone === 'run' ? 'dot term-dot-i--run' : 'dot'} /> : typeof icon.icon === 'string' ? icon.icon : <icon.icon size="sm" />} {label}
      </span>
      <span className="t">{elapsed === undefined ? '—' : formatDuration(elapsed)}</span>
    </>
  );
  // The head line is the row's one button (the drawer); the line under it and
  // its controls stay outside it. A click elsewhere on the row opens the drawer too.
  return (
    <div
      ref={setRow}
      className={open ? 'trow r2row opens' : 'trow r2row'}
      data-testid="mm-row"
      data-key={thread.key}
      data-step={step}
      onClick={open ? (event) => {
        if (!cardClickOpens(event)) return;
        event.stopPropagation();
        open();
      } : undefined}
    >
      {open ? (
        <button
          type="button"
          className="r1"
          aria-label={`${threadLabel(thread)}, ${label}`}
          onClick={(event) => { event.stopPropagation(); open(); }}
        >
          {head}
        </button>
      ) : <div className="r1">{head}</div>}
      {line}
      {state.notice && <div className="line notice">{state.notice}</div>}
      <MenuPresence>{row && picker?.(row)}</MenuPresence>
      {children}
    </div>
  );
}

/**
 * One branch's column once every branch has ended (UX-VS-05): who, then the
 * opening of its latest step's answer, or how it ended. Every column has the
 * same parts and no time, tokens or bars: those are in the step's rows. A
 * click opens what the step's row opens. What else that row shows once the
 * branch has ended stays in the column, under its button: the step's notice,
 * the row's Retry and Replace model, then the Runs the branch spawned.
 */
function AnswerColumn({ thread, latest, actions, onRetry, picker, onTogglePicker, onOpenDrawer, children }: {
  thread: MultiModelThreadView;
  /** Its latest step (threadLatest). */
  latest: ReturnType<typeof threadLatest>;
  /** Its latest step's row's controls (rowActions): no Stop, since nothing is in flight. */
  actions: ThreadActions;
  onRetry: () => void;
  picker: PickerFor;
  onTogglePicker: () => void;
  onOpenDrawer?: (focus?: DrawerFocus) => void;
  /** The Runs the branch spawned (StepRunChildren). */
  children?: React.ReactNode;
}) {
  const [column, setColumn] = useState<HTMLDivElement | null>(null);
  const textId = useId();
  const status = latest?.state.status;
  const label = latest && status ? stepLabel(latest.step === 0 ? 'answer' : 'review', status) : '';
  const failed = status === 'failed';
  const text = latest ? (failed ? latest.state.error ?? '' : stepSummaryText(latest.state)) : '';
  const open = onOpenDrawer && latest ? () => onOpenDrawer({ threadKey: thread.key, step: latest.step }) : undefined;
  const { retry, replace } = actions;
  const content = (
    <>
      <span className="r1">
        <ModelAvatar runtimeId={thread.runtimeId} label={thread.runtimeLabel} badge={threadBadge(thread)} />
        <Who thread={thread} />
      </span>
      {/* Up to four lines in a narrow column: Chinese breaks between words, not inside one (UX-CT-07). */}
      <span id={textId} className={failed ? 'mm-col__text c-fail' : text ? 'mm-col__text' : 'mm-col__text is-quiet'} title={text || undefined}>
        <CjkWrap text={text || label} />
      </span>
    </>
  );
  // The head and the answer are the column's one button (the drawer); its controls and the Runs under it stay outside it.
  // A click elsewhere on the column opens the drawer too.
  return (
    <div
      ref={setColumn}
      className={open ? 'mm-col opens' : 'mm-col'}
      data-testid="mm-col"
      data-key={thread.key}
      data-step={latest?.step}
      onClick={open ? (event) => {
        if (!cardClickOpens(event)) return;
        event.stopPropagation();
        open();
      } : undefined}
    >
      {open ? (
        <button
          type="button"
          className="mm-col__open"
          aria-label={`${threadLabel(thread)}, ${label}`}
          aria-describedby={text ? textId : undefined}
          onClick={(event) => { event.stopPropagation(); open(); }}
        >
          {content}
        </button>
      ) : <div className="mm-col__open">{content}</div>}
      {latest?.state.notice && <div className="mm-col__notice">{latest.state.notice}</div>}
      {(retry || replace) && (
        <div className="mm-col__fix" data-card-click="ignore">
          {retry && <button type="button" className="linkbtn" disabled={retry.disabled} onClick={onRetry}>Retry</button>}
          {retry && replace && ' · '}
          {replace && (
            <button type="button" className="linkbtn" disabled={replace.disabled} aria-expanded={!!picker} data-picker-toggle onClick={onTogglePicker}>Replace model</button>
          )}
        </div>
      )}
      <MenuPresence>{column && picker?.(column)}</MenuPresence>
      {children}
    </div>
  );
}

/** A segment's bar: done green, running a sliding fill, pending the bare track, failed red, stopped neutral. */
const SEGMENT_STATE: Record<StepState, string> = { done: 'done', running: 'run', idle: 'idle', failed: 'fail', stopped: 'stop' };

/** "3/3", "2/3 · 1 failed", "Skipped": a step's count, nothing before a review starts. */
function SegmentCount({ view, step }: { view: MultiModelRunView; step: number }) {
  const count = stepCount(view, step);
  if (!count.started) return null;
  if (step > 0 && count.of === 0) return <span className="count">Skipped</span>;
  return (
    <span className="count">
      {count.done}/{count.of}
      {count.failed > 0 && <> · <span className="c-fail">{count.failed} failed</span></>}
    </span>
  );
}

/** Scroll the caller's pane to one of its messages (TPane's michi:scroll-to-message, which flashes it). */
function scrollToMessage(nodeId: string, messageId: string): void {
  window.dispatchEvent(new CustomEvent('michi:scroll-to-message', { detail: { nodeId, messageId } }));
}

function ProgressCard({ run, view, identity, pending, error, controls, onAnswer, onOpenDrawer, cardRef, compare, inDrawer }: {
  inDrawer?: boolean;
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
  const branchRuns = useCardRuns(inDrawer ? null : run);
  const childrenOf = (thread: MultiModelThreadView) => {
    if (inDrawer) return null;
    const node = compare ? roleNode(run, thread.key) : undefined;
    const id = node ? workflowStepRunId(run.id, node, branchRuns) : threadRunId(branchRuns, thread.childNodeId);
    return id ? <StepRunChildren runId={id} workspaceId={run.workspaceId} /> : null;
  };
  const ready = useReadyModels(identity.backendConnectionId, run.workspaceId);
  const [picker, setPicker] = useState<{ key: string; step: number } | null>(null);
  const closePicker = useCallback(() => setPicker(null), []);
  // The step the user opened or closed; until then, the one a running or unfinished run needs open
  // (none once every branch has ended: the answers then sit side by side).
  const [chosen, setChosen] = useState<number | null | undefined>(undefined);
  const panelId = useId();
  const now = useNow(1_000, view.phase === 'running');
  const live = liveThreads(view);
  const states = stepStates(view);
  const rounds = view.reviewRounds;
  const synthesisStep = rounds + 1;
  const columns = answersAreIn(view);
  const suggested = columns ? null : defaultOpenStep(view);
  const openStep = chosen !== undefined ? chosen : suggested !== null && suggested <= rounds ? suggested : null;
  const chip = runChip(run, view, now);
  const children = childNodeIds(view);
  const onOpenBranch = chat ? (childNodeId: string) => chat.openPanesSideBySide(view.callerNodeId, [childNodeId], { focusNodeId: childNodeId }) : undefined;
  const { stopAll, retry: runRetry } = runActions(view, { readOnly: !controls, busy: !!pending });
  // The workflow engine retries a step, not the run: the compare skin's Retry is on its rows.
  const retry = compare ? undefined : runRetry;
  // Stop is for the branches: with only the synthesis left, there is nothing to stop here.
  const stopBranches = stopAll && branchesInFlight(view) ? stopAll : undefined;
  // Run Retry sits by what it re-runs: a failed synthesis or addendum under the stepper, the rest under the title.
  const retryInSynthesis = retry?.target === 'synthesis' || retry?.target === 'addendum';
  const retryInStatus = !!retry && !retryInSynthesis;
  // What the run itself asks (a spent budget, a replay gone another way): on no row, so under the rows.
  const asks = runApprovals(run);
  // A paused run says why, unless its ask already does.
  const detail = view.phase !== 'running' || (run.status === 'paused' && asks.length === 0) ? run.statusDetail : undefined;
  const runRetryButton = retry && controls && (
    <Button
      size="sm"
      variant={retryInStatus && (view.phase === 'failed' || view.phase === 'interrupted') ? 'secondary' : 'ghost'}
      disabled={retry.disabled}
      onClick={controls.retryRun}
    >
      {retry.target === 'rows' && view.phase === 'completed' ? 'Retry failed' : 'Retry'}
    </Button>
  );

  const pickerFor = (thread: MultiModelThreadView, row: HTMLElement) => (
    <MultiModelModelPicker
      key="picker"
      anchor={row}
      title={`Replace ${threadLabel(thread)}`}
      ready={ready.state}
      workflowAccess={run.scriptPlan?.roles.find((role) => role.key === thread.key)?.access}
      onLoad={ready.load}
      current={threadPick(thread)}
      taken={live.filter((other) => other !== thread).map(threadPick)}
      onClose={closePicker}
      onPick={(pick) => { setPicker(null); controls?.replaceThread(thread.key, pick); }}
    />
  );
  // A row's or a column's Replace model: one picker at a time, under the row or column of that step.
  const togglePicker = (key: string, step: number) => setPicker((open) => (open?.key === key && open.step === step ? null : { key, step }));
  const pickerAt = (thread: MultiModelThreadView, step: number): PickerFor => (
    picker?.key === thread.key && picker.step === step ? (anchor) => pickerFor(thread, anchor) : null
  );

  const synthesis = view.synthesis.status;
  const note = synthesisNote(view);
  const addendum = addendumOutcome(view);
  // Once an addendum exists, the latest reply the run wrote is where to read it.
  const writtenId = view.synthesis.addenda ? view.lastMessageId ?? view.synthesis.messageId : view.synthesis.messageId;
  let synthesisLine: React.ReactNode = null;
  const synthesisRow = compare?.synthesis;
  const synthesisRowStatus = synthesisRow?.steps[0]?.status;
  if (compare) {
    // The Synthesis row; the synthesis itself reaches the chat as its own reply. One that never began says why.
    synthesisLine = synthesisRow && synthesisRowStatus && (
      <>
        <div className="mm-rows mm-rows--synth">
          <ProgressRow
            run={run}
            view={view}
            thread={synthesisRow}
            step={0}
            now={now}
            pending={pending}
            controls={controls}
            onAnswer={onAnswer}
            picker={null}
            onTogglePicker={() => {}}
            onOpenDrawer={onOpenDrawer}
            onOpenBranch={onOpenBranch}
            compare={compare}
            synthesis
          >{childrenOf(synthesisRow)}</ProgressRow>
        </div>
        {note && (synthesisRowStatus === 'pending' || synthesisRowStatus === 'skipped') && <p className="mm-synth">{note.text}</p>}
      </>
    );
  } else if (synthesis === 'completed') {
    synthesisLine = (
      <>
        <p className="mm-synth">
          {writtenId
            ? <button type="button" className="linkbtn" onClick={() => scrollToMessage(view.callerNodeId, writtenId)}>Synthesis below ↓</button>
            : 'Synthesis below'}
        </p>
        {addendum && (
          <p className="mm-synth" data-card-click="ignore" data-testid="mm-addendum">
            <span className={addendum.tone === 'ok' ? 'c-ok' : addendum.tone === 'fail' ? 'c-fail' : undefined}>{addendum.text}</span>
            {retry?.target === 'addendum' && runRetryButton}
          </p>
        )}
      </>
    );
  } else if (synthesis === 'queued' || synthesis === 'running') {
    synthesisLine = (
      <p className="mm-synth">
        <ModelAvatar small runtimeId={view.callerRuntimeId} label={view.callerRuntimeLabel} />
        {view.callerModelLabel} is writing the synthesis…
      </p>
    );
  } else if (note) {
    synthesisLine = (
      <p className="mm-synth" data-card-click="ignore">
        <span className={note.tone === 'fail' ? 'c-fail' : undefined}>{note.text}</span>
        {retry?.target === 'synthesis' && runRetryButton}
      </p>
    );
  }
  const stepRows = openStep === null ? [] : live.filter((thread) => thread.steps[openStep]);
  return (
    <article
      ref={cardRef}
      tabIndex={-1}
      className={onOpenDrawer ? 'workflow-run-card workflow-run-card--opens mm-card' : 'workflow-run-card mm-card'}
      data-testid="multi-model-card"
      data-phase={view.phase}
      data-in-drawer={inDrawer || undefined}
      // A tap here opens the drawer; it does not reveal the message's actions (index.css's touch rule for them).
      data-tap-target={onOpenDrawer ? 'true' : undefined}
      aria-label={`Multi-model ${view.title}, ${chip.label.toLowerCase()}`}
      onClick={onOpenDrawer ? (event) => { if (cardClickOpens(event)) onOpenDrawer(); } : undefined}
    >
      {!inDrawer && <div className="mm-head">
        <KindIcon kind="Multi-model" />
        <h3 className="title ellip">{view.title}</h3>
        <RunChip kind={view.phase} label={chip.label} color={RUN_CHIP_COLOR[chip.tone].color} fill={RUN_CHIP_COLOR[chip.tone].fill} time={chip.time} testId="mm-chip" />
      </div>}
      {detail || retryInStatus ? (
        <div className="status" data-card-click="ignore">
          {detail && <span>{detail}</span>}
          {retryInStatus && runRetryButton}
        </div>
      ) : null}
      <ol className="mm-stepper" aria-label="Steps">
        {states.map((state, step) => {
          const isSynthesis = step === synthesisStep;
          const count = isSynthesis ? null : stepCount(view, step);
          const expandable = !!count?.started;
          const body = (
            <>
              <span className="bar" aria-hidden><span className={state === 'running' ? 'fill is-sliding' : 'fill'} /></span>
              <span className="label">
                {state === 'done' && <CheckIcon size="sm" className="c-ok" />}
                <span className="name">{stepName(view, step)}</span>
                {!isSynthesis && <SegmentCount view={view} step={step} />}
              </span>
            </>
          );
          return (
            <li key={step} className="mm-seg" data-state={SEGMENT_STATE[state]} data-open={openStep === step || undefined}>
              {expandable ? (
                <button
                  type="button"
                  className="body"
                  aria-expanded={openStep === step}
                  aria-controls={`${panelId}-${step}`}
                  onClick={() => setChosen(openStep === step ? null : step)}
                >
                  {body}
                </button>
              ) : <div className="body">{body}</div>}
            </li>
          );
        })}
      </ol>
      {openStep !== null && (
        <div className="mm-rows" id={`${panelId}-${openStep}`}>
          {stepRows.map((thread) => (
            <ProgressRow
              key={thread.key}
              run={run}
              view={view}
              thread={thread}
              step={openStep}
              now={now}
              pending={pending}
              controls={controls}
              onAnswer={onAnswer}
              picker={pickerAt(thread, openStep)}
              onTogglePicker={() => togglePicker(thread.key, openStep)}
              onOpenDrawer={onOpenDrawer}
              onOpenBranch={onOpenBranch}
              compare={compare}
            >{childrenOf(thread)}</ProgressRow>
          ))}
        </div>
      )}
      {openStep === null && columns && (
        <div className="mm-cols">
          <div className="mm-cols__grid" style={tileStyle(live.length)}>
            {live.map((thread) => {
              const latest = threadLatest(thread, now);
              return (
                <AnswerColumn
                  key={thread.key}
                  thread={thread}
                  latest={latest}
                  actions={latest ? rowActions(view, thread, latest.step, controls, pending, compare) : {}}
                  onRetry={() => controls?.retryThread(thread.key)}
                  picker={latest ? pickerAt(thread, latest.step) : null}
                  onTogglePicker={() => { if (latest) togglePicker(thread.key, latest.step); }}
                  onOpenDrawer={onOpenDrawer}
                >
                  {childrenOf(thread)}
                </AnswerColumn>
              );
            })}
          </div>
        </div>
      )}
      {synthesisLine}
      {asks.length > 0 && <div data-card-click="ignore"><WorkflowApprovals run={{ ...run, approvals: asks }} busy={pending === 'answer'} onAnswer={onAnswer} /></div>}
      {error && <div role="alert" className="alert">{error}</div>}
      <div className="mm-foot">
        <span className="mm-foot__meta">
          <AvatarStack>
            {live.map((thread) => <ModelAvatar key={thread.key} small runtimeId={thread.runtimeId} label={thread.runtimeLabel} badge={threadBadge(thread)} />)}
          </AvatarStack>
          {/* The compare skin's run says its permission once its plan carries it (scriptPlan.permission). */}
          {(!compare || compare.permission) && <span title="Same permissions as this chat">· {permissionText(view)}</span>}
          {view.startedAt !== undefined && <span data-testid="mm-start-time">· {formatMessageTime(view.startedAt)}</span>}
        </span>
        {(stopBranches || (chat && children.length > 0)) && (
          <span className="mm-foot__acts">
            {chat && children.length > 0 && (
              <Button variant="ghost" size="sm" onClick={() => chat.openPanesSideBySide(view.callerNodeId, children)}>
                <ColumnsIcon size="sm" /> Side by side
              </Button>
            )}
            {stopBranches && controls && (
              <Button busy={pending === 'stop'} busyLabel="Stopping…" variant="ghost" size="sm" danger aria-label="Stop all" disabled={stopBranches.disabled} onClick={controls.stop}>
                Stop
              </Button>
            )}
          </span>
        )}
      </div>
    </article>
  );
}

/** A proposal that was cancelled or replaced before Start: one row. */
function CancelledPlanCard({ run, view, cardRef }: { run: WorkflowRunDtoV1; view: MultiModelRunView; cardRef: React.RefObject<HTMLElement | null> }) {
  const replaced = run.statusDetail === 'Replaced by a newer plan';
  return (
    <article ref={cardRef} tabIndex={-1} className="workflow-run-card mm-card is-compact" data-testid="multi-model-card" data-phase="cancelled" aria-label={`Multi-model plan ${view.title}, ${replaced ? 'replaced' : 'cancelled'}`}>
      <KindIcon kind="Multi-model plan" />
      <h3 className="title ellip">{view.title}</h3>
      <span className="gone">{replaced ? 'Replaced by a newer plan' : 'Plan cancelled'}</span>
    </article>
  );
}

/** A run the receipt could not fetch (MultiModelReceipt): the same one row. */
export function MultiModelLoadError({ retrying, onRetry }: { retrying: boolean; onRetry: () => void }) {
  return (
    <article className="workflow-run-card mm-card is-compact" data-testid="multi-model-card-error" aria-label="Multi-model plan, couldn't load">
      <KindIcon kind="Multi-model plan" />
      <h3 className="title ellip">Multi-model plan</h3>
      <span className="gone">Couldn&apos;t load it</span>
      <Button busy={retrying} busyLabel="Loading…" variant="ghost" size="sm" onClick={onRetry}>Retry</Button>
    </article>
  );
}

export function MultiModelRunCard({ run, identity, pending, error, readOnly, onOpenDrawer, compare, inDrawer }: {
  inDrawer?: boolean;
  run: WorkflowRunDtoV1;
  identity: AgentResourceIdentity;
  pending?: WorkflowPendingKind;
  error?: string;
  /** A Scheduled-only transcript: no plan or run controls; its approvals can still be answered. */
  readOnly?: boolean;
  /** Open the Background work drawer on the run, or on one row's step. */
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
  return <ProgressCard run={run} view={view} identity={identity} pending={pending} error={error} controls={controls} onAnswer={commands?.answer} onOpenDrawer={onOpenDrawer} cardRef={cardRef} compare={compare} inDrawer={inDrawer} />;
}
