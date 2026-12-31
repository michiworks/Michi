import { useId, type ReactNode } from 'react';
import { stepCount, stepsOf, taskMap, type BotMadePage, type BotsSnapshot, type DecisionDto, type WorkTaskDto } from 'michi-shared';
import { useNow } from '../../../../hooks/useNow';
import { AttachmentPills } from '../../AttachmentPills';
import { ChatIcon, ChevronRightIcon, TurningChevronRightIcon } from '../../icons';
import { PageKindGlyph } from '../../pageview/PageKindGlyph';
import { BotFace } from './BotFace';
import { DecisionCard } from './DecisionCard';
import { firstOf, madeIn, madePageKind, madeTitle } from './madeKind';
import { saidWords } from './taskPageText';
import { botOf, nowOf, questionsOf, subtree, type DecisionAnswer } from './taskStepsView';
import type { SaidHere } from './taskTalk';
import { WORK_STATE_WORDS, WorkGlyph } from './WorkGlyph';
import { workLine } from './workLine';
import './taskCard.css';

export interface TaskCardProps extends QuestionActions {
  snapshot: Pick<BotsSnapshot, 'bots' | 'tasks' | 'decisions' | 'now' | 'made'>;
  taskId: string;
  /** Its name when the snapshot no longer has it: the card is then that one line. */
  title?: string;
  /** The clock "asks again tomorrow" is read from; tests pass a fixed one. */
  now?: number;
  /** Opens the task, at one of its steps when that step was pressed. */
  onOpen: (taskId: string, stepId?: string) => void;
  /** Opens a page it made. */
  onOpenMade: (pageId: string) => void;
  /** The question that is open in this card. */
  openQuestionId?: string | null;
}

interface QuestionActions {
  /** A press on a question: opens it here, or shuts it. */
  onToggleQuestion: (decisionId: string) => void;
  /** Rejects with the reason when the answer did not get through. */
  onAnswer: (decisionId: string, answer: DecisionAnswer) => Promise<unknown>;
  /** An approval is answered where it was asked. */
  onOpenConversation: (nodeId: string) => void;
  /** What was just typed under its questions. */
  heard?: readonly SaidHere[];
}

/**
 * A task in its Bot's conversation: its name, how far it is, and a line for
 * each step. Closed, it is its name and, under it, all of what it came to. The whole card
 * opens the task; a step opens it at that step. A step that asks says its
 * question, and a press opens that in place.
 */
export function TaskCard({ snapshot, taskId, title, now: fixedNow, onOpen, onOpenMade, openQuestionId = null, ...actions }: TaskCardProps) {
  const clock = useNow(60_000, fixedNow === undefined);
  const at = fixedNow ?? clock;
  const tasks = taskMap(snapshot.tasks);
  const task = tasks.get(taskId);
  if (!task) return title ? <NamedCard title={title} onOpen={() => onOpen(taskId)} /> : null;
  const lineOf = (one: WorkTaskDto) => workLine(one, { tasks, now: snapshot.now[one.id], at });
  const chevron = <ChevronRightIcon size="sm" className="work-card__go" />;
  const made = <Made pages={madeIn(snapshot.made, subtree(snapshot.tasks, taskId))} onOpen={onOpenMade} onMore={() => onOpen(taskId)} />;

  if (task.outcome) {
    return (
      <div className="work-card" data-closed="">
        <button type="button" className="work-card__open work-line" data-step={taskId} data-state={task.state} onClick={() => onOpen(taskId)}>
          <WorkGlyph state={task.state} />
          <span className="work-line__words">
            <span className="work-line__name"><span className="work-line__title">{task.title}</span></span>
            <span className="work-line__value">{lineOf(task) || WORK_STATE_WORDS[task.state]}</span>
          </span>
          {chevron}
        </button>
        {made}
      </div>
    );
  }

  const steps = stepsOf(snapshot.tasks, taskId);
  const { done, all } = stepCount(steps);
  const stopped = task.state === 'stopped';
  /** What these tasks ask: the open question, else the one that has waited longest. */
  const questionIn = (inside: readonly WorkTaskDto[]) => {
    const waiting = questionsOf(snapshot, inside).filter((one) => one.status === 'open');
    return waiting.find((one) => one.id === openQuestionId) ?? waiting[0];
  };
  const own = questionIn([task]);
  const ownRow = own && <QuestionRow key={own.id} snapshot={snapshot} question={own} open={own.id === openQuestionId} {...actions} />;
  return (
    <div className="work-card">
      <button type="button" className="work-card__open work-card__head" data-step={taskId} onClick={() => onOpen(taskId)}>
        <span className="work-card__title">{task.title}</span>
        <span className="work-card__count">{stopped ? 'Stopped' : all > 0 ? `${done} of ${all}` : ''}</span>
        {chevron}
      </button>
      {steps.length > 0 ? (
        <div className="work-card__steps">
          {steps.map((step) => {
            const owner = step.botId === task.botId ? undefined : snapshot.bots.find((bot) => bot.id === step.botId);
            const name = (
              <span className="work-line__name">
                <span className="work-line__title">{step.title}</span>
                {owner ? (
                  <span className="work-line__owner"><BotFace seed={owner.seed} hue={owner.hue} builtin={owner.builtin} size={17} /><span className="sr-only">, {owner.name}</span></span>
                ) : step.place === 'own' && <span className="work-line__owner"><ChatIcon size="md" /></span>}
              </span>
            );
            const question = questionIn(subtree(snapshot.tasks, step.id));
            if (question) return <QuestionRow key={question.id} snapshot={snapshot} question={question} name={name} open={question.id === openQuestionId} {...actions} />;
            // The card's head already says a stopped task is stopped.
            const line = stopped && step.state === 'stopped' ? '' : lineOf(step);
            return (
              <button key={step.id} type="button" className="work-line work-card__step" data-step={step.id} data-state={step.state} data-bare={!line || undefined} onClick={() => onOpen(taskId, step.id)}>
                <WorkGlyph state={step.state} />
                <span className="work-line__words">
                  {name}
                  {line && <span className="work-line__value">{line}</span>}
                </span>
              </button>
            );
          })}
          {ownRow}
        </div>
      ) : !stopped && (
        <div className="work-card__steps">
          {ownRow ?? (
            <div className="work-line work-card__only" data-state={task.state}>
              <WorkGlyph state={task.state} />
              <span className="work-line__words"><span className="work-line__value">{lineOf(task) || WORK_STATE_WORDS[task.state]}</span></span>
            </div>
          )}
        </div>
      )}
      {made}
    </div>
  );
}

/** What it made, by name; more than fit are on its page. */
function Made({ pages, onOpen, onMore }: { pages: readonly BotMadePage[]; onOpen: (pageId: string) => void; onMore: () => void }) {
  if (!pages.length) return null;
  const { shown, more } = firstOf(pages, 3);
  return (
    <div className="work-card__made" role="group" aria-label="Artifacts">
      {shown.map((page) => (
        <button key={page.id} type="button" className="work-card__chip" onClick={() => onOpen(page.id)}><PageKindGlyph kind={madePageKind(page.file)} /><span>{madeTitle(page)}</span></button>
      ))}
      {more > 0 && <button type="button" className="work-card__chip" aria-label={`${more} more artifacts`} onClick={onMore}>+{more}</button>}
    </div>
  );
}

/** A line that asks: the question at its right and, open, under it. `name`: the step's; a question of the task itself has none. */
function QuestionRow({ snapshot, question, name, open, heard = [], onToggleQuestion, onAnswer, onOpenConversation }: QuestionActions & {
  snapshot: TaskCardProps['snapshot']; question: DecisionDto; name?: ReactNode; open: boolean;
}) {
  const bodyId = useId();
  return (
    <div className="work-question" data-question={question.id} data-open={open ? '' : undefined}>
      <button type="button" className={`work-line work-card__step${name ? '' : ' work-card__only'}`} data-state="needs_you" data-bare={(open && !!name) || undefined}
        aria-label={name ? undefined : `Needs you: ${question.question}`} aria-expanded={open} aria-controls={open ? bodyId : undefined}
        onClick={() => onToggleQuestion(question.id)}>
        <WorkGlyph state="needs_you" />
        <span className="work-line__words">
          {name}
          {(!open || !name) && <span className="work-line__value">{open ? WORK_STATE_WORDS.needs_you : question.question}</span>}
        </span>
        <TurningChevronRightIcon size="sm" className="work-question__chev" groupClassName="work-question__chev-g" />
      </button>
      {open && (
        <div id={bodyId} className="work-question__body">
          <DecisionCard decision={question} botName={botOf(snapshot.bots, question.botId).name} onAnswer={onAnswer}
            onOpenConversation={question.source === 'approval' ? onOpenConversation : undefined} />
          <Said snapshot={snapshot} question={question} heard={heard} />
        </div>
      )}
    </div>
  );
}

const under = <T extends { decisionId?: string }>(words: readonly T[], decisionId: string) => words.filter((word) => word.decisionId === decisionId);

/** What was typed under a question, and how far it got. */
function Said({ snapshot, question, heard }: { snapshot: TaskCardProps['snapshot']; question: DecisionDto; heard: readonly SaidHere[] }) {
  const task = snapshot.tasks.find((one) => one.id === question.taskId);
  if (!task) return null;
  const words = saidWords([{ ...task, words: under(task.words, question.id) }], under(heard, question.id), nowOf(snapshot, task)?.text ?? null);
  return (
    <>
      {words.length > 0 && (
        <ul className="work-question__said" aria-label="What you said">
          {words.map((word) => (
            <li key={word.id}>
              {word.text}
              {word.attachments.length > 0 && <AttachmentPills items={[...word.attachments]} workspaceId={task.workspaceId} />}
              {(word.reads ?? word.reply) && <span className="work-question__reads">{word.reads ?? word.reply}</span>}
            </li>
          ))}
        </ul>
      )}
      {/* Always there, so a screen reader hears it fill. */}
      <span className="sr-only" role="status">{words.at(-1)?.reads ?? words.at(-1)?.reply}</span>
    </>
  );
}

/** Something this window knows by name only: one line that opens it. */
export function NamedCard({ title, icon, onOpen }: { title: string; icon?: ReactNode; onOpen: () => void }) {
  return (
    <div className="work-card" data-closed="">
      <button type="button" className="work-card__open work-line" data-bare="" onClick={onOpen}>
        {icon}
        <span className="work-line__words"><span className="work-line__name"><span className="work-line__title">{title}</span></span></span>
        <ChevronRightIcon size="sm" className="work-card__go" />
      </button>
    </div>
  );
}
