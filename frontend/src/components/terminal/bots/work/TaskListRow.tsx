import { useId, type ReactNode } from 'react';
import { stepCount, stepsOf, taskMap, type BotsSnapshot, type DecisionDto, type WorkTaskDto } from 'michi-shared';
import { formatMessageTime } from '../../../../lib/messageTime';
import { TurningChevronRightIcon } from '../../icons';
import { DecisionCard } from './DecisionCard';
import { botOf, nowOf, subtree, type DecisionAnswer } from './taskStepsView';
import { WORK_STATE_WORDS, WorkGlyph } from './WorkGlyph';
import { dayWord, workLine } from './workLine';
import './taskCard.css';

export interface TaskListRowProps {
  task: WorkTaskDto;
  snapshot: Pick<BotsSnapshot, 'bots' | 'tasks' | 'decisions' | 'now'>;
  at: number;
  /** Whose it is, where the list holds every Bot's. */
  face?: ReactNode;
  /** What it asks and is not answered yet, steps' questions too. */
  questions: readonly DecisionDto[];
  /** Its page is beside the list. */
  current: boolean;
  expanded: boolean;
  onExpand: () => void;
  onOpen: (taskId: string, stepId?: string | null) => void;
  openQuestionId: string | null;
  onToggleQuestion: (decisionId: string) => void;
  onAnswer: (decisionId: string, answer: DecisionAnswer) => Promise<unknown>;
  onOpenConversation: (nodeId: string) => void;
}

/** What goes on in it now: the step at work, else the one that waits for someone, and what that is at. */
function lineOf(task: WorkTaskDto, { tasks, now }: TaskListRowProps['snapshot'], at: number): string {
  const byId = taskMap(tasks), say = (one: WorkTaskDto) => workLine(one, { tasks: byId, now: nowOf({ tasks, now }, one), at });
  if (task.outcome === null && task.state !== 'stopped') {
    const inside = subtree(tasks, task.id).slice(1).filter((one) => one.outcome === null && !stepsOf(tasks, one.id).some((step) => step.outcome === null));
    const step = inside.find((one) => one.state === 'working') ?? inside.find((one) => one.wait?.on === 'outside');
    if (step) return [step.title, say(step)].filter(Boolean).join(' · ');
  }
  return say(task) || WORK_STATE_WORDS[task.state];
}

/** One task of the list: where it stands, what it asks, and its steps when they are unfolded. */
export function TaskListRow({ task, snapshot, at, face, questions, current, expanded, onExpand, onOpen, openQuestionId, onToggleQuestion, onAnswer, onOpenConversation }: TaskListRowProps) {
  const id = useId();
  const steps = stepsOf(snapshot.tasks, task.id).filter((step) => step.outcome !== 'dropped');
  const { done, all } = stepCount(steps);
  const byId = taskMap(snapshot.tasks);
  const day = task.closedAt === null ? '' : dayWord(task.closedAt, at);
  return (
    <div className="bot-tasks__task" data-task={task.id} data-current={current || undefined}>
      <div className="bot-tasks__row">
        <button type="button" className="bot-tasks__open" aria-current={current || undefined} onClick={() => onOpen(task.id)}>
          <WorkGlyph state={task.state} />
          <span className="bot-tasks__name" data-state={task.state}><span>{task.title}</span>{face}</span>
          {questions.length === 0 && <span className="bot-tasks__line">{lineOf(task, snapshot, at)}</span>}
        </button>
        {task.outcome ? <span className="bot-tasks__when">{day === 'today' ? formatMessageTime(task.closedAt!, new Date(at)) : day}</span> : all > 0 && (
          <button type="button" className="bot-tasks__when" aria-expanded={expanded} aria-controls={expanded ? id : undefined} aria-label={`${done} of ${all} steps`} onClick={onExpand}>
            {done} of {all}<TurningChevronRightIcon size="sm" groupClassName="bot-tasks__chev-g" />
          </button>
        )}
      </div>
      {questions.map((question) => {
        const open = question.id === openQuestionId, body = `${id}-${question.id}`;
        return (
          <div key={question.id} className="bot-tasks__question" data-open={open || undefined}>
            <button type="button" aria-expanded={open} aria-controls={open ? body : undefined} onClick={() => onToggleQuestion(question.id)}>
              <span className="bot-tasks__ask"><span className="sr-only">Needs you: </span>{question.question}</span>
              {question.dueAt !== null && <span className="bot-tasks__due"><span className="sr-only">, due </span>{dayWord(question.dueAt, at)}</span>}
              <TurningChevronRightIcon size="sm" groupClassName="bot-tasks__chev-g" />
            </button>
            {open && (
              <div id={body} className="bot-tasks__card">
                <DecisionCard decision={question} botName={botOf(snapshot.bots, question.botId).name} onAnswer={onAnswer} onOpenConversation={question.source === 'approval' ? onOpenConversation : undefined} />
              </div>
            )}
          </div>
        );
      })}
      {expanded && !task.outcome && (
        <div id={id} className="bot-tasks__steps">
          {steps.map((step) => {
            const line = workLine(step, { tasks: byId, now: nowOf(snapshot, step), at });
            return (
              <button key={step.id} type="button" className="work-line" data-state={step.state} data-bare={!line || undefined} onClick={() => onOpen(task.id, step.id)}>
                <WorkGlyph state={step.state} />
                <span className="work-line__words"><span className="work-line__name"><span className="work-line__title">{step.title}</span></span>{line && <span className="work-line__value">{line}</span>}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
