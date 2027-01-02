import type { DurableMessageMetadata, ScheduledJobAgentRuns } from 'michi-shared';
import { getDb, isDbOpen } from '../db';
import { log } from '../logger';
import { scheduledJobAgentRuns } from './settings';

/**
 * Whether a scheduled job's turn may start subagents (Settings › Scheduled jobs,
 * ScheduledJobAgentRuns): Agent Runs (spawn_agent), branch chats
 * (spawn_branches, spawn_agent surface "thread") and the runtime's own
 * subagent tool. The one rule every entry asks (fix-the-class):
 *
 * - chatTurnContext.prepareDelegation: a refused turn gets a line saying so instead
 *   of the delegation policy;
 * - runToolBridge.spawnAgent and spawnChild.spawnRefusal: a refused turn's
 *   spawn fails at the tool, on every runtime (Codex's MCP calls reach no
 *   approval);
 * - nativeSubagentPolicy: Claude's own Agent/Task is refused;
 * - permissionPolicy.forcedChatDecision and the MCP dispatch's gate
 *   (taintedToolGate.ts): an "ask" turn asks for each start, whatever the
 *   mode, grants or YOLO.
 *
 * A job's turn is the one the scheduler sent (its user message carries
 * scheduledJobId: nobody is watching it), a continuation Michi sent of one
 * (autoContinue), and a Resume, Continue or Retry the user sent of one
 * (redoes: the user is there). Every other turn of a job's thread is the
 * user's own and is left alone. Unreadable rows count as no job's turn, so
 * a broken read never stops an ordinary chat; an unreadable setting is off.
 */

type ScheduledSubagentDecision = 'refuse' | 'ask' | 'allow';

export interface ScheduledTurnAgentRuns {
  decision: ScheduledSubagentDecision;
  jobId: string;
  /** The user sent this turn (a Resume, Continue or Retry of the job's). */
  attended: boolean;
  setting: ScheduledJobAgentRuns;
}

/** How many continuations deep a job's turn is followed. */
const LOOKBACK = 6;

/** What the agent is told when a start is refused, and the tools say. */
export function scheduledSubagentRefusal(result: Pick<ScheduledTurnAgentRuns, 'setting'>): string {
  return result.setting === 'ask'
    ? 'This is a scheduled job\'s turn and nobody is watching it, so the subagent it would start cannot be approved (Settings › Scheduled jobs › Agents in scheduled runs: Ask each time). Do the work yourself in this turn.'
    : 'Subagents are off in scheduled jobs (Settings › Scheduled jobs › Agents in scheduled runs). Do the work yourself in this turn.';
}

/** The line a refused job's turn carries in place of the delegation policy. */
export const SCHEDULED_SUBAGENTS_OFF_CONTEXT = 'This turn runs a scheduled job, and subagents are off for it (Settings › Scheduled jobs). '
  + 'Do all the work yourself and start no subagents: not spawn_agent or spawn_branches, which are refused, and not your own subagent tool. '
  + 'This applies to this turn only.';

/** The reason an "ask" job's turn shows on its approval card. */
export const SCHEDULED_SUBAGENT_ASK_REASON = 'Scheduled jobs ask before each subagent (Settings › Scheduled jobs).';

interface JobTurn { jobId: string; attended: boolean }

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function parsed(json: unknown): Record<string, unknown> | null {
  if (typeof json !== 'string') return null;
  try {
    return record(JSON.parse(json));
  } catch {
    return null;
  }
}

function storedMessage(nodeId: string, messageId: string): Record<string, unknown> | null {
  if (!isDbOpen()) return null;
  const row = getDb().prepare("SELECT metadata FROM messages WHERE id = ? AND node_id = ? AND role = 'user'")
    .get(messageId, nodeId) as { metadata: unknown } | undefined;
  return row ? parsed(row.metadata) ?? {} : null;
}

function storedTurnMessage(nodeId: string, turnId: string): Record<string, unknown> | null {
  if (!isDbOpen()) return null;
  const row = getDb().prepare(`SELECT m.metadata AS metadata FROM turns t
      JOIN messages m ON m.id = t.user_message_id AND m.node_id = t.node_id
      WHERE t.turn_id = ? AND t.node_id = ?`).get(turnId, nodeId) as { metadata: unknown } | undefined;
  return row ? parsed(row.metadata) ?? {} : null;
}

/** The job whose work a user message's turn does, following continuations; null for none. */
function jobOfMetadata(nodeId: string, metadata: Record<string, unknown> | null): JobTurn | null {
  let current = metadata;
  let attended = false;
  for (let hop = 0; current && hop <= LOOKBACK; hop += 1) {
    const jobId = text(current.scheduledJobId);
    if (jobId) return { jobId, attended };
    const redoes = record(current.redoes);
    const redone = text(redoes?.messageId);
    if (redoes) {
      const redoneJob = text(redoes.scheduledJobId);
      if (redoneJob) return { jobId: redoneJob, attended: true };
      if (!redone) return null;
      attended = true;
      current = storedMessage(nodeId, redone);
      continue;
    }
    const continued = text(record(current.autoContinue)?.fromTurnId);
    current = continued ? storedTurnMessage(nodeId, continued) : null;
  }
  return null;
}

function decide(job: JobTurn, setting: ScheduledJobAgentRuns): ScheduledTurnAgentRuns {
  const decision: ScheduledSubagentDecision = setting === 'allow' ? 'allow' : setting === 'ask' && job.attended ? 'ask' : 'refuse';
  return { ...job, decision, setting };
}

function guarded<T>(what: string, nodeId: string, read: () => T | null): T | null {
  try {
    return read();
  } catch (error) {
    log.warn('scheduler', 'Scheduled job turn unreadable; treated as the user\'s own', {
      what, nodeId, error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** The rule for a turn about to start, from its user message's metadata (chatHub: the row may not be stored yet). */
export function scheduledTurnAgentRunsForMessage(nodeId: string, metadata: DurableMessageMetadata | null | undefined): ScheduledTurnAgentRuns | null {
  const job = guarded('message', nodeId, () => jobOfMetadata(nodeId, record(metadata)));
  return job ? decide(job, scheduledJobAgentRuns()) : null;
}

/** The rule for one stored turn of the chat; null when it is no job's turn. */
export function scheduledTurnAgentRuns(nodeId: string, turnId: string): ScheduledTurnAgentRuns | null {
  const job = guarded('turn', nodeId, () => jobOfMetadata(nodeId, storedTurnMessage(nodeId, turnId)));
  return job ? decide(job, scheduledJobAgentRuns()) : null;
}

/** The rule for the chat's running turn; null when none runs or it is no job's turn. */
export function runningTurnAgentRuns(nodeId: string): ScheduledTurnAgentRuns | null {
  const turnId = guarded('running', nodeId, () => {
    if (!isDbOpen()) return null;
    const row = getDb().prepare("SELECT turn_id FROM turns WHERE node_id = ? AND status = 'active' ORDER BY started_at DESC, rowid DESC LIMIT 1")
      .get(nodeId) as { turn_id: string } | undefined;
    return row?.turn_id ?? null;
  });
  return turnId ? scheduledTurnAgentRuns(nodeId, turnId) : null;
}
