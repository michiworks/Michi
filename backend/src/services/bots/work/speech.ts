import { onlyAsks, type SayOutcome, type WorkTaskDto } from 'michi-shared';
import { chatHub } from '../../../agents/chatHub';
import type { TurnRef } from '../../turnTrust';
import { BotError } from '../contract';
import type { WorkSpeech } from './contract';
import { workDecisions } from './decisions';
import { whenApprovedActionEnds } from './interactions';
import { workTasks } from './tasks';
import { oweWork } from './wakes';
import { locatedWorkWord } from './words';

/** Its queue id tells a word folded in from here from one typed into the conversation. */
export const SAID_HERE = 'work-say-';

/** The task whose conversation `task` is worked in. */
function ownTask(owner: string, task: WorkTaskDto): WorkTaskDto {
  let at = task;
  while (at.place === 'inline' && at.parentId) at = workTasks.get(owner, at.parentId)!;
  return at;
}

export async function sayToWork(owner: string, taskId: string, input: Parameters<WorkSpeech['say']>[2], from?: TurnRef): Promise<{ how: SayOutcome }> {
  const task = workTasks.get(owner, taskId);
  if (!task) throw new BotError('not_found', `Task ${taskId} not found`);
  const question = input.decisionId ? workDecisions.get(owner, input.decisionId) : null;
  if (input.decisionId && !question?.taskId) throw new BotError('not_found', `Decision ${input.decisionId} not found`);
  // Under a question it goes to whoever asked it.
  const target = question?.taskId ? workTasks.get(owner, question.taskId)! : ownTask(owner, task);
  const { wordId } = workTasks.hear(owner, target.id, input);
  const own = ownTask(owner, workTasks.get(owner, target.id)!), nodeId = own.nodeId!;
  const owe = () => { oweWork(owner, own.id, { from }); };
  if (own.state === 'stopped') { owe(); return { how: 'kept_stopped' }; }
  const turnId = chatHub.activeTurnIdForNode(nodeId);
  if (!turnId) { owe(); return { how: 'reading' }; }
  if (onlyAsks(input.text) && !input.attachments?.length) {
    const taken = await chatHub.steer(nodeId, `${locatedWorkWord(owner, { id: wordId, text: input.text, on: input.on })}\n\n[Michi] Said while you work. Answer it with task_change's reply, then go on.`,
      { displayText: input.text, queueId: `${SAID_HERE}${wordId}` }).catch(() => ({ accepted: false }));
    if (taken.accepted) { workTasks.read(owner, target.id, [wordId], turnId); return { how: 'folded_in' }; }
    // A question is not worth stopping for: the next turn answers it.
    owe();
    return { how: 'after_action' };
  }
  // Owed before the turn is stopped: its end finds this waiting, and a crash between the two loses nothing.
  owe();
  const afterAction = whenApprovedActionEnds(nodeId, turnId);
  if (afterAction) { afterAction(() => { chatHub.cancel(nodeId, turnId); }); return { how: 'after_action' }; }
  chatHub.cancel(nodeId, turnId);
  return { how: 'reading' };
}

export const workSpeech: WorkSpeech = { say: (owner, taskId, input) => sayToWork(owner, taskId, input) };
