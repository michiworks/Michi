import {
  boundBackgroundTasks,
  clampBackgroundTask,
  isBackgroundTaskRunning,
  sameBackgroundTasks,
  type BackgroundTaskInfo,
  type BackgroundTaskOutput,
} from 'michi-shared';
import type { BackgroundTaskControls } from 'michi-runtime';
import { SqliteWorkflowRunStore } from './workflowRunsRepository';

/**
 * Background commands (shells and Monitor watches) that agent processes in
 * this backend run or ran, per chat node, for the Background work drawer.
 * Runtime sessions report each process's whole list whenever it changes,
 * with the controls that read a task's output and stop it.
 *
 * In memory only: the commands run inside the agent processes, which do
 * not survive a backend restart. When a process ends (`end`), its running
 * tasks read stopped, its controls go, and its list stays, marked not
 * live, until newer tasks push it out of the node's bound
 * (BACKGROUND_TASK_LIMITS.perNode) or ENDED_SOURCE_TTL_MS passes.
 *
 * Several processes can report for one node (an old one ending while its
 * replacement starts): each reports under a source of its own and a node
 * lists their union.
 */

export interface BackgroundTaskRegistryContext {
  ownerUserId: string;
  /** Null when the session has not learned its workspace; the node's is used. */
  workspaceId: string | null;
  nodeId: string;
}

/** `nodes`: node id → the node's whole list now (empty: none). */
export type BackgroundTaskListener = (ownerUserId: string, workspaceId: string, nodes: Record<string, BackgroundTaskInfo[]>) => void;

/** How long an ended process's tasks stay listed. */
export const ENDED_SOURCE_TTL_MS = 6 * 60 * 60 * 1000;

/** What the stop and output routes answer with: the task is not there (404), or not in a state for it (409). */
export class BackgroundTaskError extends Error {
  constructor(readonly status: 404 | 409, message: string) {
    super(message);
    this.name = 'BackgroundTaskError';
  }
}

const ENDED_WITH_PROCESS = 'Ended with the agent process';

interface SourceEntry {
  tasks: BackgroundTaskInfo[];
  /** Null once the process ended. */
  controls: BackgroundTaskControls | null;
  endedAt?: number;
}

interface NodeEntry {
  ownerUserId: string;
  workspaceId: string;
  nodeId: string;
  sources: Map<string, SourceEntry>;
  /** What subscribers were last told. */
  shown: BackgroundTaskInfo[];
}

export interface BackgroundTaskRegistryOptions {
  resolveWorkspace?: (nodeId: string) => string | null;
  now?: () => number;
}

function nodeKey(ownerUserId: string, nodeId: string): string {
  return `${ownerUserId}\u0000${nodeId}`;
}

export class BackgroundTaskRegistry {
  private readonly nodes = new Map<string, NodeEntry>();
  private readonly listeners = new Set<BackgroundTaskListener>();
  private readonly resolveWorkspace: (nodeId: string) => string | null;
  private readonly now: () => number;

  constructor(options: BackgroundTaskRegistryOptions = {}) {
    this.resolveWorkspace = options.resolveWorkspace ?? defaultResolveWorkspace();
    this.now = options.now ?? Date.now;
  }

  /** The source's tasks now; an empty list withdraws the source. */
  report(context: BackgroundTaskRegistryContext, source: string, tasks: readonly BackgroundTaskInfo[], controls: BackgroundTaskControls): void {
    const entry = this.entryFor(context, tasks.length > 0);
    if (!entry) return;
    if (tasks.length === 0) entry.sources.delete(source);
    else entry.sources.set(source, { tasks: tasks.map((task) => clampBackgroundTask({ ...task, live: true })), controls });
    this.changed(entry);
  }

  /** The source's process ended: running tasks read stopped, nothing can read or stop them now. */
  end(context: BackgroundTaskRegistryContext, source: string): void {
    const entry = this.nodes.get(nodeKey(context.ownerUserId, context.nodeId));
    const reported = entry?.sources.get(source);
    if (!entry || !reported) return;
    const at = this.now();
    entry.sources.set(source, {
      controls: null,
      endedAt: at,
      tasks: reported.tasks.map((task) => task.status === 'running'
        ? { ...task, status: 'stopped', endedAt: at, summary: task.summary ?? ENDED_WITH_PROCESS, live: false }
        : { ...task, live: false }),
    });
    this.changed(entry);
  }

  /** Every node of the workspace with tasks, for a new subscriber. */
  snapshot(ownerUserId: string, workspaceId: string): Record<string, BackgroundTaskInfo[]> {
    const out: Record<string, BackgroundTaskInfo[]> = {};
    for (const entry of [...this.nodes.values()]) {
      if (entry.ownerUserId !== ownerUserId || entry.workspaceId !== workspaceId) continue;
      this.prune(entry);
      if (entry.shown.length > 0) out[entry.nodeId] = entry.shown;
    }
    return out;
  }

  /** One node's list (empty: none or not the owner's). */
  tasksOf(ownerUserId: string, nodeId: string): BackgroundTaskInfo[] {
    return this.nodes.get(nodeKey(ownerUserId, nodeId))?.shown ?? [];
  }

  /** Every node with a command running, as subscribers were last told: the running-work index's seed. */
  runningCounts(): Array<{ ownerUserId: string; workspaceId: string; nodeId: string; running: number }> {
    const out: Array<{ ownerUserId: string; workspaceId: string; nodeId: string; running: number }> = [];
    for (const entry of this.nodes.values()) {
      const running = entry.shown.filter(isBackgroundTaskRunning).length;
      if (running > 0) out.push({ ownerUserId: entry.ownerUserId, workspaceId: entry.workspaceId, nodeId: entry.nodeId, running });
    }
    return out;
  }

  subscribe(listener: BackgroundTaskListener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  /** The end of a task's output, read from its process. */
  async output(ownerUserId: string, nodeId: string, taskId: string): Promise<BackgroundTaskOutput> {
    const { controls } = this.locate(ownerUserId, nodeId, taskId);
    if (!controls) throw new BackgroundTaskError(409, 'The agent process that ran this command has ended');
    return controls.output(taskId);
  }

  /** Stop a running task. */
  async stop(ownerUserId: string, nodeId: string, taskId: string): Promise<void> {
    const { task, controls } = this.locate(ownerUserId, nodeId, taskId);
    if (task.status !== 'running') throw new BackgroundTaskError(409, 'This command is not running');
    if (!controls) throw new BackgroundTaskError(409, 'The agent process that ran this command has ended');
    await controls.stop(taskId);
  }

  private locate(ownerUserId: string, nodeId: string, taskId: string): { task: BackgroundTaskInfo; controls: BackgroundTaskControls | null } {
    const entry = this.nodes.get(nodeKey(ownerUserId, nodeId));
    for (const source of entry?.sources.values() ?? []) {
      const task = source.tasks.find((candidate) => candidate.taskId === taskId);
      if (task) return { task, controls: source.controls };
    }
    throw new BackgroundTaskError(404, 'No such background command');
  }

  private entryFor(context: BackgroundTaskRegistryContext, create: boolean): NodeEntry | null {
    const key = nodeKey(context.ownerUserId, context.nodeId);
    const existing = this.nodes.get(key);
    if (existing || !create) return existing ?? null;
    const workspaceId = context.workspaceId ?? this.resolveWorkspace(context.nodeId);
    if (!workspaceId) return null;
    const entry: NodeEntry = { ownerUserId: context.ownerUserId, workspaceId, nodeId: context.nodeId, sources: new Map(), shown: [] };
    this.nodes.set(key, entry);
    return entry;
  }

  /** Drop ended processes past their TTL or whose tasks no longer fit; recompute what the node shows. */
  private prune(entry: NodeEntry): boolean {
    const now = this.now();
    for (const [source, reported] of entry.sources) {
      if (reported.endedAt !== undefined && now - reported.endedAt > ENDED_SOURCE_TTL_MS) entry.sources.delete(source);
    }
    const seen = new Set<string>();
    const all: BackgroundTaskInfo[] = [];
    for (const reported of entry.sources.values()) {
      for (const task of reported.tasks) {
        if (seen.has(task.taskId)) continue;
        seen.add(task.taskId);
        all.push(task);
      }
    }
    const view = boundBackgroundTasks(all);
    const kept = new Set(view.map((task) => task.taskId));
    for (const [source, reported] of entry.sources) {
      if (reported.controls === null && !reported.tasks.some((task) => kept.has(task.taskId))) entry.sources.delete(source);
    }
    if (entry.sources.size === 0) this.nodes.delete(nodeKey(entry.ownerUserId, entry.nodeId));
    if (sameBackgroundTasks(view, entry.shown)) return false;
    entry.shown = view;
    return true;
  }

  private changed(entry: NodeEntry): void {
    if (!this.prune(entry)) return;
    const update = { [entry.nodeId]: entry.shown };
    for (const listener of [...this.listeners]) {
      try {
        listener(entry.ownerUserId, entry.workspaceId, update);
      } catch {
        // A subscriber's failure is its own; the others still hear of it.
      }
    }
  }
}

function defaultResolveWorkspace(): (nodeId: string) => string | null {
  let store: SqliteWorkflowRunStore | null = null;
  return (nodeId) => (store ??= new SqliteWorkflowRunStore()).workspaceOfNode(nodeId);
}

/** Process-wide registry, shared by runtime sessions, the workflow-runs feed and the task routes. */
export const backgroundTaskRegistry = new BackgroundTaskRegistry();
