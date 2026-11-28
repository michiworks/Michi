/**
 * The owner's running-work list: the conversations whose work goes on after
 * their turn ended, which the sidebar lists as running. A conversation is on
 * it while it has an active workflow run (isWorkflowRunActive), a
 * background subagent its live runtime reports as still running (not one
 * that finished while idle and waits for a turn to report it), or a
 * background command (a shell or Monitor its agent process runs). A
 * conversation whose turn streams is running anyway; the list does not
 * cover that. Trashed and purged conversations are left off.
 *
 * The backend keeps it (backend/src/services/runningWork) from events
 * alone and delivers it on the owner's background feed
 * (POST /chats/background/subscribe), one event name:
 *
 *   running_work  type 'snapshot'  first frame of every subscription: the whole list
 *                 type 'upsert'    a conversation joined the list, or its entry changed
 *                 type 'remove'    a conversation left the list
 *
 * `epoch` names the backend process and `seq` counts the owner's changes
 * within it (every change on desktop, one owner's in cloud mode): a snapshot
 * carries the count it reflects, and each later frame the next number. A
 * window that sees another epoch or a skipped number holds no list for that
 * connection until the next snapshot (a new subscription). A backend that
 * never sends a snapshot does not keep the list; the window works it out
 * itself then.
 */
export const RUNNING_WORK_EVENT = 'running_work';

export const RUNNING_WORK_PROTOCOL = 'v1';

/** Bounds of one snapshot and of the ids it carries. */
export const RUNNING_WORK_LIMITS = { entries: 5_000, idLength: 200 } as const;

export interface RunningWorkEntryV1 {
  nodeId: string;
  /** The workspace that holds the conversation now. */
  workspaceId: string;
  /** Its background subagents still running. */
  subagents: number;
  /** Its active workflow runs. */
  workflows: number;
  /** Its background commands still running; left out when none, and by backends before it. */
  commands?: number;
}

interface RunningWorkFrameBase {
  protocol: typeof RUNNING_WORK_PROTOCOL;
  epoch: string;
  seq: number;
}

export type RunningWorkFrameV1 =
  | RunningWorkFrameBase & { type: 'snapshot'; entries: RunningWorkEntryV1[] }
  | RunningWorkFrameBase & { type: 'upsert'; entry: RunningWorkEntryV1 }
  | RunningWorkFrameBase & { type: 'remove'; nodeId: string };

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function id(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= RUNNING_WORK_LIMITS.idLength;
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function parseRunningWorkEntry(value: unknown): RunningWorkEntryV1 | null {
  const raw = record(value);
  if (!raw || !id(raw.nodeId) || !id(raw.workspaceId) || !count(raw.subagents) || !count(raw.workflows)) return null;
  if (raw.commands !== undefined && !count(raw.commands)) return null;
  return {
    nodeId: raw.nodeId, workspaceId: raw.workspaceId, subagents: raw.subagents, workflows: raw.workflows,
    ...(raw.commands === undefined ? {} : { commands: raw.commands }),
  };
}

/** Null for anything that is not a well-formed frame of this protocol; such frames are ignored. */
export function parseRunningWorkFrame(value: unknown): RunningWorkFrameV1 | null {
  const raw = record(value);
  if (!raw || raw.protocol !== RUNNING_WORK_PROTOCOL) return null;
  if (typeof raw.epoch !== 'string' || raw.epoch.length === 0 || raw.epoch.length > RUNNING_WORK_LIMITS.idLength) return null;
  if (!count(raw.seq)) return null;
  const base = { protocol: RUNNING_WORK_PROTOCOL, epoch: raw.epoch, seq: raw.seq } as const;
  if (raw.type === 'snapshot') {
    if (!Array.isArray(raw.entries) || raw.entries.length > RUNNING_WORK_LIMITS.entries) return null;
    const entries: RunningWorkEntryV1[] = [];
    for (const item of raw.entries) {
      const entry = parseRunningWorkEntry(item);
      // A snapshot is all or nothing: one that drops entries would read them as stopped.
      if (!entry) return null;
      entries.push(entry);
    }
    return { ...base, type: 'snapshot', entries };
  }
  if (raw.type === 'upsert') {
    const entry = parseRunningWorkEntry(raw.entry);
    return entry ? { ...base, type: 'upsert', entry } : null;
  }
  if (raw.type === 'remove') return id(raw.nodeId) ? { ...base, type: 'remove', nodeId: raw.nodeId } : null;
  return null;
}

/** One SSE frame. `data` is JSON on a single line, as every background-feed frame is. */
export function encodeRunningWorkFrame(frame: RunningWorkFrameV1): string {
  return `event: ${RUNNING_WORK_EVENT}\ndata: ${JSON.stringify(frame)}\n\n`;
}
