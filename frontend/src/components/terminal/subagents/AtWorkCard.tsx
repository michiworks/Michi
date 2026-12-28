import React, { createContext, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { isAgentRunTerminal, isBackgroundTaskRunning, type BackgroundTaskInfo } from 'michi-shared';
import type { SubagentActivity, SubagentInfo } from '../../../state/chatTypes';
import { isSubagentActive } from '../../../state/backgroundWork';
import { agentRunNeedsYou } from '../../../state/agentRunParents';
import { useOptionalAgentDomain } from '../../../state/agentDomain';
import { agentResourceKey } from '../../../state/agentIdentity';
import { useBackgroundTasks } from '../../../state/workflowDomain';
import { useNow } from '../../../hooks/useNow';
import { useReducedMotion } from '../../../hooks/useReducedMotion';
import { stopBackgroundTask } from '../../../services/api/workflowRuns';
import { ErrorDetails } from '../../ui/ErrorDetails';
import { AwaitingApprovalContext, Duration, liveDuration, settledDuration } from '../AgentLineBlocks';
import { RevealOnShow } from '../agentBlockMotion';
import { AgentRunTierMark, useAgentRunOfSession } from '../agentRuns/AgentRunControls';
import { requestWords } from '../agentRuns/AgentRunInteractions';
import type { LocatedAgentRun } from '../agentRuns/agentRunSelectors';
import { agentRunIdentityOfSession, isAgentRunSessionId, projectAgentRunSubagent } from '../agentRuns/agentRunSubagent';
import { LoadAgentRunHistory } from '../agentRuns/useConversationAgentRuns';
import { useOpenRunAsChat, useStopRun, type RunActionError } from '../agentRuns/useRunActions';
import { commandTitle, plainOutput, useCommandOutput } from '../backgroundWork/commandOutput';
import { openBackgroundWork, type BackgroundWorkFocus } from '../backgroundWork/backgroundWorkEvents';
import { useConversationSubagent, useSubagentOfStep, useSubagentTones } from '../backgroundWork/useConversationSubagent';
import { WorkFace } from '../backgroundWork/WorkFace';
import { agentSeed, type WorkState } from '../backgroundWork/workItems';
import { FindHiddenContext, useFindFold, useFindReveal } from '../findFolds';
import { SeatFold, SeatGrid, SeatLink, SeatLinks, SeatMore } from '../Seat';
import { isFailedStatus, isRunningStatus } from '../toolCallGrouping';
import type { WorkMark } from '../WorkRow';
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

/** How long a command that finished while its seat showed keeps its check before the seat goes. */
export const COMMAND_DONE_HOLD_MS = 1_200;
/** Seats before the rest are lines of faces. */
const ROWS_SHOWN = 6;
/** Faces on one such line. */
const FACES_SHOWN = 12;
const LATEST_STEPS = 3;
const OUTPUT_LINES = 5;
const REASON_LINES = 4;
const NO_AGENTS: readonly SubagentInfo[] = [];
const NO_TASKS: readonly BackgroundTaskInfo[] = [];
const NO_STEPS: readonly SubagentActivity[] = [];

const MARK: Record<SubagentTone, WorkMark> = {
  running: 'running', background: 'running', completed: 'done', ended: 'done', failed: 'failed', cancelled: 'stopped',
};

/** The order past ROWS_SHOWN: what needs you, what failed, what runs, what was stopped, then what is done. */
const RANK: Record<WorkMark, number> = { waiting: 0, failed: 1, running: 2, pending: 3, stopped: 3, done: 4 };

/** The face's state, as the drawer names it. */
const FACE: Record<WorkMark, WorkState> = { waiting: 'waiting', failed: 'failed', running: 'running', pending: 'running', stopped: 'stopped', done: 'done' };

/** After the count, on a line of the rest. */
const REST_WORD: Record<WorkMark, string> = { waiting: 'waiting for you', failed: 'failed', running: 'running', pending: 'to do', stopped: 'stopped', done: 'done' };

/** The card's one clock: only the times read it, so a tick renders no seat. */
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

/* ── What a seat opens to ── */

/** The ways on from an opened seat: its own actions, then the drawer. */
function Links({ nodeId, focus, error, children }: { nodeId: string | null; focus: BackgroundWorkFocus; error?: RunActionError | null; children?: React.ReactNode }) {
  if (!nodeId && !children) return null;
  return (
    <>
      <SeatLinks>
        {children}
        {nodeId && <SeatLink end aria-haspopup="dialog" onClick={() => openBackgroundWork({ nodeId, focus })}>Open in Background work</SeatLink>}
      </SeatLinks>
      {error && <div role="alert" className="at-work__alert">{error.headline}<ErrorDetails text={error.detail} /></div>}
    </>
  );
}

/** What the drawer offers for a Run, through the same handlers. */
function RunLinks({ resource, ...rest }: { resource: LocatedAgentRun; nodeId: string | null; focus: BackgroundWorkFocus }) {
  const { open, opening, error: openError } = useOpenRunAsChat(resource);
  const { stop, stopping, error: stopError } = useStopRun(resource);
  return (
    <Links {...rest} error={stopError ?? openError}>
      <SeatLink aria-busy={opening || undefined} onClick={open}>{opening ? 'Opening…' : 'Open as chat'}</SeatLink>
      {!isAgentRunTerminal(resource.value.status) && <SeatLink aria-busy={stopping || undefined} onClick={stop}>{stopping ? 'Stopping…' : 'Stop'}</SeatLink>}
    </Links>
  );
}

/** An agent its runtime started itself has only the drawer. */
function AgentLinks({ sessionId, nodeId }: { sessionId: string; nodeId: string | null }) {
  const found = useAgentRunOfSession(sessionId);
  const focus: BackgroundWorkFocus = { kind: 'subagent', sessionId };
  return found ? <RunLinks resource={found.resource} nodeId={nodeId} focus={focus} /> : <Links nodeId={nodeId} focus={focus} />;
}

function CommandLinks({ task, workspaceId, nodeId }: { task: BackgroundTaskInfo; workspaceId: string; nodeId: string }) {
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<RunActionError | null>(null);
  const stop = () => {
    if (stopping) return;
    setStopping(true); setError(null);
    stopBackgroundTask(workspaceId, nodeId, task.taskId)
      .catch((reason: unknown) => setError({ headline: 'Couldn’t confirm the stop', detail: reason instanceof Error ? reason.message : String(reason) }))
      .finally(() => setStopping(false));
  };
  return (
    <Links nodeId={nodeId} focus={{ kind: 'command', taskId: task.taskId }} error={error}>
      {isBackgroundTaskRunning(task) && task.live !== false && <SeatLink aria-busy={stopping || undefined} onClick={stop}>{stopping ? 'Stopping…' : 'Stop'}</SeatLink>}
    </Links>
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

/** Reads the steps of a Run this window has only the summary of, once its seat is open. */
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
      <AgentLinks sessionId={subagent.sessionId} nodeId={nodeId} />
    </>
  );
}

function CommandBody({ task, workspaceId, nodeId, onLastLine }: { task: BackgroundTaskInfo; workspaceId: string; nodeId: string; onLastLine: (line: string) => void }) {
  const active = isBackgroundTaskRunning(task);
  const state = useCommandOutput(workspaceId, nodeId, task, active);
  const output = state && state.phase !== 'loading' ? state.output : undefined;
  const lines = output ? plainOutput(output.output).trimEnd().split('\n').slice(-OUTPUT_LINES).join('\n') : '';
  const last = lines.slice(lines.lastIndexOf('\n') + 1).trim();
  // Before paint: the seat's line comes with the body it is read from.
  useLayoutEffect(() => { if (last) onLastLine(last); }, [last, onLastLine]);
  return (
    <>
      {lines && <pre className="at-work__output" aria-label="Latest output">{lines}</pre>}
      {output && !lines && <p className="at-work__words">{active ? 'No output yet' : 'No output'}</p>}
      {!state && <p className="at-work__words">The agent process that ran it has ended; its output is gone.</p>}
      {state?.phase === 'failed' && <p className="at-work__words" data-tone="failed" role="status">{state.message}</p>}
      <CommandLinks task={task} workspaceId={workspaceId} nodeId={nodeId} />
    </>
  );
}

/* ── Seats ── */

const AgentSeatView = memo(function AgentSeatView({ subagent, tone, active, waits, what, nodeId }: {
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
  const tells = mark === 'running' ? said?.tone === 'now' || said?.tone === 'status'
    : mark === 'failed' ? said?.tone === 'error' : mark === 'done' && said?.tone === 'result';
  return (
    <SeatFold
      data-testid="at-work-row"
      data-subagent-id={subagent.sessionId}
      foldKey={`at-work ${subagent.sessionId}`}
      lead={<WorkFace kind="agent" seed={agentSeed(subagent.sessionId)} state={FACE[mark]} size={32} />}
      mark={mark}
      end={<><AgentRunTierMark sessionId={subagent.sessionId} /><AgentTime subagent={subagent} active={active} /></>}
      second={waits ? (what ? `Waiting for you: ${what}` : 'Waiting for you') : tells ? said?.text : undefined}
      secondTone={waits ? 'waiting' : mark === 'failed' ? 'failed' : 'muted'}
      find={(query) => query.text(subagent.result) || query.text(subagent.error)}
      body={<AgentBody subagent={subagent} mark={mark} active={active} nodeId={nodeId} />}
    >
      {title}
    </SeatFold>
  );
});

/** An agent of the conversation's own runtime: its newest copy, whichever turn holds it. */
function ConversationAgentSeat({ own, heldStep, nodeId }: { own: SubagentInfo; heldStep: string | null; nodeId: string | null }) {
  const shown = shownSubagent(own, useConversationSubagent(nodeId, own.sessionId));
  const subagent = shown.subagent ?? own;
  const step = heldStep === null ? undefined : subagent.activity?.find((item) => item.id === heldStep);
  const { tool, arg } = step ? stepParts(step) : { tool: undefined, arg: undefined };
  return (
    <AgentSeatView subagent={subagent} tone={subagentTone(subagent, shown.active)} active={shown.active ?? isSubagentActive(subagent)}
      waits={heldStep !== null} what={[tool, arg].filter(Boolean).join(' ') || undefined} nodeId={nodeId} />
  );
}

/** An Agent Run: read from its own feed, which the conversation's node does not hold. */
function RunSeat({ own, nodeId }: { own: SubagentInfo; nodeId: string | null }) {
  const found = useAgentRunOfSession(own.sessionId);
  const { resource, events } = found ?? {};
  const subagent = useMemo(() => (resource ? projectAgentRunSubagent(resource, events) : own), [resource, events, own]);
  const run = resource?.value;
  const waits = !!run && agentRunNeedsYou(run);
  const request = waits ? found?.interactions.find((item) => item.status === 'pending' && item.kind === run?.waitingReason) : undefined;
  return (
    <AgentSeatView subagent={subagent} tone={subagentTone(subagent)} active={isSubagentActive(subagent)}
      waits={waits} what={request && requestWords(request).title} nodeId={nodeId} />
  );
}

const CommandSeat = memo(function CommandSeat({ task, workspaceId, nodeId }: { task: BackgroundTaskInfo; workspaceId: string; nodeId: string }) {
  const running = isBackgroundTaskRunning(task);
  const { startedAt, endedAt } = task;
  // What its body last read: a shut seat reads nothing.
  const [lastLine, setLastLine] = useState<string>();
  return (
    <SeatFold
      data-testid="at-work-row"
      data-task-id={task.taskId}
      foldKey={`at-work ${task.taskId}`}
      lead={<WorkFace kind="command" seed={task.taskId} state={running ? 'running' : 'done'} size={32} />}
      mark={running ? 'running' : 'done'}
      end={startedAt === undefined ? null : running ? <Elapsed from={startedAt} />
        : endedAt === undefined ? null : <Duration {...settledDuration(Math.max(0, endedAt - startedAt))} />}
      second={lastLine}
      body={<CommandBody task={task} workspaceId={workspaceId} nodeId={nodeId} onLastLine={setLastLine} />}
    >
      {commandTitle(task)}
    </SeatFold>
  );
});

/* ── The card ── */

/**
 * The commands with a seat: those running, and each that completed while its
 * seat showed, for COMMAND_DONE_HOLD_MS. A failed or stopped command just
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

interface CardItem { key: string; at?: number; mark: WorkMark; kind: 'agent' | 'command'; seed: string; seat: React.ReactNode; /** For find, while it is folded: its result or error. */ words: () => readonly (string | undefined)[] }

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
 * The agents and background commands of a conversation at work, one seat each
 * on the raised ground: under the reply its agents belong to, or, with
 * commands only, at the end of the transcript. A conversation shows one at a
 * time. Once all agents are Done the answer's meta line counts them
 * (MessageSubagentsMeta) and their seats go. A seat opens in place on the latest
 * steps, the result, the reason or the output, with what can be done
 * with it; the drawer has the whole of it.
 */
function AtWorkCardInner({ nodeId, workspaceId, agents, tail }: AtWorkCardProps) {
  const reduced = useReducedMotion();
  const agentsStand = useRosterStands(nodeId, agents);
  const elsewhereStands = useRosterStands(nodeId, tail?.elsewhere);
  const shownAgents = agentsStand && agents ? agents : NO_AGENTS;
  const tones = useSubagentTones(nodeId, shownAgents);
  const waits = useWaits(nodeId, shownAgents);
  const runs = useOptionalAgentDomain()?.state.runs;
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
        kind: 'agent',
        seed: agentSeed(own.sessionId),
        words: () => {
          const identity = agentRunIdentityOfSession(own.sessionId);
          const resource = identity && runs?.[agentResourceKey(identity)];
          const { result, error } = resource ? projectAgentRunSubagent(resource) : own;
          return [result, error];
        },
        seat: run ? <RunSeat key={own.sessionId} own={own} nodeId={nodeId} />
          : <ConversationAgentSeat key={own.sessionId} own={own} heldStep={heldStep} nodeId={nodeId} />,
      };
    }),
    ...commands.map((task): CardItem => ({
      key: `command ${task.taskId}`,
      at: task.startedAt,
      mark: isBackgroundTaskRunning(task) ? 'running' : 'done',
      kind: 'command',
      seed: task.taskId,
      words: () => [],
      seat: <CommandSeat key={`command ${task.taskId}`} task={task} workspaceId={workspaceId!} nodeId={nodeId!} />,
    })),
  ]);
  // Six or fewer keep their places whatever becomes of them; past that, what is not done yet has the seats.
  const many = items.length > ROWS_SHOWN;
  const ordered = many ? [...items].sort((a, b) => RANK[a.mark] - RANK[b.mark]) : items;
  const seated = many ? Math.min(ROWS_SHOWN, ordered.filter((item) => item.mark !== 'done').length) : ordered.length;
  const rest = ordered.slice(seated);

  const card = useRef<HTMLElement>(null);
  const [chosen, setChosen] = useState(false);
  // Find looks in the folded ones too: a hit unfolds them, and a visit to one keeps them so.
  const found = useFindFold(many && !chosen, (query) => rest.some((item) => item.words().some(query.text)));
  useFindReveal(card, found, () => setChosen(true));
  const all = chosen || found;
  /** Where the keyboard goes on once the fold has turned: the first seat it showed, or its first line. */
  const focusNext = useRef<string | null>(null);
  useLayoutEffect(() => {
    const selector = focusNext.current;
    if (selector === null) return;
    focusNext.current = null;
    const index = selector === '.seat' ? seated : 0;
    card.current?.querySelectorAll<HTMLElement>(selector)[index]?.focus({ preventScroll: chosen });
  });
  const turn = (open: boolean) => { focusNext.current = open ? '.seat' : '.seat-more'; setChosen(open); };
  const lines = many && !all ? (['waiting', 'failed', 'running', 'stopped', 'done'] as const)
    .map((mark) => ({ mark, items: rest.filter((item) => item.mark === mark) })).filter((line) => line.items.length > 0) : [];

  // A card there from the start renders settled; once it has left, the next arrives on screen.
  const stands = items.length > 0;
  const [initial, setInitial] = useState(stands);
  if (initial && !stands) setInitial(false);

  return (
    <RevealOnShow key={initial || reduced ? 'settled' : 'arrivals'} show={stands} enter={!reduced}>
      <section ref={card} className="chat-ground seat-ground at-work" data-solo={items.length === 1 ? '' : undefined} data-testid="at-work-card" aria-label={countWords(shownAgents.length, commands.length)}>
        <Clock ticking={items.some((item) => item.mark === 'running' || item.mark === 'waiting')}>
          <SeatGrid>
            {(all ? ordered : ordered.slice(0, seated)).map((item) => item.seat)}
            {lines.map((line) => (
              <SeatMore key={`rest ${line.mark}`} button={{ 'aria-expanded': false, onClick: () => turn(true) }}
                faces={line.items.slice(0, FACES_SHOWN).map((item) => <WorkFace key={item.key} kind={item.kind} seed={item.seed} state={FACE[line.mark]} size={20} />)}>
                {line.items.length} {REST_WORD[line.mark]}
              </SeatMore>
            ))}
            {many && chosen && <SeatMore key="less" button={{ 'aria-expanded': true, onClick: () => turn(false) }}>Show less</SeatMore>}
          </SeatGrid>
        </Clock>
      </section>
    </RevealOnShow>
  );
}

// Memoized: the transcript renders on every streamed chunk, and each seat follows its own agent.
export const AtWorkCard = memo(AtWorkCardInner, (prev, next) => prev.nodeId === next.nodeId
  && prev.workspaceId === next.workspaceId
  && !!prev.tail === !!next.tail
  && prev.tail?.streaming === next.tail?.streaming
  && sameRoster(prev.agents, next.agents)
  && sameRoster(prev.tail?.elsewhere, next.tail?.elsewhere));
