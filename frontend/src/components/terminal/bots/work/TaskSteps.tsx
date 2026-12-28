import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { stepsOf, taskMap, type WorkTaskDto } from 'michi-shared';
import { Button } from '../../../ui/controls';
import { ChatIcon, TurningChevronRightIcon } from '../../icons';
import { DecisionCard } from './DecisionCard';
import { NO_OPEN_STEPS, botOf, nowOf, openSteps, questionsOf, rowOf, subtree, type WorkView } from './taskStepsView';
import { WORK_STATE_WORDS, WorkGlyph } from './WorkGlyph';
import { workLine } from './workLine';
import './TaskSteps.css';

const NONE: ReadonlySet<string> = new Set();

/** Each row's part of useStepRows. */
export type StepRows = ReturnType<typeof useStepRows>;

export interface TaskStepsProps {
  view: WorkView;
  /** The task whose steps these are. */
  taskId: string;
  /** Which rows are open. The page holds it, as its steps turn from a list into a graph when a second Bot joins. */
  rows: StepRows;
  /** Steps the last thing said touched (taskPageText.ts changedSteps). */
  changed?: ReadonlySet<string>;
}

/** A task's steps, one row each, in the order they were written down; a dropped one keeps its place. */
export function TaskSteps({ view, taskId, rows, changed = NONE }: TaskStepsProps) {
  const steps = stepsOf(view.tasks, taskId);
  return (
    <ol className="task-steps" aria-label="Steps">
      {steps.map((step) => <StepRow key={step.id} view={view} step={step} changed={changed.has(step.id)} {...rows(step.id)} />)}
    </ol>
  );
}

/** Which rows are open, for a list or a graph of steps; it survives the data being read again. `focusStepId` opens and comes into view once each time it is named. */
export function useStepRows(view: Pick<WorkView, 'tasks'>, steps: readonly WorkTaskDto[], focusStepId: string | null) {
  const [state, setState] = useState(() => openSteps(NO_OPEN_STEPS, view.tasks, steps, focusStepId));
  const next = openSteps(state, view.tasks, steps, focusStepId);
  if (next !== state) setState(next);
  const focused = rowOf(view.tasks, steps, focusStepId);
  return (id: string) => ({
    open: next.open.has(id),
    focused: focused === id,
    onToggle: () => setState((was) => {
      const open = new Set(was.open);
      if (!open.delete(id)) open.add(id);
      return { ...was, open };
    }),
  });
}

/** Brings an element into view when `active` turns true, not again while it stays so. */
export function useIntoView<T extends HTMLElement>(active: boolean) {
  const ref = useRef<T>(null);
  useEffect(() => { if (active) ref.current?.scrollIntoView({ block: 'nearest' }); }, [active]);
  return ref;
}

export function StepRow({ view, step, open, focused, onToggle, changed, gutter, owner }: {
  view: WorkView;
  step: WorkTaskDto;
  open: boolean;
  focused: boolean;
  onToggle: () => void;
  changed: boolean;
  /** Drawn before the row in place of its mark (the graph's column); the state's words stay in the row. */
  gutter?: ReactNode;
  /** Whose step it is, for the screen reader, where the gutter shows it. */
  owner?: string;
}) {
  const ref = useIntoView<HTMLLIElement>(focused);
  const bodyId = useId();
  const byId = useMemo(() => taskMap(view.tasks), [view.tasks]);
  const line = workLine(step, { tasks: byId, now: nowOf(view, step), at: view.at });
  const body = stepBody(view, step, line);
  const head = (
    <>
      {gutter ? <span className="sr-only">{WORK_STATE_WORDS[step.state]}: </span> : <WorkGlyph state={step.state} />}
      <span className="task-step__text">
        <span className="task-step__name">
          <span className="task-step__title">{step.title}</span>
          {owner && <span className="sr-only">, {owner}</span>}
          {!gutter && step.place === 'own' && <ChatIcon size="md" className="task-step__own" />}
        </span>
        {line && <span className="task-step__line"><span className="sr-only">, </span>{line}</span>}
      </span>
      {body && <TurningChevronRightIcon size="lg" className="task-step__chev" groupClassName="task-step__chev-g" />}
    </>
  );
  return (
    <li ref={ref} className="task-step" data-state={step.state} data-changed={changed || undefined}>
      {gutter}
      <div className="task-step__main">
        {body
          ? <button type="button" className="task-step__head" aria-expanded={open} aria-controls={open ? bodyId : undefined} onClick={onToggle}>{head}</button>
          : <div className="task-step__head">{head}</div>}
        {body && open && <div id={bodyId} className="task-step__body">{body}</div>}
      </div>
    </li>
  );
}

/** What a row opens to; null when there is nothing more to say than its line. */
function stepBody(view: WorkView, step: WorkTaskDto, line: string): ReactNode {
  const inside = subtree(view.tasks, step.id);
  const questions = questionsOf(view, inside);
  const again = step.why && step.outcome !== 'dropped' && line !== `Again: ${step.why}` ? step.why : null;
  // A question brings its own way into the conversation.
  const conversation = step.place === 'own' && !questions.some((question) => question.status !== 'answered' && question.taskId === step.id) ? step.nodeId : null;
  if (!again && !step.did.length && inside.length < 2 && !questions.length && !conversation) return null;
  return (
    <>
      {again && <p className="task-step__again">Again: {again}</p>}
      {questions.map((question) => (
        <DecisionCard key={question.id} decision={question} botName={botOf(view.bots, question.botId).name} onAnswer={view.onAnswer} onOpenConversation={view.onOpenConversation} />
      ))}
      <Did lines={step.did} />
      <InnerSteps view={view} taskId={step.id} />
      {conversation && <div><Button size="decision" onClick={() => view.onOpenConversation(conversation)}>Open conversation</Button></div>}
    </>
  );
}

export function Did({ lines }: { lines: readonly string[] }) {
  if (!lines.length) return null;
  return <ul className="task-step__did">{lines.map((text, i) => <li key={i}>{text}</li>)}</ul>;
}

/** The steps inside a step: what it tried, one after the other. */
function InnerSteps({ view, taskId }: { view: WorkView; taskId: string }) {
  const steps = stepsOf(view.tasks, taskId);
  if (!steps.length) return null;
  const byId = taskMap(view.tasks);
  return (
    <ol className="task-step__inner">
      {steps.map((step) => {
        const line = workLine(step, { tasks: byId, now: nowOf(view, step), at: view.at });
        return (
          <li key={step.id} data-state={step.state}>
            <WorkGlyph state={step.state} />
            <span className="task-step__text">
              <span className="task-step__title">{step.title}</span>
              {line && <span className="task-step__line"><span className="sr-only">, </span>{line}</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
