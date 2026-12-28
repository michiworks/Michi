import React, { useCallback, useId, useState } from 'react';
import { MULTI_MODEL_STEP_IN_FLIGHT, type MultiModelRunView, type MultiModelThreadView, type WorkflowRunDtoV1 } from 'michi-shared';
import { WorkflowApprovals } from '../workflows/WorkflowApprovals';
import { MenuPresence } from '../../ContextMenu';
import { Button } from '../../ui/controls';
import { CjkWrap } from '../../ui/CjkWrap';
import { useOptionalChatActions } from '../../../state/chatStore';
import type { WorkflowPendingKind } from '../../../state/workflowDomain';
import type { AgentResourceIdentity } from '../../../state/agentIdentity';
import { formatMessageTime } from '../../../lib/messageTime';
import { useNow } from '../../../hooks/useNow';
import {
  answersAreIn,
  approvalForRow,
  branchesInFlight,
  childNodeIds,
  defaultOpenStep,
  ENDED_ROW,
  formatDuration,
  liveThreads,
  permissionText,
  runActions,
  runApprovals,
  runChip,
  stepCount,
  stepIcon,
  stepLabel,
  stepName,
  stepStates,
  stepSummaryText,
  synthesisNote,
  threadBadge,
  threadElapsed,
  threadLatest,
  type StepState,
  type ThreadActions,
} from './multiModelPresentation';
import { tileStyle } from '../chatBlocks/cardTiles';
import { MultiModelModelPicker, useReadyModels } from './MultiModelModelPicker';
import { ApprovalLine, rowActions, threadLabel, threadPick, type CompareSkin } from './multiModelCardParts';
import { AvatarStack, ModelAvatar } from './ModelAvatar';
import { CheckIcon, ColumnsIcon } from '../icons';
import type { MultiModelCommands } from './useMultiModelCommands';
import '../workflows/WorkflowRunCard.css';
import './MultiModelRunCard.css';

/**
 * A started Compare inside the Background work drawer: two steps, Answer and
 * Synthesis, the branches as rows, and once every branch has ended the
 * answers side by side. The page has the frame and the heading. In the chat
 * the same run is seats (MultiModelRunCard).
 */

/** The one step the branches run: a Compare on the workflow engine has no review. */
const ANSWER = 0;

/** The open picker, given the row it hangs under. */
type PickerFor = ((row: HTMLElement) => React.ReactNode) | null;

/** The runtime in bold, then the model it runs, muted. */
function Who({ thread }: { thread: MultiModelThreadView }) {
  return <span className="who"><b>{thread.runtimeLabel}</b> <span className="model">{thread.modelLabel}</span></span>;
}

function ProgressRow({ run, view, thread, step, now, pending, controls, onAnswer, picker, onTogglePicker, onOpenBranch, compare, synthesis }: {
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
  onOpenBranch?: (childNodeId: string) => void;
  compare: CompareSkin;
  /** The compare skin's Synthesis row. */
  synthesis?: boolean;
}) {
  const [row, setRow] = useState<HTMLDivElement | null>(null);
  const state = thread.steps[step];
  const icon = stepIcon(state.status);
  const label = stepLabel(synthesis ? 'synthesis' : 'answer', state.status);
  const elapsed = threadElapsed(state, now);
  const approval = state.status === 'waiting' ? approvalForRow(run, thread.key, step) : undefined;
  const openBranch = onOpenBranch && thread.childNodeId ? () => onOpenBranch(thread.childNodeId!) : undefined;
  const { retry, replace, stop } = rowActions(view, thread, step, controls, pending, compare);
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
      <div className="line wait">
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
    const reason = state.error;
    line = (
      <div className={state.status === 'failed' ? 'line err fixl' : 'line quiet fixl'}>
        {reason}
        {retry && <>{reason ? ' · ' : ''}<button type="button" className="linkbtn" disabled={retry.disabled} onClick={() => controls!.retryThread(thread.key)}>Retry</button></>}
        {replaceButton && <>{reason || retry ? ' · ' : ''}{replaceButton}</>}
      </div>
    );
  } else if (stopButton || replaceButton) {
    // The compare skin's row with nothing to say yet (queued, or an answer without a summary): its control alone.
    line = <div className="line quiet fixl">{stopButton || replaceButton}</div>;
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
  return (
    <div ref={setRow} className="trow r2row" data-testid="mm-row" data-key={thread.key} data-step={step}>
      <div className="r1">{head}</div>
      {line}
      {state.notice && <div className="line notice">{state.notice}</div>}
      <MenuPresence>{row && picker?.(row)}</MenuPresence>
    </div>
  );
}

/**
 * One branch's column once every branch has ended (UX-VS-05): who, then the
 * opening of its latest step's answer, or how it ended. Every column has the
 * same parts and no time: that is in the step's rows. What else the row shows
 * once the branch has ended stays under it: the step's notice, Retry and
 * Replace model.
 */
function AnswerColumn({ thread, latest, actions, onRetry, picker, onTogglePicker }: {
  thread: MultiModelThreadView;
  /** Its latest step (threadLatest). */
  latest: ReturnType<typeof threadLatest>;
  /** Its latest step's row's controls (rowActions): no Stop, since nothing is in flight. */
  actions: ThreadActions;
  onRetry: () => void;
  picker: PickerFor;
  onTogglePicker: () => void;
}) {
  const [column, setColumn] = useState<HTMLDivElement | null>(null);
  const status = latest?.state.status;
  const label = latest && status ? stepLabel('answer', status) : '';
  const failed = status === 'failed';
  const text = latest ? (failed ? latest.state.error ?? '' : stepSummaryText(latest.state)) : '';
  const { retry, replace } = actions;
  return (
    <div ref={setColumn} className="mm-col" data-testid="mm-col" data-key={thread.key} data-step={latest?.step}>
      <div className="mm-col__open">
        <span className="r1">
          <ModelAvatar runtimeId={thread.runtimeId} label={thread.runtimeLabel} badge={threadBadge(thread)} />
          <Who thread={thread} />
        </span>
        {/* Up to four lines in a narrow column: Chinese breaks between words, not inside one (UX-CT-07). */}
        <span className={failed ? 'mm-col__text c-fail' : text ? 'mm-col__text' : 'mm-col__text is-quiet'} title={text || undefined}>
          <CjkWrap text={text || label} />
        </span>
      </div>
      {latest?.state.notice && <div className="mm-col__notice">{latest.state.notice}</div>}
      {(retry || replace) && (
        <div className="mm-col__fix">
          {retry && <button type="button" className="linkbtn" disabled={retry.disabled} onClick={onRetry}>Retry</button>}
          {retry && replace && ' · '}
          {replace && (
            <button type="button" className="linkbtn" disabled={replace.disabled} aria-expanded={!!picker} data-picker-toggle onClick={onTogglePicker}>Replace model</button>
          )}
        </div>
      )}
      <MenuPresence>{column && picker?.(column)}</MenuPresence>
    </div>
  );
}

/** A segment's bar: done green, running a sliding fill, pending the bare track, failed red, stopped neutral. */
const SEGMENT_STATE: Record<StepState, string> = { done: 'done', running: 'run', idle: 'idle', failed: 'fail', stopped: 'stop' };

/** "3/3", "2/3 · 1 failed": how many branches answered. */
function SegmentCount({ view }: { view: MultiModelRunView }) {
  const count = stepCount(view, ANSWER);
  return (
    <span className="count">
      {count.done}/{count.of}
      {count.failed > 0 && <> · <span className="c-fail">{count.failed} failed</span></>}
    </span>
  );
}

export function CompareDrawerCard({ run, view, identity, pending, error, controls, onAnswer, cardRef, compare }: {
  run: WorkflowRunDtoV1;
  view: MultiModelRunView;
  identity: AgentResourceIdentity;
  pending?: WorkflowPendingKind;
  error?: string;
  controls: MultiModelCommands | null;
  onAnswer?: MultiModelCommands['answer'];
  cardRef: React.RefObject<HTMLElement | null>;
  compare: CompareSkin;
}) {
  const chat = useOptionalChatActions();
  const ready = useReadyModels(identity.backendConnectionId, run.workspaceId);
  /** The branch whose Replace model is open. */
  const [picker, setPicker] = useState<string | null>(null);
  const closePicker = useCallback(() => setPicker(null), []);
  // The step the user opened or closed; until then, the one a running or unfinished run needs open
  // (none once every branch has ended: the answers then sit side by side).
  const [chosen, setChosen] = useState<boolean | undefined>(undefined);
  const panelId = useId();
  const now = useNow(1_000, view.phase === 'running');
  const live = liveThreads(view);
  const columns = answersAreIn(view);
  const open = chosen ?? (!columns && defaultOpenStep(view) === ANSWER);
  const chip = runChip(run, view, now);
  const children = childNodeIds(view);
  const onOpenBranch = chat ? (childNodeId: string) => chat.openPanesSideBySide(view.callerNodeId, [childNodeId], { focusNodeId: childNodeId }) : undefined;
  const { stopAll } = runActions(view, { readOnly: !controls, busy: !!pending });
  // Stop is for the branches: with only the synthesis left, there is nothing to stop here.
  const stopBranches = stopAll && branchesInFlight(view) ? stopAll : undefined;
  // What the run itself asks (a spent budget, a replay gone another way): on no row, so under the rows.
  const asks = runApprovals(run);
  // A paused run says why, unless its ask already does.
  const detail = view.phase !== 'running' || (run.status === 'paused' && asks.length === 0) ? run.statusDetail : undefined;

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
  const togglePicker = (key: string) => setPicker((current) => (current === key ? null : key));
  const pickerAt = (thread: MultiModelThreadView): PickerFor => (picker === thread.key ? (anchor) => pickerFor(thread, anchor) : null);

  const synthesisRow = compare.synthesis;
  const synthesisStatus = synthesisRow?.steps[0]?.status;
  const note = synthesisNote(view);
  return (
    <article
      ref={cardRef}
      tabIndex={-1}
      className="workflow-run-card mm-card"
      data-testid="multi-model-card"
      data-phase={view.phase}
      data-in-drawer="true"
      aria-label={`Multi-model ${view.title}, ${chip.label.toLowerCase()}`}
    >
      {detail && <div className="status"><span>{detail}</span></div>}
      <ol className="mm-stepper" aria-label="Steps">
        {stepStates(view).map((state, step) => {
          const body = (
            <>
              <span className="bar" aria-hidden><span className={state === 'running' ? 'fill is-sliding' : 'fill'} /></span>
              <span className="label">
                {state === 'done' && <CheckIcon size="sm" className="c-ok" />}
                <span className="name">{stepName(view, step)}</span>
                {step === ANSWER && <SegmentCount view={view} />}
              </span>
            </>
          );
          return (
            <li key={step} className="mm-seg" data-state={SEGMENT_STATE[state]} data-open={(step === ANSWER && open) || undefined}>
              {step === ANSWER ? (
                <button type="button" className="body" aria-expanded={open} aria-controls={`${panelId}-${step}`} onClick={() => setChosen(!open)}>
                  {body}
                </button>
              ) : <div className="body">{body}</div>}
            </li>
          );
        })}
      </ol>
      {open && (
        <div className="mm-rows" id={`${panelId}-${ANSWER}`}>
          {live.filter((thread) => thread.steps[ANSWER]).map((thread) => (
            <ProgressRow
              key={thread.key}
              run={run}
              view={view}
              thread={thread}
              step={ANSWER}
              now={now}
              pending={pending}
              controls={controls}
              onAnswer={onAnswer}
              picker={pickerAt(thread)}
              onTogglePicker={() => togglePicker(thread.key)}
              onOpenBranch={onOpenBranch}
              compare={compare}
            />
          ))}
        </div>
      )}
      {!open && columns && (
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
                  picker={pickerAt(thread)}
                  onTogglePicker={() => togglePicker(thread.key)}
                />
              );
            })}
          </div>
        </div>
      )}
      {/* The synthesis itself reaches the chat as its own reply. One that never began says why. */}
      {synthesisRow && synthesisStatus && (
        <>
          <div className="mm-rows mm-rows--synth">
            <ProgressRow
              run={run}
              view={view}
              thread={synthesisRow}
              step={ANSWER}
              now={now}
              pending={pending}
              controls={controls}
              onAnswer={onAnswer}
              picker={null}
              onTogglePicker={() => {}}
              onOpenBranch={onOpenBranch}
              compare={compare}
              synthesis
            />
          </div>
          {note && (synthesisStatus === 'pending' || synthesisStatus === 'skipped') && <p className="mm-synth">{note.text}</p>}
        </>
      )}
      {asks.length > 0 && <WorkflowApprovals run={{ ...run, approvals: asks }} busy={pending === 'answer'} onAnswer={onAnswer} />}
      {error && <div role="alert" className="alert">{error}</div>}
      <div className="mm-foot">
        <span className="mm-foot__meta">
          <AvatarStack>
            {live.map((thread) => <ModelAvatar key={thread.key} small runtimeId={thread.runtimeId} label={thread.runtimeLabel} badge={threadBadge(thread)} />)}
          </AvatarStack>
          {/* The run says its permission once its plan carries it (scriptPlan.permission). */}
          {compare.permission && <span title="Same permissions as this chat">· {permissionText(view)}</span>}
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
