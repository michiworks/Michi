import React from 'react';
import type { BotRoutine as WorkRoutine } from 'michi-shared';
import { Button, Switch } from '../../../ui/controls';
import { HoverTip } from '../../../ui/Popover';
import { ClockIcon } from '../../icons';
import { reasonOf } from './botWords';

/** quiet: nothing new. spoke: it had something to say. recovered: it failed, then worked. missed: it did not run. */
export type BotRunOutcome = 'quiet' | 'spoke' | 'recovered' | 'missed';

export interface BotRoutineRun {
  id: string;
  at: number;
  outcome: BotRunOutcome;
  /** What it said, or why it failed. */
  note?: string;
}

export interface BotRoutine {
  id: string;
  name: string;
  /** In words: "Every morning, 8:00". */
  schedule: string;
  on: boolean;
  /** Oldest first. */
  runs: readonly BotRoutineRun[];
  /** It runs now. */
  running?: boolean;
}

/** A routine as the backend tells it, its last run first, for the card. A run that failed gave nothing, as one that was missed. */
export function routineForCard(routine: WorkRoutine): BotRoutine {
  const runs = routine.runs.flatMap(({ at, outcome }): BotRoutineRun[] => {
    if (outcome === 'running') return [];
    const id = String(at);
    if (outcome === 'failed') return [{ id, at, outcome: 'missed', note: 'Failed' }];
    return [{ id, at, outcome: outcome === 'nothing' ? 'quiet' : outcome }];
  }).sort((a, b) => a.at - b.at);
  return {
    id: routine.jobId, name: routine.name, schedule: routine.schedule, on: routine.enabled, runs,
    running: routine.runs.some((run) => run.outcome === 'running'),
  };
}

const CELLS = 14;
const OUTCOME_WORDS: Record<BotRunOutcome, string> = { quiet: 'Nothing new', spoke: 'Spoke', recovered: 'Failed, then worked', missed: 'Missed' };
const times = (n: number) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);

/** "14 runs, spoke twice": the cells above it in words. A missed one did not run. */
export function runsLine(runs: readonly BotRoutineRun[]): string {
  if (!runs.length) return 'No runs yet';
  const count = (outcome: BotRunOutcome) => runs.filter((run) => run.outcome === outcome).length;
  const ran = runs.length - count('missed');
  return [
    `${ran} ${ran === 1 ? 'run' : 'runs'}`,
    count('spoke') ? `spoke ${times(count('spoke'))}` : ran ? 'nothing new' : '',
    count('missed') ? `missed ${times(count('missed'))}` : '',
  ].filter(Boolean).join(', ');
}

/** "Dec 11", with the time when it runs more than once a day. */
function runDay(run: BotRoutineRun, runs: readonly BotRoutineRun[]): string {
  const day = (at: number) => new Date(at).toDateString();
  const often = runs.some((other) => other !== run && day(other.at) === day(run.at));
  return new Date(run.at).toLocaleString('en-US', { month: 'short', day: 'numeric', ...(often && { hour: 'numeric', minute: '2-digit' }) });
}

interface RoutineActions {
  /** Both reject with an Error whose message says why it did not happen. */
  onToggle: (on: boolean) => Promise<void> | void;
  onRun: () => Promise<void> | void;
}

/** Its switch and Run now: which is on its way, and why the last one failed. */
export function useRoutineActions({ onToggle, onRun }: RoutineActions) {
  const [busy, setBusy] = React.useState<'toggle' | 'run' | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);
  const act = async (what: 'toggle' | 'run', send: () => Promise<void> | void) => {
    setBusy(what);
    setProblem(null);
    try { await send(); } catch (reason) { setProblem(reasonOf(reason, what === 'run' ? 'Couldn’t run it.' : 'Couldn’t save.')); } finally { setBusy(null); }
  };
  return { busy, problem, toggle: (on: boolean) => { void act('toggle', () => onToggle(on)); }, run: () => { void act('run', onRun); } };
}

export function RoutineSwitch({ routine, actions }: { routine: BotRoutine; actions: ReturnType<typeof useRoutineActions> }) {
  return <span className="bot-routine__switch"><Switch on={routine.on} busy={actions.busy === 'toggle'} aria-label={routine.name} onChange={actions.toggle} /></span>;
}

/** How its last runs went, one of them in words, and Run now. */
export function RoutineRuns({ routine, actions, children }: { routine: BotRoutine; actions: ReturnType<typeof useRoutineActions>; children?: React.ReactNode }) {
  const runs = routine.runs.slice(-CELLS);
  const [openId, setOpenId] = React.useState<string | null>(null);
  const open = runs.find((run) => run.id === openId);
  // One stop for Tab; arrows go along the runs.
  const stop = open?.id ?? runs.at(-1)?.id;
  const words = (run: BotRoutineRun) => `${runDay(run, runs)}: ${run.note ?? OUTCOME_WORDS[run.outcome]}`;
  const move = (event: React.KeyboardEvent<HTMLButtonElement>, i: number) => {
    const to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: runs.length - 1 }[event.key];
    if (to === undefined || !runs[to]) return;
    event.preventDefault();
    setOpenId(runs[to].id);
    event.currentTarget.parentElement?.querySelectorAll('button')[to]?.focus();
  };
  return (
    <>
      {runs.length > 0 && (
        <div className="bot-routine__runs" role="group" aria-label="Runs">
          {runs.map((run, i) => (
            <HoverTip key={run.id} label={words(run)}>
              <button type="button" className="bot-routine__run" data-outcome={run.outcome} aria-label={words(run)} aria-pressed={run.id === openId}
                tabIndex={run.id === stop ? 0 : -1} onKeyDown={(event) => move(event, i)} onClick={() => setOpenId(run.id === openId ? null : run.id)} />
            </HoverTip>
          ))}
        </div>
      )}
      <div className="bot-routine__foot">
        {actions.problem ? <span className="bot-surface__error" role="alert">{actions.problem}</span>
          : <span className="bot-routine__line">{open ? words(open) : routine.on ? runsLine(runs) : 'Paused'}</span>}
        <Button variant="ghost" size="sm" busy={actions.busy === 'run' || routine.running} busyLabel="Running…" onClick={actions.run}>Run now</Button>
        {children}
      </div>
    </>
  );
}

/** One routine in the conversation: when it runs, how its last runs went, and Run now. */
export function BotRoutineCard({ routine, onOpen, ...send }: RoutineActions & {
  routine: BotRoutine;
  /** Its name opens the Bot's routines. */
  onOpen: () => void;
}) {
  const actions = useRoutineActions(send);
  return (
    <article className="bot-card bot-routine" data-off={routine.on ? undefined : ''} aria-label={routine.name}>
      <div className="bot-routine__head">
        <ClockIcon size="lg" />
        <h3 className="bot-routine__name"><button type="button" className="bot-routine__open" onClick={onOpen}>{routine.name}</button></h3>
        <span className="bot-routine__when">{routine.schedule}</span>
        <RoutineSwitch routine={routine} actions={actions} />
      </div>
      <RoutineRuns routine={routine} actions={actions} />
    </article>
  );
}
