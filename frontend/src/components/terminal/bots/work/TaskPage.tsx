import { useEffect, useId, useState, type ReactNode } from 'react';
import { botsOf, stepsOf, taskMap, type BotMadePage, type WorkState, type WorkTaskDto } from 'michi-shared';
import { usePhoneLayout } from '../../../../hooks/usePhoneLayout';
import { formatMessageTime } from '../../../../lib/messageTime';
import MarkdownContent, { type MarkdownFeatureProfile } from '../../../MarkdownContent';
import { TERM_PROSE_CLASS } from '../../../markdownProse';
import { HoverTip } from '../../../ui/Popover';
import { BranchIcon, ChevronLeftIcon, CloseIcon, PlayIcon, StopIcon, TurningChevronRightIcon } from '../../icons';
import { BotFace, type BotMood } from './BotFace';
import { DecisionCard } from './DecisionCard';
import { MadePreview, MadeRow } from './MadeRow';
import { saidWords, touchedSteps, type HeardWord, type SaidWord } from './taskPageText';
import { anchorQuote } from '../../../../lib/noteAnchors';
import { spotLabel } from '../../pageview/noteModel';
import { AttachmentPills } from '../../AttachmentPills';
import { TaskRoom, type RoomMessage } from './TaskRoom';
import { Did, TaskSteps, useIntoView, useStepRows } from './TaskSteps';
import { botOf, nowOf, questionsOf, subtree, type WorkView } from './taskStepsView';
import { firstOf, hasPreview, madeKind } from './madeKind';
import { formatMichiAgo } from '../../content/michiFormat';
import { WORK_STATE_WORDS, WorkGlyph } from './WorkGlyph';
import { workLine } from './workLine';
import './TaskPage.css';

const MOODS: Record<WorkState, BotMood> = {
  needs_you: 'needs', working: 'working', waiting: 'idle', stopped: 'asleep', done: 'done', failed: 'failed', dropped: 'idle',
};

export interface TaskPageProps extends WorkView {
  /** A top task. */
  taskId: string;
  /** The step a click in Needs you came for. */
  focusStepId?: string | null;
  /** What was just typed here, from the press on; it may stay in the list after the task has it. */
  heard?: readonly HeardWord[];
  /** What the Bots said to each other, when several work on it. */
  messages?: readonly RoomMessage[];
  /** The pages it made, its steps' among them. */
  made?: readonly BotMadePage[];
  composer: ReactNode;
  /** Opens a page it made, or one something was said on. */
  onOpenMade: (pageId: string) => void;
  onHalt: () => void;
  onResume: () => void;
  /** Absent while it has no conversation to branch from. */
  onBranch?: () => void;
  /** To the list it was opened from. */
  onBack?: () => void;
  onClose: () => void;
}

/** A phone page's way out is the shell's Back. */
export function CloseAction({ onClose }: { onClose: () => void }) {
  return usePhoneLayout() ? null : <Action label="Close" onClick={onClose}><CloseIcon size="lg" /></Action>;
}

export function BackAction({ onBack }: { onBack: () => void }) {
  return <Action label="Back" onClick={onBack}><ChevronLeftIcon size="lg" /></Action>;
}

/** One task: what it is, its steps with their questions, what came of it. */
export function TaskPage(props: TaskPageProps) {
  const task = props.tasks.find((one) => one.id === props.taskId);
  return task ? <Page key={task.id} {...props} task={task} /> : null;
}

function Page({ task, focusStepId = null, heard = [], messages, made = [], composer, onOpenMade, onHalt, onResume, onBranch, onBack, onClose, ...view }: TaskPageProps & { task: WorkTaskDto }) {
  const titleId = useId();
  const steps = stepsOf(view.tasks, task.id);
  const room = steps.length > 0 && botsOf(view.tasks, task.id).length > 1;
  const bot = botOf(view.bots, task.botId);
  const stopped = task.state === 'stopped';
  const rows = useStepRows(view, steps, focusStepId);
  const words = saidWords(subtree(view.tasks, task.id), heard, nowOf(view, task)?.text ?? null);
  const list = { view, taskId: task.id, rows, changed: useJustTouched(steps, words) };
  const goal = { text: task.detail, words, at: view.at, workspaceId: task.workspaceId, onOpenMade };
  const course = steps.length > 0 && (room ? <TaskRoom {...list} messages={messages} /> : <TaskSteps {...list} />);
  const ended = answerOf(task, steps.length > 0);
  return (
    <section className="task-page" aria-labelledby={titleId}>
      <header className="task-page__head">
        {onBack && <BackAction onBack={onBack} />}
        {/* The graph shows every Bot over its column, so its page is headed by the task (mock: room.png). */}
        {room ? <h2 id={titleId} className="task-page__name">{task.title}</h2> : (
          <>
            <BotFace seed={bot.seed} hue={bot.hue} builtin={bot.builtin} size={22} mood={MOODS[task.state]} />
            <span className="task-page__bot">{bot.name}</span>
          </>
        )}
        <span className="task-page__actions">
          {task.outcome === null && (
            <Action label={stopped ? 'Go on' : 'Stop'} onClick={stopped ? onResume : onHalt}>
              {stopped ? <PlayIcon size="lg" filled /> : <StopIcon size="lg" filled />}
            </Action>
          )}
          {onBranch && <Action label="Branch" onClick={onBranch}><BranchIcon size="lg" /></Action>}
          <CloseAction onClose={onClose} />
        </span>
      </header>
      <div className="task-page__scroll">
        <div className="task-page__body">
          {!room && <h2 id={titleId} className="task-page__title">{task.title}</h2>}
          {steps.length > 0 && <Standing task={task} />}
          {ended ? (
            <>
              <Goal {...goal} part="news" />
              <Answer text={ended} />
              <Made pages={made} onOpen={onOpenMade} />
              {(steps.length > 0 || task.detail) && <Course state={task.state} count={steps.length} startOpen={focusStepId !== null && focusStepId !== task.id}><Goal {...goal} part="text" />{course}</Course>}
            </>
          ) : <><Goal {...goal} part="live" />{course}</>}
          <OwnWork view={view} task={task} alone={!steps.length} answered={ended !== null} focused={focusStepId === task.id} />
          {!ended && <Made pages={made} at={task.outcome === null ? view.at : null} onOpen={onOpenMade} />}
        </div>
      </div>
      <div className="task-page__composer">{composer}</div>
    </section>
  );
}

/** Just past the end of the flash in TaskPage.css (1380ms). */
const FLASH_MS = 1400;

const NO_STEPS: ReadonlySet<string> = new Set();

/**
 * The steps that words said on this open page changed, for a moment; steps
 * changed while nobody asked stay as they are. Each thing said flashes once.
 */
function useJustTouched(steps: readonly WorkTaskDto[], words: readonly SaidWord[]): ReadonlySet<string> {
  const [held, setHeld] = useState<{ steps: readonly WorkTaskDto[]; tinted: ReadonlySet<string>; flashed: string | null }>({ steps, tinted: NO_STEPS, flashed: null });
  let { tinted } = held;
  const touched = touchedSteps(held.steps, steps);
  if (touched.size > 0) {
    const read = words.filter((word) => word.reads === null).at(-1);
    const said = read?.here && read.id !== held.flashed ? read.id : null;
    if (said !== null) tinted = touched;
    setHeld({ steps, tinted, flashed: said ?? held.flashed });
  }
  useEffect(() => {
    if (!tinted.size) return;
    const timer = setTimeout(() => setHeld((now) => ({ ...now, tinted: NO_STEPS })), FLASH_MS);
    return () => clearTimeout(timer);
  }, [tinted]);
  return tinted;
}

/** What a finished task's page opens with; null while the steps are what there is to read. A short task's one line stays with its mark (OwnWork). */
function answerOf(task: WorkTaskDto, steps: boolean): string | null {
  if (task.outcome === 'done' && task.answer) return task.answer;
  return (task.outcome === 'done' || task.outcome === 'failed') && steps ? task.result || null : null;
}

/** The marks a reply has in a conversation. */
const ANSWER_FEATURES: MarkdownFeatureProfile = { mermaid: true };

function Answer({ text }: { text: string }) {
  return <div className="task-page__answer"><MarkdownContent text={text} size="sm" className={TERM_PROSE_CLASS} features={ANSWER_FEATURES} /></div>;
}

/** What it made, the newest first: one large enough to read, the others in rows. `at`: now, while it is at work on them. */
function Made({ pages, at = null, onOpen }: { pages: readonly BotMadePage[]; at?: number | null; onOpen: (pageId: string) => void }) {
  const [all, setAll] = useState(false);
  if (!pages.length) return null;
  const large = pages.find(hasPreview);
  const others = pages.filter((page) => page !== large);
  const { shown, more } = firstOf(others, all ? others.length : 3);
  const line = (page: BotMadePage) => (at === null ? madeKind(page.file) : `${madeKind(page.file)} · Updated ${formatMichiAgo(page.updatedAt, at)}`);
  return (
    <div className="task-page__made" role="group" aria-label="Artifacts">
      {large && <MadePreview key={large.id} page={large} line={line(large)} live={at !== null} onOpen={() => onOpen(large.id)} />}
      {shown.map((page) => <MadeRow key={page.id} page={page} line={line(page)} onOpen={() => onOpen(page.id)} />)}
      {more > 0 && <button type="button" className="task-page__more" onClick={() => setAll(true)}>{more} more</button>}
    </div>
  );
}

/** How a finished task got there, put away under one line: its text and its steps, when it had any. */
function Course({ state, count, startOpen, children }: { state: WorkState; count: number; startOpen: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(startOpen);
  const bodyId = useId();
  return (
    <div className="task-page__course">
      <button type="button" className="task-step__head" aria-expanded={open} aria-controls={open ? bodyId : undefined} onClick={() => setOpen(!open)}>
        <WorkGlyph state={state} />
        <span className="task-page__count">{!count ? 'Task' : count === 1 ? '1 step' : `${count} steps`}</span>
        <TurningChevronRightIcon size="lg" className="task-step__chev" groupClassName="task-step__chev-g" />
      </button>
      {open && <div id={bodyId} className="task-page__course-body">{children}</div>}
    </div>
  );
}

function Action({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <HoverTip label={label}>
      <button type="button" className="t-icon-btn t-rest-ink task-page__action" aria-label={label} onClick={onClick}>{children}</button>
    </HoverTip>
  );
}

/** Under the name, only where the steps alone would not say it: the task is stopped, did not work out, or is open again. */
function Standing({ task }: { task: WorkTaskDto }) {
  const words = task.state === 'stopped' || task.outcome === 'failed' || task.outcome === 'dropped' ? WORK_STATE_WORDS[task.state]
    : task.outcome === null && task.why ? `Again: ${task.why}` : null;
  if (!words) return null;
  return <p className="task-page__standing" data-state={task.state}><span aria-hidden="true"><WorkGlyph state={task.state} /></span>{words}</p>;
}

/**
 * What the person said, and the task's text, which its Bot wrote for the
 * conversation that does the work. Under the name of a task at work (`live`)
 * and over a finished one's answer (`news`) stands what is not read yet and
 * what was answered: the last thing said, and what was said here. Live, a word
 * said here also stays once it was read, for nothing else shows that it
 * arrived. The text goes with a finished task's steps (`text`), where a click
 * opens everything that was said.
 */
function Goal({ part, text, words, at, workspaceId, onOpenMade }: { part: 'live' | 'news' | 'text'; text: string; words: readonly SaidWord[]; at: number; workspaceId: string; onOpenMade: (pageId: string) => void }) {
  const [open, setOpen] = useState(false);
  const wordsId = useId();
  const all = part === 'text' && (open || !text);
  const shown = all ? words : part === 'text' ? [] : words.filter((word, i) => word.reads !== null || (part === 'live' && word.here) || (word.reply !== null && (word.here || i === words.length - 1)));
  return (
    <div className="task-goal" data-quiet={(part !== 'text' && !shown.length) || undefined}>
      {text && part === 'text' && (words.length > 0 ? (
        <button type="button" className="task-goal__text" aria-expanded={open} aria-controls={shown.length ? wordsId : undefined} onClick={() => setOpen(!open)}>
          <span>{text}</span>
          <TurningChevronRightIcon size="lg" className="task-goal__chev" groupClassName="task-goal__chev-g" />
        </button>
      ) : <p className="task-goal__text">{text}</p>)}
      {shown.length > 0 && (
        <ul id={wordsId} className="task-goal__words" aria-label="What you said">
          {shown.map((word) => (
            <li key={word.id}>
              <span className="task-goal__you">You</span>
              <span className="task-goal__said">
                {word.on && (
                  <button type="button" className="task-goal__on" onClick={() => onOpenMade(word.on!.pageId)}>
                    {anchorQuote(word.on.anchor ?? undefined) ? spotLabel(word.on.anchor ?? undefined) : word.on.title || 'Page'}
                  </button>
                )}
                {word.text}
                {word.attachments.length > 0 && <AttachmentPills items={[...word.attachments]} workspaceId={workspaceId} />}
              </span>
              {all && <time className="task-goal__when" dateTime={new Date(word.at).toISOString()}>{formatMessageTime(word.at, new Date(at))}</time>}
              {word.reads && <span className="task-goal__reads">{word.reads}</span>}
              {word.reply && <span className="task-goal__reply">{word.reply}</span>}
            </li>
          ))}
        </ul>
      )}
      {/* Always there, so a screen reader hears it fill. */}
      {part !== 'text' && <span className="sr-only" role="status">{words.filter((word) => word.reads !== null).at(-1)?.reads ?? words.filter((word) => word.here).at(-1)?.reply}</span>}
    </div>
  );
}

/** What belongs to the task itself: its questions, and, for a task with no steps, where it stands and what was done. */
function OwnWork({ view, task, alone, answered, focused }: { view: WorkView; task: WorkTaskDto; alone: boolean; answered: boolean; focused: boolean }) {
  const ref = useIntoView<HTMLDivElement>(focused);
  const questions = questionsOf(view, [task]);
  if (!alone && !questions.length) return null;
  return (
    <div ref={ref} className="task-page__own">
      {alone && !answered && (
        <div className="task-page__result" data-state={task.state}>
          <WorkGlyph state={task.state} />
          <span>{workLine(task, { tasks: taskMap(view.tasks), now: nowOf(view, task), at: view.at }) || WORK_STATE_WORDS[task.state]}</span>
        </div>
      )}
      {alone && <Did lines={task.did} />}
      {questions.map((question) => (
        <DecisionCard key={question.id} decision={question} botName={botOf(view.bots, question.botId).name} onAnswer={view.onAnswer} onOpenConversation={view.onOpenConversation} />
      ))}
    </div>
  );
}
