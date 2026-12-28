import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { WORK_LIMITS, suggestionsOf, taskGroups, taskMap, topTask, type BotsSnapshot, type WorkSuggestion, type WorkTaskDto } from 'michi-shared';
import { toast } from 'sonner';
import { entityConnectionId } from '../../../../config/backendIdentity';
import { useNow } from '../../../../hooks/useNow';
import { isImeComposing } from '../../../../lib/ime';
import { botRouteZoomed, dispatchBotRoute, useBotRoute } from '../../../../state/bots/botRoute';
import { useBotRoutines, useWorkStatus } from '../../../../state/bots/workHooks';
import { reloadWork, workActions } from '../../../../state/bots/workStore';
import { recordUndo } from '../../../../state/undoStack';
import { Button } from '../../../ui/controls';
import { SkeletonList } from '../../../ui/Loading';
import { HoverTip } from '../../../ui/Popover';
import { ArrowUpIcon, ChevronRightIcon, ClockIcon, CloseIcon, IdeaIcon, ListChecksIcon, PlusIcon, TurningChevronRightIcon } from '../../icons';
import { SideCaption } from '../SideCaption';
import { routineForCard, runsLine } from './BotRoutineCard';
import { BotFace } from './BotFace';
import { MadeRow } from './MadeRow';
import { TaskListRow } from './TaskListRow';
import { questionsOf, subtree, botOf, type DecisionAnswer } from './taskStepsView';
import { answerQuestion, reasonOf } from './taskTalk';
import { useWorkSnapshot } from './useWorkSnapshot';
import './botSurface.css';
import './botTasks.css';

type Tab = 'all' | 'scheduled';

const flip = (set: ReadonlySet<string>, id: string): ReadonlySet<string> => {
  const next = new Set(set);
  if (!next.delete(id)) next.add(id);
  return next;
};
const openQuestions = (snapshot: BotsSnapshot, task: WorkTaskDto) =>
  (task.outcome ? [] : questionsOf(snapshot, subtree(snapshot.tasks, task.id)).filter((one) => one.status === 'open'));

/**
 * Every task of a Bot in one list (owner 2026-12-24): what needs its person
 * first, answered here; what goes on; what the Bot suggests; what it made and
 * finished. A row opens the task in this same column, with Back to the list.
 */
export function BotTasksView({ botId }: { botId: string }) {
  const live = useWorkSnapshot();
  const status = useWorkStatus(botId);
  const at = useNow(60_000);
  const route = useBotRoute();
  const root = useRef<HTMLElement>(null);
  const [tab, setTab] = useState<Tab>('all');
  const [every, setEvery] = useState(false);
  const [done, setDone] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [ideaId, setIdeaId] = useState<string | null>(null);
  const [questionId, setQuestionId] = useState<string | null>(null);
  // The store shows an answer at once (workOptimistic.ts). Here the list stays until it is taken, to say so when it was not.
  const [held, setHeld] = useState<BotsSnapshot | null>(null);
  const snapshot = held ?? live;

  const scope = every ? null : botId;
  const groups = taskGroups(snapshot, scope);
  const ideas = suggestionsOf(snapshot, scope, at);
  const made = snapshot.made.filter((page) => every || page.botId === botId);
  const beside = botRouteZoomed(route) ? route.side.find((page) => page.kind === 'task') : undefined;

  // What was pressed went away with its row: the keyboard goes on from the question now open, or from the list.
  const acted = useRef(false);
  useEffect(() => {
    if (!acted.current || held) return;
    acted.current = false;
    if (document.activeElement && document.activeElement !== document.body) return;
    (root.current?.querySelector<HTMLElement>('.decision-card') ?? root.current)?.focus({ preventScroll: true });
  });

  const answer = async (decisionId: string, given: DecisionAnswer) => {
    setHeld(live);
    try { await answerQuestion(decisionId, given); } catch (error) { setHeld(null); throw error; }
    const waiting = Object.values(groups).flat().flatMap((task) => openQuestions(snapshot, task)).filter((one) => one.id !== decisionId && one.source !== 'approval');
    acted.current = true;
    setHeld(null);
    // Unless another was opened meanwhile.
    setQuestionId((now) => (now === decisionId ? waiting[0]?.id ?? null : now));
  };
  const openTask = (id: string, stepId: string | null = null) => {
    // The page is a top task's; a part another Bot handed over opens it at that part.
    const top = topTask(taskMap(snapshot.tasks), id)?.id ?? id;
    dispatchBotRoute({ type: 'pick', page: { kind: 'task', taskId: top, stepId: stepId ?? (top === id ? null : id) } });
  };
  const start = async (id: string) => {
    acted.current = true;
    const reason = reasonOf(await workActions.start(id), 'start', id);
    if (reason) toast.error(reason);
  };
  const dismiss = async (id: string) => {
    acted.current = true;
    const reason = reasonOf(await workActions.dismiss(id, true), 'dismiss', id);
    if (reason) { toast.error(reason); return; }
    recordUndo({ label: 'Won’t suggest it again', toast: true, undo: async () => {
      const kept = reasonOf(await workActions.dismiss(id, false), 'dismiss', id);
      if (kept) throw new Error(kept);
    } });
  };
  const zoom = (on: boolean) => {
    dispatchBotRoute({ type: 'zoom', on });
    if (!on) { dispatchBotRoute({ type: 'tasks' }); return; }
    // Beside the list there is room for a task: the first one that needs its person, or goes on.
    const first = [...groups.needs_you, ...groups.working, ...groups.waiting][0];
    if (route.side.length === 1 && first) openTask(first.id);
  };
  const close = () => {
    dispatchBotRoute({ type: 'zoom', on: false });
    dispatchBotRoute({ type: 'close' });
  };

  const face = (id: string) => {
    const bot = botOf(snapshot.bots, id);
    return every && <span className="bot-tasks__face"><BotFace seed={bot.seed} hue={bot.hue} builtin={bot.builtin} size={17} /><span className="sr-only">, {bot.name}</span></span>;
  };
  const row = (task: WorkTaskDto) => (
    <TaskListRow key={task.id} task={task} snapshot={snapshot} at={at} face={face(task.botId)} questions={openQuestions(snapshot, task)}
      current={!!beside && topTask(taskMap(snapshot.tasks), task.id)?.id === beside.taskId}
      expanded={expanded.has(task.id)} onExpand={() => setExpanded((was) => flip(was, task.id))} onOpen={openTask}
      openQuestionId={questionId} onToggleQuestion={(id) => setQuestionId((was) => (was === id ? null : id))} onAnswer={answer}
      onOpenConversation={(nodeId) => dispatchBotRoute({ type: 'pick', page: { kind: 'conversation', nodeId } })} />
  );
  const list = (name: string, tasks: readonly WorkTaskDto[]) => tasks.length > 0 && <Group name={name} count={tasks.length}>{tasks.map(row)}</Group>;
  const empty = every && !Object.values(groups).some((tasks) => tasks.length) && !ideas.length && !made.length;

  return (
    <section ref={root} tabIndex={-1} className="bot-tasks" aria-label="Tasks">
      <SideCaption title="Tasks" onZoom={zoom} onClose={close} />
      <div className="bot-tasks__tabs">
        {(['all', 'scheduled'] as const).map((id) => (
          <button key={id} type="button" className="bot-tasks__tab" aria-pressed={tab === id} onClick={() => setTab(id)}>{id === 'all' ? 'All' : 'Scheduled'}</button>
        ))}
        <button type="button" className="bot-tasks__tab bot-tasks__every" aria-pressed={every} onClick={() => setEvery(!every)}>Every Bot</button>
      </div>
      <div className="bot-tasks__scroll term-scrollbar">
        {!snapshot.bots.some((bot) => entityConnectionId(bot.id) === entityConnectionId(botId)) ? (
          status === 'error' ? <p className="bot-tasks__empty" role="alert">Couldn’t load tasks. <Button size="sm" onClick={() => { void reloadWork(); }}>Retry</Button></p>
            : <SkeletonList label="Loading tasks…" onRetry={() => { void reloadWork(); }} />
        ) : tab === 'scheduled' ? <Scheduled key={scope ?? ''} botIds={every ? snapshot.bots.map((bot) => bot.id) : [botId]} face={face} /> : (
          <>
            {!every && <AddTask botId={botId} />}
            {list('Needs you', groups.needs_you)}
            {list('Working', groups.working)}
            {list('Waiting', groups.waiting)}
            {ideas.length > 0 && (
              <Group name="Suggested" count={ideas.length}>
                {ideas.map((idea) => (
                  <Suggestion key={idea.id} idea={idea} face={face(idea.botId)} open={ideaId === idea.id} onToggle={() => setIdeaId(ideaId === idea.id ? null : idea.id)}
                    onStart={() => void start(idea.id)} onDismiss={() => void dismiss(idea.id)}
                    onOpenSource={() => (idea.from.kind === 'task' ? openTask(idea.from.id) : setTab('scheduled'))} />
                ))}
              </Group>
            )}
            {made.length > 0 && (
              <Group name="Made" count={made.length}>
                <div className="bot-tasks__made">
                  {made.map(({ id, title, botId: by }) => (
                    <MadeRow key={id} item={{ id, title, ...(every && { line: botOf(snapshot.bots, by).name }) }} onOpen={() => dispatchBotRoute({ type: 'pick', page: { kind: 'made', pageId: id } })} />
                  ))}
                </div>
              </Group>
            )}
            {groups.done.length > 0 && <Group name="Done" count={groups.done.length} open={done} onToggle={() => setDone(!done)}>{groups.done.map(row)}</Group>}
            {empty && <p className="bot-tasks__empty">No tasks yet.</p>}
          </>
        )}
      </div>
    </section>
  );
}

/** A heading with its count, over rows. With `onToggle` it opens and shuts them. */
function Group({ name, count, open = true, onToggle, children }: { name: string; count: number; open?: boolean; onToggle?: () => void; children: ReactNode }) {
  const id = useId();
  const words = <>{name}<span className="bot-tasks__count">{count}</span></>;
  return (
    <section className="bot-tasks__group" aria-labelledby={id}>
      <h3 id={id} className="bot-tasks__heading">
        {onToggle ? <button type="button" aria-expanded={open} onClick={onToggle}>{words}<TurningChevronRightIcon size="sm" groupClassName="bot-tasks__chev-g" /></button> : words}
      </h3>
      {open && children}
    </section>
  );
}

/** Words typed here are the task; its Bot starts on it. */
function AddTask({ botId }: { botId: string }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const send = async (event?: FormEvent) => {
    event?.preventDefault();
    const words = text.trim();
    if (!words || busy) return;
    setBusy(true);
    const reason = reasonOf(await workActions.open(botId, words), 'open', botId);
    setBusy(false);
    setProblem(reason);
    // Words typed meanwhile stay.
    if (!reason) setText((now) => (now.trim() === words ? '' : now));
  };
  return (
    <form className="bot-tasks__add" onSubmit={(event) => void send(event)}>
      <PlusIcon />
      <textarea rows={1} value={text} maxLength={WORK_LIMITS.detail} placeholder="Add a task" aria-label="Add a task" onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !isImeComposing(event)) void send(event); }} />
      {text.trim() && <button type="submit" className="bot-tasks__send" aria-label="Start" aria-busy={busy || undefined}><ArrowUpIcon size="lg" /></button>}
      {problem && <p className="bot-surface__error" role="alert">{problem}</p>}
    </form>
  );
}

/** What its Bot would do next. It stays one line until it is started or refused; nothing counts it anywhere else. */
function Suggestion({ idea, face, open, onToggle, onStart, onDismiss, onOpenSource }: {
  idea: WorkSuggestion; face: ReactNode; open: boolean; onToggle: () => void; onStart: () => void; onDismiss: () => void; onOpenSource: () => void;
}) {
  const id = useId();
  return (
    <div className="bot-tasks__task">
      <div className="bot-tasks__row">
        <button type="button" className="bot-tasks__open" aria-expanded={open} aria-controls={open ? id : undefined} onClick={onToggle}>
          <span className="bot-tasks__mark"><IdeaIcon size="lg" /></span>
          <span className="bot-tasks__name"><span>{idea.title}</span>{face}</span>
          <span className="bot-tasks__line" data-why="">{idea.why}</span>
        </button>
        <span className="bot-tasks__acts">
          <Button size="sm" aria-label={`Start “${idea.title}”`} onClick={onStart}>Start</Button>
          <HoverTip label="Not this"><button type="button" className="t-icon-btn bot-tasks__icon" aria-label={`Not this: ${idea.title}`} onClick={onDismiss}><CloseIcon /></button></HoverTip>
        </span>
      </div>
      {open && (
        <div id={id} className="bot-tasks__idea">
          <p>{idea.detail}</p>
          <button type="button" onClick={onOpenSource}>{idea.from.kind === 'task' ? <ListChecksIcon /> : <ClockIcon />}<span>{idea.from.title}</span><ChevronRightIcon size="sm" /></button>
        </div>
      )}
    </div>
  );
}

/** The routines, a row each: when it runs, what it last said and how its runs went. They are changed on their Bot's page. */
function Scheduled({ botIds, face }: { botIds: readonly string[]; face: (botId: string) => ReactNode }) {
  return <div className="bot-tasks__routines">{botIds.map((id) => <Routines key={id} botId={id} face={face(id)} alone={botIds.length === 1} />)}<p className="bot-tasks__empty">Nothing scheduled.</p></div>;
}

function Routines({ botId, face, alone }: { botId: string; face: ReactNode; alone: boolean }) {
  const { status, routines } = useBotRoutines(botId);
  if (!routines.length && status === 'error') return <p className="bot-tasks__note" role="alert">Couldn’t load what is scheduled.</p>;
  if (!routines.length && status === 'loading') return alone ? <SkeletonList label="Loading…" /> : <span hidden />;
  return routines.map((one) => {
    const { runs } = routineForCard(one);
    return (
      <article key={one.jobId} className="bot-tasks__routine" aria-label={one.name}>
        <ClockIcon size="lg" />
        <h3 className="bot-tasks__name"><span>{one.name}</span>{face}</h3>
        <span className="bot-tasks__runs" role="img" aria-label={runsLine(runs)}>{runs.map((run) => <i key={run.id} data-outcome={run.outcome} />)}</span>
        <p className="bot-tasks__line">{one.enabled ? one.schedule : `Paused · ${one.schedule}`}</p>
        {one.said && <p className="bot-tasks__line" data-said="">{one.said}</p>}
      </article>
    );
  });
}
