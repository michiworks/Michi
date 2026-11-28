import { isRecord } from './guards';

const executors = ['headless', 'thread', 'script', 'observed'] as const;
const skins = ['task', 'workflow', 'compare'] as const;
const statuses = [
  'proposed', 'queued', 'preparing', 'running', 'waiting', 'paused', 'idle', 'recovering',
  'completed', 'failed', 'cancelled', 'interrupted',
] as const;

export type RunExecutor = typeof executors[number];
export type RunSkin = typeof skins[number];
export type RunStatus = typeof statuses[number];

export function isTerminalRunStatus(status: RunStatus): boolean {
  return status === 'completed' || status === 'failed' || status === 'cancelled' || status === 'interrupted';
}

export interface RunSummaryV1 {
  version: 1;
  id: string;
  workspaceId: string;
  executor: RunExecutor;
  skin: RunSkin;
  childCounts?: { total: number; active: number };
  parentRunId: string | null;
  rootRunId: string;
  nodeId: string | null;
  caller: {
    nodeId: string | null;
    turnId: string | null;
    messageId: string | null;
    toolCallId: string | null;
  };
  title: string | null;
  runtime: string | null;
  status: RunStatus;
  waitingReason: string | null;
  activeAttemptId: string | null;
  revision: number;
  /** -1 until the first sequenced event. */
  latestEventSeq: number;
  createdAt: number;
  startedAt: number | null;
  updatedAt: number;
  endedAt: number | null;
}

function id(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${field} must be a nonempty string`);
  return value;
}

function nullableId(value: unknown, field: string): string | null {
  return value === null ? null : id(value, field);
}

function integer(value: unknown, field: string, min = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) {
    throw new Error(`${field} must be a safe integer >= ${min}`);
  }
  return value;
}

function choice<T extends string>(value: unknown, choices: readonly T[], field: string): T {
  if (!choices.includes(value as T)) throw new Error(`${field} must be one of ${choices.join(', ')}`);
  return value as T;
}

function rejectExtraFields(input: Record<string, unknown>, parsed: object, field: string): void {
  for (const key of Object.keys(input)) {
    if (!Object.prototype.hasOwnProperty.call(parsed, key)) throw new Error(`unknown ${field}.${key}`);
  }
}

export function parseRunSummaryV1(value: unknown): RunSummaryV1 {
  if (!isRecord(value) || value.version !== 1) throw new Error('run.version must be 1');
  if (!isRecord(value.caller)) throw new Error('run.caller must be an object');
  if (value.title !== null && typeof value.title !== 'string') throw new Error('run.title must be a string or null');
  const caller = {
    nodeId: nullableId(value.caller.nodeId, 'caller.nodeId'),
    turnId: nullableId(value.caller.turnId, 'caller.turnId'),
    messageId: nullableId(value.caller.messageId, 'caller.messageId'),
    toolCallId: nullableId(value.caller.toolCallId, 'caller.toolCallId'),
  };
  rejectExtraFields(value.caller, caller, 'caller');
  const run: RunSummaryV1 = {
    version: 1,
    id: id(value.id, 'id'),
    workspaceId: id(value.workspaceId, 'workspaceId'),
    executor: choice(value.executor, executors, 'executor'),
    skin: choice(value.skin, skins, 'skin'),
    parentRunId: nullableId(value.parentRunId, 'parentRunId'),
    rootRunId: id(value.rootRunId, 'rootRunId'),
    nodeId: nullableId(value.nodeId, 'nodeId'),
    caller,
    title: value.title,
    runtime: nullableId(value.runtime, 'runtime'),
    status: choice(value.status, statuses, 'status'),
    waitingReason: nullableId(value.waitingReason, 'waitingReason'),
    activeAttemptId: nullableId(value.activeAttemptId, 'activeAttemptId'),
    revision: integer(value.revision, 'revision'),
    latestEventSeq: integer(value.latestEventSeq, 'latestEventSeq', -1),
    createdAt: integer(value.createdAt, 'createdAt'),
    startedAt: value.startedAt === null ? null : integer(value.startedAt, 'startedAt'),
    updatedAt: integer(value.updatedAt, 'updatedAt'),
    endedAt: value.endedAt === null ? null : integer(value.endedAt, 'endedAt'),
  };
  if ('childCounts' in value) {
    const counts = value.childCounts;
    if (!isRecord(counts)) throw new Error('childCounts must be an object');
    run.childCounts = { total: integer(counts.total, 'childCounts.total'), active: integer(counts.active, 'childCounts.active') };
    if (run.childCounts.active > run.childCounts.total) throw new Error('childCounts.active exceeds total');
    rejectExtraFields(counts, run.childCounts, 'childCounts');
  }
  rejectExtraFields(value, run, 'run');
  if ((run.parentRunId === null) !== (run.rootRunId === run.id) || run.parentRunId === run.id) {
    throw new Error('invalid parentRunId or rootRunId');
  }
  if (isTerminalRunStatus(run.status) !== (run.endedAt !== null)) {
    throw new Error('endedAt must be set exactly for a terminal status');
  }
  return run;
}

/** Source revisions order driver updates. A feed with child counts also
 * publishes repairs between revisions (lineage, branch details and counts).
 * Both ends compare parsed summaries, whose fields have a fixed order. */
export function runFeedSummaryChanged(run: RunSummaryV1, previous?: RunSummaryV1): boolean {
  if (!previous || previous.executor !== run.executor) return true;
  if (previous.revision !== run.revision) return run.revision > previous.revision;
  if (previous.updatedAt !== run.updatedAt) return run.updatedAt > previous.updatedAt;
  return run.childCounts !== undefined && JSON.stringify(run) !== JSON.stringify(previous);
}
