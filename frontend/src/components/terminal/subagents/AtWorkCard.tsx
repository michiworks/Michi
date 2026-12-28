import React, { createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isBackgroundTaskRunning, type BackgroundTaskInfo } from 'michi-shared';
import type { SubagentActivity, SubagentInfo } from '../../../state/chatTypes';
import { isSubagentActive } from '../../../state/backgroundWork';
import { agentRunNeedsYou } from '../../../state/agentRunParents';
import { useOptionalAgentDomain } from '../../../state/agentDomain';
import { agentResourceKey } from '../../../state/agentIdentity';
import { useBackgroundTasks } from '../../../state/workflowDomain';
import { useNow } from '../../../hooks/useNow';
import { useReducedMotion } from '../../../hooks/useReducedMotion';
import { AwaitingApprovalContext, Duration, liveDuration, settledDuration } from '../AgentLineBlocks';
import { RevealOnShow } from '../agentBlockMotion';
import { AgentRunTierMark, useAgentRunOfSession } from '../agentRuns/AgentRunControls';
import { requestWords } from '../agentRuns/AgentRunInteractions';
import { agentRunIdentityOfSession, isAgentRunSessionId, projectAgentRunSubagent } from '../agentRuns/agentRunSubagent';
import { LoadAgentRunHistory } from '../agentRuns/useConversationAgentRuns';
import { commandTitle, plainOutput, useCommandOutput } from '../backgroundWork/commandOutput';
import { openBackgroundWork, type BackgroundWorkFocus } from '../backgroundWork/backgroundWorkEvents';
import { useConversationSubagent, useSubagentOfStep, useSubagentTones } from '../backgroundWork/useConversationSubagent';
import { FindHiddenContext } from '../findFolds';
import { isFailedStatus, isRunningStatus } from '../toolCallGrouping';
import { WorkFold, WorkRow, type WorkMark } from '../WorkRow';
import { ClearedSteps } from './ClearedSteps';
import { useRosterStands } from './atWorkAgents';
import {
  firstPlainLines,
  sameRoster,
  shownSubagent,
  stepParts,
  subagentRowTitle,
  subagentShownDurationMs,
  subagentSummary,
  subagentTone,
  type SubagentTone,
} from './subagentPresentation';
import './AtWorkCard.css';

/** How long a command that finished while its row showed keeps its check before the row goes. */
export const COMMAND_DONE_HOLD_MS = 1_200;
/** Rows before "N more". */
const ROWS_SHOWN = 6;
const LATEST_STEPS = 3;
const OUTPUT_LINES = 5;
const REASON_LINES = 4;
const NO_AGENTS: readonly SubagentInfo[] = [];
const NO_TASKS: readonly BackgroundTaskInfo[] = [];
const NO_STEPS: readonly SubagentActivity[] = [];

const MARK: Record<SubagentTone, WorkMark> = {
  running: 'running', background: 'running', completed: 'done', ended: 'done', failed: 'failed', cancelled: 'stopped',
};

/** The order "N more" cuts in: what needs you, what failed, what runs, then the rest. */
const RANK: Record<WorkMark, number> = { waiting: 0, failed: 1, running: 2, pending: 3, done: 3, stopped: 3 };

/** The card's one clock: only the times read it, so a tick renders no row. */
const ClockContext = createContext(0);

function Clock({ ticking, children }: { ticking: boolean; children: React.ReactNode }) {
  return <ClockContext.Provider value={useNow(1_000, ticking)}>{children}</ClockContext.Provider>;
}

/** Since `from`, on the card's clock. */
function Elapsed({ from }: { from: number }) {
  return <Duration {...liveDuration(Math.max(0, useContext(ClockContext) - from))} />;
}

function AgentTime({ subagent, active }: { subagent: SubagentInfo; active: boolean }) {
  const duration = subagentShownDurationMs(subagent, active, useContext(ClockContext));
  return duration === undefined ? null : <Duration {...(active ? liveDuration(duration) : settledDuration(duration))} />;
}

/* ── What a row opens to ── */

function OpenInDrawer({ nodeId, focus }: { nodeId: string | null; focus: BackgroundWorkFocus }) {
  if (!nodeId) return null;
  return (
    <button type="button" className="at-work__open" aria-haspopup="dialog" onClick={() => openBackgroundWork({ nodeId, focus })}>
      Open in Background work
    </button>
  );
}

function StepTime({ item, active }: { item: SubagentActivity; active: boolean }) {
  if (item.startedAt === undefined) return null;
  // Whole seconds; under one, a step's time is noise.
  if (item.endedAt !== undefined) return item.endedAt - item.startedAt < 1_000 ? null : <Duration {...liveDuration(item.endedAt - item.startedAt)} />;
  return active && isRunningStatus(item.status) ? <Elapsed from={item.startedAt} /> : null;
}

/** Its newest steps, the newest last. */
function LatestSteps({ subagent, active }: { subagent: SubagentInfo; active: boolean }) {
  if (subagent.eventsClearedAt !== undefined) return <ClearedSteps />;
  const steps = (subagent.activity ?? NO_STEPS).slice(-LATEST_STEPS);
  if (steps.length === 0) return null;
  return (
    <ol className="at-work__steps" aria-label="Latest steps">
      {steps.map((item) => {
        const { tool, arg } = stepParts(item);
        return (
          <li key={item.id} data-failed={isFailedStatus(item.status) || undefined}>
            <span>{[tool, arg].filter(Boolean).join(' ')}</span>
            <span><StepTime item={item} active={active} /></span>
          </li>
        );
      })}
    </ol>
  );
}

/** Reads the steps of a Run this window has only the summary of, once its row is open. */
function RunHistory({ sessionId }: { sessionId: string }) {
  const found = useAgentRunOfSession(sessionId);
  const onlyForFind = useContext(FindHiddenContext);
  if (!found || onlyForFind) return null;
  const run = found.resource.value;
  const behind = run.eventsClearedAt === undefined && (found.events?.at(-1)?.seq ?? -1) < run.latestEventSeq;
  return behind ? <LoadAgentRunHistory sessionId={sessionId} /> : null;
}

function AgentBody({ subagent, mark, active, nodeId }: { subagent: SubagentInfo; mark: WorkMark; active: boolean; nodeId: string | null }) {
  const result = mark === 'done' ? firstPlainLines(subagent.result, REASON_LINES) : '';
  const reason = mark === 'failed' || mark === 'stopped' ? firstPlainLines(subagent.error, REASON_LINES) : '';
  return (
    <>
      {isAgentRunSessionId(subagent.sessionId) && <RunHistory sessionId={subagent.sessionId} />}
      {result && <p className="at-work__words">{result}</p>}
      {reason && <p className="at-work__words" data-tone={mark === 'failed' ? 'failed' : undefined}>{reason}</p>}
      {!result && <LatestSteps subagent={subagent} active={active} />}
      <OpenInDrawer nodeId={nodeId} focus={{ kind: 'subagent', sessionId: subagent.sessionId }} />
    </>
  );
}

function CommandBody({ task, workspaceId, nodeId }: { task: BackgroundTaskInfo; workspaceId: string; nodeId: string }) {
  const active = isBackgroundTaskRunning(task);
  const state = useCommandOutput(workspaceId, nodeId, task, active);
  const output = state && state.phase !== 'loading' ? state.output : undefined;
  const lines = output ? plainOutput(output.output).trimEnd().split('\n').slice(-OUTPUT_LINES).join('\n') : '';
  return (
    <>
      {lines && <pre className="at-work__output" aria-label="Latest output">{lines}</pre>}
      {output && !lines && <p className="at-work__words">{active ? 'No output yet' : 'No output'}</p>}
      {!state && <p className="at-work__words">The agent process that ran it has ended; its output is gone.</p>}
      {state?.phase === 'failed' && <p className="at-work__words" data-tone="failed" role="status">{state.message}</p>}
      <OpenInDrawer nodeId={nodeId} focus={{ kind: 'command', taskId: task.taskId }} />
    </>
  );
}

/* ── Rows ── */

const AgentRowView = memo(function AgentRowView({ subagent, tone, active, waits, what, nodeId }: {
  subagent: SubagentInfo;
  tone: SubagentTone;
  active: boolean;
  /** It waits on the person, for `what` where its request says it. */
  waits: boolean;
  what?: string;
  nodeId: string | null;
}) {
  const mark = waits ? 'waiting' : MARK[tone];
  const { title } = subagentRowTitle(subagent);
  const said = subagentSummary(subagent, { running: mark === 'running', title });
  const second = waits ? (what ? `Waiting for you: ${what}` : 'Waiting for you')
    : mark === 'running' && (said?.tone === 'now' || said?.tone === 'status') || mark === 'failed' && said?.tone === 'error' ? said?.text : undefined;
  return (
    <li data-testid="at-work-row" data-subagent-id={subagent.sessionId}>
      <WorkFold
        foldKey={`at-work ${subagent.sessionId}`}
        mark={mark}
        end={<span className="at-work__time"><AgentRunTierMark sessionId={subagent.sessionId} /><AgentTime subagent={subagent} active={active} /></span>}
        second={second}
        secondTone={waits ? 'waiting' : mark === 'failed' ? 'failed' : 'muted'}
        find={(query) => query.text(subagent.result) || query.text(subagent.error)}
        body={<AgentBody subagent={subagent} mark={mark} active={active} nodeId={nodeId} />}
      >
        {title}
      </WorkFold>
    </li>
  );
});

/** An agent of the conversation's own runtime: its newest copy, whichever turn holds it. */
function ConversationAgentRow({ own, heldStep, nodeId }: { own: SubagentInfo; heldStep: string | null; nodeId: string | null }) {
  const shown = shownSubagent(own, useConversationSubagent(nodeId, own.sessionId));
  const subagent = shown.subagent ?? own;
  const step = heldStep === null ? undefined : subagent.activity?.find((item) => item.id === heldStep);
  const { tool, arg } = step ? stepParts(step) : { tool: undefined, arg: undefined };
  return (
    <AgentRowView subagent={subagent} tone={subagentTone(subagent, shown.active)} active={shown.active ?? isSubagentActive(subagent)}
      waits={heldStep !== null} what={[tool, arg].filter(Boolean).join(' ') || undefined} nodeId={nodeId} />
  );
}

/** An Agent Run: read from its own feed, which the conversation's node does not hold. */
function RunRow({ own, nodeId }: { own: SubagentInfo; nodeId: string | null }) {
  const found = useAgentRunOfSession(own.sessionId);
  const { resource, events } = found ?? {};
  const subagent = useMemo(() => (resource ? projectAgentRunSubagent(resource, events) : own), [resource, events, own]);
  const run = resource?.value;
  const waits = !!run && agentRunNeedsYou(run);
  const request = waits ? found?.interactions.find((item) => item.status === 'pending' && item.kind === run?.waitingReason) : undefined;
  return (
    <AgentRowView subagent={subagent} tone={subagentTone(subagent)} active={isSubagentActive(subagent)}
      waits={waits} what={request && requestWords(request).title} nodeId={nodeId} />
  );
}

const CommandRow = memo(function CommandRow({ task, workspaceId, nodeId }: { task: BackgroundTaskInfo; workspaceId: string; nodeId: string }) {
  const running = isBackgroundTaskRunning(task);
  const { startedAt, endedAt } = task;
  return (
    <li data-testid="at-work-row" data-task-id={task.taskId}>
      <WorkFold
        foldKey={`at-work ${task.taskId}`}
        mark={running ? 'running' : 'done'}
        end={startedAt === undefined ? null : running ? <Elapsed from={startedAt} />
          : endedAt === undefined ? null : <Duration {...settledDuration(Math.max(0, endedAt - startedAt))} />}
        body={<CommandBody task={task} workspaceId={workspaceId} nodeId={nodeId} />}
      >
        {commandTitle(task)}
      </WorkFold>
    </li>
  );
});

/* ── The card ── */

/**
 * The commands with a row: those running, and each that completed while its
 * row showed, for COMMAND_DONE_HOLD_MS. A failed or stopped command just
 * leaves: the drawer keeps how it ended.
 */
function useCommandRows(tasks: readonly BackgroundTaskInfo[], enabled: boolean): readonly BackgroundTaskInfo[] {
  const running = useMemo(() => (enabled ? tasks.filter(isBackgroundTaskRunning) : NO_TASKS), [tasks, enabled]);
  const [previous, setPrevious] = useState(running);
  const [held, setHeld] = useState(NO_TASKS);
  let done = held;
  if (running !== previous) {
    setPrevious(running);
    const ended = previous.flatMap(({ taskId }) => tasks.filter((task) => task.taskId === taskId && task.status === 'completed'));
    const again = new Set([...running, ...ended].map((task) => task.taskId));
    const next = enabled ? [...held.filter((task) => !again.has(task.taskId)), ...ended] : NO_TASKS;
    done = next.length === 0 && held.length === 0 ? held : next;
    setHeld(done);
  }
  useEffect(() => {
    if (held.length === 0) return undefined;
    const timer = window.setTimeout(() => setHeld((now) => now.filter((task) => !held.includes(task))), COMMAND_DONE_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [held]);
  return useMemo(() => [...running, ...done], [running, done]);
}

/** Which of these agents wait on the person: a Run's own request, or the pane's permission request for a step of theirs. */
function useWaits(nodeId: string | null, agents: readonly SubagentInfo[]): { runs: ReadonlySet<string>; heldStep: string | null; heldBy?: string } {
  const heldStep = useContext(AwaitingApprovalContext);
  const heldBy = useSubagentOfStep(nodeId, heldStep);
  const runs = useOptionalAgentDomain()?.state.runs;
  const waiting = useMemo(() => new Set(agents.flatMap(({ sessionId }) => {
    const identity = agentRunIdentityOfSession(sessionId);
    const run = identity && runs?.[agentResourceKey(identity)]?.value;
    return run && agentRunNeedsYou(run) ? [sessionId] : [];
  })), [agents, runs]);
  return { runs: waiting, heldStep, heldBy };
}

interface CardItem { key: string; at?: number; mark: WorkMark; row: React.ReactNode }

/** In the order they started; one without a start time stays after the one listed before it. */
function inLaunchOrder(items: readonly CardItem[]): CardItem[] {
  let last = 0;
  return items.map((item) => ({ item, at: (last = item.at ?? last) })).sort((a, b) => a.at - b.at).map(({ item }) => item);
}

function countWords(agents: number, commands: number): string {
  return [
    agents > 0 && `${agents} ${agents === 1 ? 'agent' : 'agents'}`,
    commands > 0 && `${commands} background ${commands === 1 ? 'command' : 'commands'}`,
  ].filter(Boolean).join(', ');
}

interface AtWorkCardProps {
  nodeId: string | null;
  /** Without one it lists no commands. */
  workspaceId?: string;
  /** The agents it shows (inlineSubagentRoster), until every one is Done. */
  agents?: readonly SubagentInfo[];
  /**
   * The card at the end of the transcript: it stands on commands alone, but
   * not while a turn streams, where the activity line is the pane's one turn
   * signal (UX-AG-03).
   */
  tail?: { streaming: boolean; /** The agents of the card under a reply: while that stands, the commands are in it. */ elsewhere?: readonly SubagentInfo[] };
}

/**
 * The agents and background commands of a conversation at work, one row each
 * on the raised ground: under the reply its agents belong to, or, with
 * commands only, at the end of the transcript. A conversation shows one at a
 * time. Once all agents are Done the answer's meta line counts them
 * (MessageSubagentsMeta) and their rows go. A row opens in place on the latest
 * steps, the result, the reason or the output; the drawer has the whole of it.
 */
function AtWorkCardInner({ nodeId, workspaceId, agents, tail }: AtWorkCardProps) {
  const reduced = useReducedMotion();
  const agentsStand = useRosterStands(nodeId, agents);
  const elsewhereStands = useRosterStands(nodeId, tail?.elsewhere);
  const shownAgents = agentsStand && agents ? agents : NO_AGENTS;
  const tones = useSubagentTones(nodeId, shownAgents);
  const waits = useWaits(nodeId, shownAgents);
  const lookup = useBackgroundTasks();
  const tasks = workspaceId && nodeId ? lookup(workspaceId, nodeId) : NO_TASKS;
  const commands = useCommandRows(tasks, agentsStand || (!!tail && !tail.streaming && !elsewhereStands));

  const items = inLaunchOrder([
    ...shownAgents.map((own, index): CardItem => {
      const run = isAgentRunSessionId(own.sessionId);
      const heldStep = !run && waits.heldBy === own.sessionId ? waits.heldStep : null;
      return {
        key: own.sessionId,
        at: own.startedAt,
        mark: heldStep !== null || waits.runs.has(own.sessionId) ? 'waiting' : MARK[tones[index]] ?? 'running',
        row: run ? <RunRow key={own.sessionId} own={own} nodeId={nodeId} />
          : <ConversationAgentRow key={own.sessionId} own={own} heldStep={heldStep} nodeId={nodeId} />,
      };
    }),
    ...commands.map((task): CardItem => ({
      key: `command ${task.taskId}`,
      at: task.startedAt,
      mark: isBackgroundTaskRunning(task) ? 'running' : 'done',
      row: <CommandRow key={`command ${task.taskId}`} task={task} workspaceId={workspaceId!} nodeId={nodeId!} />,
    })),
  ]);
  const many = items.length > ROWS_SHOWN;
  const ordered = many ? [...items].sort((a, b) => RANK[a.mark] - RANK[b.mark]) : items;

  const rows = useRef<HTMLUListElement>(null);
  const [all, setAll] = useState(false);
  const focusRevealed = useRef(false);
  useLayoutEffect(() => {
    if (!all || !focusRevealed.current) return;
    focusRevealed.current = false;
    rows.current?.children[ROWS_SHOWN]?.querySelector('button')?.focus({ preventScroll: true });
  }, [all]);
  const hidden = many && !all ? ordered.length - ROWS_SHOWN : 0;

  // A card there from the start renders settled; once it has left, the next arrives on screen.
  const stands = items.length > 0;
  const [initial, setInitial] = useState(stands);
  if (initial && !stands) setInitial(false);

  return (
    <RevealOnShow key={initial || reduced ? 'settled' : 'arrivals'} show={stands} enter={!reduced}>
      <section className="chat-ground at-work" data-testid="at-work-card" aria-label={countWords(shownAgents.length, commands.length)}>
        <Clock ticking={items.some((item) => item.mark === 'running' || item.mark === 'waiting')}>
          <ul ref={rows} className="at-work__rows">
            {(hidden > 0 ? ordered.slice(0, ROWS_SHOWN) : ordered).map((item) => item.row)}
            {hidden > 0 && (
              <li>
                <WorkRow className="at-work__more" mark={null} button={{ onClick: () => { focusRevealed.current = true; setAll(true); } }}>
                  {hidden} more
                </WorkRow>
              </li>
            )}
          </ul>
        </Clock>
      </section>
    </RevealOnShow>
  );
}

// Memoized: the transcript renders on every streamed chunk, and each row follows its own agent.
export const AtWorkCard = memo(AtWorkCardInner, (prev, next) => prev.nodeId === next.nodeId
  && prev.workspaceId === next.workspaceId
  && !!prev.tail === !!next.tail
  && prev.tail?.streaming === next.tail?.streaming
  && sameRoster(prev.agents, next.agents)
  && sameRoster(prev.tail?.elsewhere, next.tail?.elsewhere));
