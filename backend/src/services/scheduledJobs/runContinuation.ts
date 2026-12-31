import { storedFinalAnswerText, type ScheduledJobRunDto } from 'michi-shared';
import { getDb } from '../db';
import { getAssistantMessage } from '../repository/messages';
import { summarizeReply } from './chatExecutor';

/**
 * A failed run carried on in its own thread: a turn there after the run ended
 * (Try again, a Continue, a Resume, or anything the user wrote) tries it again
 * where it stopped, as a new run tries it again from the start. Once one
 * completes, which is all a run's own turn needs to succeed (chatExecutor's
 * outcome), the run counts as succeeded. Today's failed rows, a job's last
 * status and its list of runs all read it from here. A later run's turn in a
 * reused thread is that run's, not a continuation of this one.
 *
 * SQL on `r` (scheduled_job_runs), for use after FROM.
 */
const laterTurns = (status: 'active' | 'completed') => `turns t WHERE t.node_id=r.node_id
  AND t.turn_id IS NOT r.turn_id AND t.started_at>=COALESCE(r.finished_at,r.started_at) AND t.status='${status}'
  AND t.turn_id NOT IN (SELECT o.turn_id FROM scheduled_job_runs o WHERE o.turn_id IS NOT NULL)`;

export const laterTurnInRunThread = (status: 'active' | 'completed') => `EXISTS(SELECT 1 FROM ${laterTurns(status)})`;

/** The turn that completed run `r` of a user's own job, or NULL. A Bot judges its routines' runs itself (bots/work/routines.ts). */
export const CONTINUED_BY_TURN = `(SELECT t.turn_id FROM ${laterTurns('completed')}
  AND r.status IN ('failed','timed_out','interrupted')
  AND EXISTS(SELECT 1 FROM scheduled_jobs u WHERE u.id=r.job_id AND u.execution_kind='scheduled' AND u.bot_id IS NULL)
  ORDER BY t.started_at LIMIT 1)`;

/** The run as the turn that completed it left it: succeeded, with that turn's time and reply. */
export function continuedRun(run: ScheduledJobRunDto, turnId: string | null | undefined): ScheduledJobRunDto {
  if (!turnId) return run;
  const turn = getDb().prepare('SELECT node_id,assistant_message_id,started_at,completed_at,updated_at FROM turns WHERE turn_id=?').get(turnId) as
    { node_id: string; assistant_message_id: string; started_at: number; completed_at: number | null; updated_at: number } | undefined;
  if (!turn) return run;
  const message = getAssistantMessage(turn.node_id, turn.assistant_message_id);
  return {
    ...run, status: 'succeeded', error: null, startedAt: turn.started_at, finishedAt: turn.completed_at ?? turn.updated_at,
    summary: message ? summarizeReply(storedFinalAnswerText(message.content, message.blocks ?? null, message.tool_calls ?? null)) : null,
  };
}
