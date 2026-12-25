/**
 * A chat an Agent Run was opened as (Open as chat) names its Run in the node's
 * `origin_job_id`, the opaque key of what a chat came from. Its `origin` stays
 * null: a person opened it.
 */
const PREFIX = 'agent-run:';

export const agentRunChatSource = (runId: string): string => `${PREFIX}${runId}`;

/** The Run a chat was opened from; undefined for any other chat. */
export function agentRunOfChat(originJobId: string | null | undefined): string | undefined {
  return originJobId?.startsWith(PREFIX) ? originJobId.slice(PREFIX.length) : undefined;
}
