/**
 * Background commands of a chat: the shell commands and Monitor watches an
 * agent left running in the background (Claude's `run_in_background`, its
 * Monitor tool). The runtime reports the set its agent process tracks, the
 * backend keeps it in memory per chat node and carries it on the
 * workflow-runs feed (`background_tasks`), and the Background work drawer
 * lists it. Not persisted: the commands run inside the agent process and
 * end with it.
 */

import { clampText } from './text';

export type BackgroundTaskKind = 'shell' | 'monitor';

export type BackgroundTaskStatus = 'running' | 'completed' | 'failed' | 'stopped';

export interface BackgroundTaskInfo {
  /** The runtime's id of the task; unique within its chat. */
  taskId: string;
  kind: BackgroundTaskKind;
  /** What the agent said the command is for. */
  description: string;
  /** The command line, when the runtime knows it. */
  command?: string;
  status: BackgroundTaskStatus;
  startedAt?: number;
  endedAt?: number;
  /** The runtime's one line on how it ended. */
  summary?: string;
  /**
   * Set by the backend: whether the process that runs it is still there,
   * so its output can be read and a running one stopped.
   */
  live?: boolean;
}

/** The end of a task's output: at most the last few KiB the command wrote. */
export interface BackgroundTaskOutput {
  output: string;
  /** Size of the whole output in bytes. */
  totalBytes: number;
  /** `output` is only the end of a longer output. */
  truncated: boolean;
}

/**
 * The feed's `background_tasks`: each listed node's whole list (empty: it
 * has none). A snapshot lists every node with tasks and replaces what the
 * client held; a change lists only the nodes that changed.
 */
export interface BackgroundTasksUpdateV1 {
  snapshot: boolean;
  nodes: Record<string, BackgroundTaskInfo[]>;
}

export const BACKGROUND_TASK_LIMITS = {
  idLength: 200,
  description: 400,
  command: 2_000,
  summary: 600,
  /** Tasks one node lists: every running one first, then the latest ended. */
  perNode: 30,
  nodes: 200,
  /** Characters of output one read returns. */
  output: 16_384,
} as const;

const KINDS: ReadonlySet<string> = new Set<BackgroundTaskKind>(['shell', 'monitor']);
const STATUSES: ReadonlySet<string> = new Set<BackgroundTaskStatus>(['running', 'completed', 'failed', 'stopped']);

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function time(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

export function isBackgroundTaskRunning(task: Pick<BackgroundTaskInfo, 'status'>): boolean {
  return task.status === 'running';
}

/** Text fields within BACKGROUND_TASK_LIMITS; undefined fields left out. */
export function clampBackgroundTask(task: BackgroundTaskInfo): BackgroundTaskInfo {
  const out: BackgroundTaskInfo = {
    taskId: task.taskId,
    kind: task.kind,
    description: clampText(task.description, BACKGROUND_TASK_LIMITS.description) ?? '',
    status: task.status,
  };
  const command = clampText(task.command, BACKGROUND_TASK_LIMITS.command);
  if (command) out.command = command;
  if (task.startedAt !== undefined) out.startedAt = task.startedAt;
  if (task.endedAt !== undefined) out.endedAt = task.endedAt;
  const summary = clampText(task.summary, BACKGROUND_TASK_LIMITS.summary);
  if (summary) out.summary = summary;
  if (task.live !== undefined) out.live = task.live;
  return out;
}

/**
 * Running tasks first, then the latest ended, at most `perNode`; each group
 * in start order.
 */
export function boundBackgroundTasks(tasks: readonly BackgroundTaskInfo[], perNode: number = BACKGROUND_TASK_LIMITS.perNode): BackgroundTaskInfo[] {
  const started = (task: BackgroundTaskInfo) => task.startedAt ?? task.endedAt ?? 0;
  const running = tasks.filter(isBackgroundTaskRunning);
  const ended = tasks.filter((task) => !isBackgroundTaskRunning(task))
    .sort((a, b) => (b.endedAt ?? started(b)) - (a.endedAt ?? started(a)))
    .slice(0, Math.max(0, perNode - running.length));
  return [...running.slice(0, perNode), ...ended].sort((a, b) => started(a) - started(b));
}

/** Null when malformed. */
export function parseBackgroundTaskInfo(value: unknown): BackgroundTaskInfo | null {
  const raw = record(value);
  if (!raw) return null;
  const taskId = raw.taskId;
  if (typeof taskId !== 'string' || !taskId || taskId.length > BACKGROUND_TASK_LIMITS.idLength) return null;
  if (typeof raw.kind !== 'string' || !KINDS.has(raw.kind)) return null;
  if (typeof raw.status !== 'string' || !STATUSES.has(raw.status)) return null;
  return clampBackgroundTask({
    taskId,
    kind: raw.kind as BackgroundTaskKind,
    description: typeof raw.description === 'string' ? raw.description : '',
    command: typeof raw.command === 'string' ? raw.command : undefined,
    status: raw.status as BackgroundTaskStatus,
    startedAt: time(raw.startedAt),
    endedAt: time(raw.endedAt),
    summary: typeof raw.summary === 'string' ? raw.summary : undefined,
    live: typeof raw.live === 'boolean' ? raw.live : undefined,
  });
}

/** Null when malformed; nodes and tasks beyond BACKGROUND_TASK_LIMITS are dropped. */
export function parseBackgroundTasksUpdate(value: unknown): BackgroundTasksUpdateV1 | null {
  const raw = record(value);
  const nodes = record(raw?.nodes);
  if (!raw || !nodes || typeof raw.snapshot !== 'boolean') return null;
  const out: Record<string, BackgroundTaskInfo[]> = {};
  let count = 0;
  for (const [nodeId, list] of Object.entries(nodes)) {
    if (count >= BACKGROUND_TASK_LIMITS.nodes) break;
    if (!nodeId || nodeId.length > BACKGROUND_TASK_LIMITS.idLength || !Array.isArray(list)) continue;
    const seen = new Set<string>();
    const tasks: BackgroundTaskInfo[] = [];
    for (const item of list) {
      const task = parseBackgroundTaskInfo(item);
      if (!task || seen.has(task.taskId)) continue;
      seen.add(task.taskId);
      tasks.push(task);
    }
    out[nodeId] = boundBackgroundTasks(tasks);
    count += 1;
  }
  return { snapshot: raw.snapshot, nodes: out };
}

/** Null when malformed; the output is cut to its last BACKGROUND_TASK_LIMITS.output characters. */
export function parseBackgroundTaskOutput(value: unknown): BackgroundTaskOutput | null {
  const raw = record(value);
  if (!raw || typeof raw.output !== 'string') return null;
  const cut = raw.output.length > BACKGROUND_TASK_LIMITS.output;
  return {
    output: cut ? raw.output.slice(-BACKGROUND_TASK_LIMITS.output) : raw.output,
    totalBytes: typeof raw.totalBytes === 'number' && Number.isFinite(raw.totalBytes) && raw.totalBytes >= 0 ? raw.totalBytes : raw.output.length,
    truncated: raw.truncated === true || cut,
  };
}

/** Same tasks in the same states: a report that changes nothing a reader shows. */
export function sameBackgroundTasks(a: readonly BackgroundTaskInfo[], b: readonly BackgroundTaskInfo[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((task, index) => {
    const other = b[index];
    return task.taskId === other.taskId && task.kind === other.kind && task.description === other.description
      && task.command === other.command && task.status === other.status && task.startedAt === other.startedAt
      && task.endedAt === other.endedAt && task.summary === other.summary && task.live === other.live;
  });
}
