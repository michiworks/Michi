import { needsYou, taskMap, topTask, type BotsSnapshot, type DecisionDto } from 'michi-shared';
import { BotFace } from './BotFace';
import { WorkRow } from './WorkRow';
import { dayWord } from './workLine';

/** The questions that wait, one row each, in needsYou's order. */
export function NeedsYou({ snapshot, waiting, openDecisionId, now, faceSize, onOpenDecision }: {
  snapshot: Pick<BotsSnapshot, 'bots' | 'tasks'>;
  waiting: ReturnType<typeof needsYou>;
  openDecisionId: string | null;
  now: number;
  /** As the Bots' own rows below have it. */
  faceSize: number;
  onOpenDecision: (decision: DecisionDto) => void;
}) {
  const tasks = taskMap(snapshot.tasks);
  return waiting.map((decision) => {
    const bot = snapshot.bots.find((one) => one.id === decision.botId);
    const task = decision.taskId ? topTask(tasks, decision.taskId) : null;
    const from = task?.title ?? bot?.name ?? '';
    const due = decision.dueAt === null ? null : dayWord(decision.dueAt, now);
    const pressing = decision.dueAt !== null && (due === 'today' || decision.dueAt < now);
    return (
      <WorkRow key={decision.id} className="work-ask" current={decision.id === openDecisionId} onOpen={() => onOpenDecision(decision)}
        label={[decision.question, task && bot?.name, from, due && `due ${due}`].filter(Boolean).join(', ')}
        mark={bot && <BotFace seed={bot.seed} hue={bot.hue} builtin={bot.builtin} size={faceSize} mood="needs" />}>
        <span className="work-ask__text">
          <span className="sb-row-title work-ask__question">{decision.question}</span>
          <span className="work-ask__from">
            <span className="work-ask__task">{from}</span>
            {due && <span className="work-ask__due" data-pressing={pressing || undefined}>{due}</span>}
          </span>
        </span>
      </WorkRow>
    );
  });
}
