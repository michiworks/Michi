import { randomUUID } from 'node:crypto';
import {
  RUNNING_WORK_LIMITS,
  RUNNING_WORK_PROTOCOL,
  isBackgroundTaskRunning,
  isCheckinNodeId,
  isWorkflowRunActive,
  parseRunningWorkEntry,
  type RunningWorkEntryV1,
  type RunningWorkFrameV1,
  type WorkflowRunDtoV1,
  type WorkspaceStructureChangedEvent,
  type WorkspaceStructureOp,
} from 'michi-shared';
import type { BackgroundSubagentRegistry } from '../backgroundSubagentRegistry';
import type { BackgroundTaskRegistry } from '../backgroundTaskRegistry';
import type { WorkspaceStructureEventBus } from '../structureEvents';
import type { WorkflowRunHub } from '../workflowRunHub';

/**
 * The owner's running-work list (shared/src/runningWork.ts): per owner, the
 * conversations with background subagents their runtime reports as running,
 * background commands their agent process runs, or an active workflow run,
 * and nothing else. Fed by events only (connectRunningWorkIndex): the
 * subagent registry's running ids, which come after its removal grace; the
 * command registry's lists; the workflow hub's commits; structure changes,
 * which move a conversation to another workspace or take it off the list
 * while it is trashed or purged. It never reads the nodes it does not hold:
 * a conversation joining the list, and one a structure change names, is
 * looked up once by id (resolvePlacement).
 *
 * Not persisted. A backend that restarts holds no subagents or commands
 * (agent processes do not survive it) and its open workflow runs are the ones its
 * hub re-attached, which the startup seed reads.
 *
 * Owners: in cloud mode each owner's list is its own (subscribe(owner)
 * reaches only that owner's changes, and a conversation in a workspace
 * another owner holds never joins it). On the desktop every conversation is
 * the local user's, whatever owner id a session carried.
 *
 * A check-in's conversation (DESIGN-v2 §2.5, w2-fix D13: an `n-cmph-` id,
 * or a node recorded as one, `refuses`) never joins it: the background feed
 * names none to a client.
 */

/** Where a conversation is now; null when no such node exists. */
export interface NodePlacement {
  workspaceId: string;
  /** The workspace's stored owner (null: legacy desktop rows). */
  ownerUserId: string | null;
  /** Neither the node nor its workspace is trashed or purged. */
  live: boolean;
}

export type RunningWorkSubscriber = (frame: RunningWorkFrameV1) => void;

export interface RunningWorkIndexOptions {
  epoch?: string;
  /** Point lookup of one node by id. */
  resolvePlacement: (nodeId: string) => NodePlacement | null;
  /** Whether lists are kept per owner (cloud mode). */
  ownerScoped: () => boolean;
  /** Whether the workspace owner stored as `stored` is `ownerUserId` (agentOwner.workspaceOwnerMatches). */
  ownerMatches: (stored: string | null, ownerUserId: string) => boolean;
  /**
   * A conversation no client is told about (a check-in's recorded purpose),
   * asked once when it joins; one whose answer cannot be read stays off.
   * `n-cmph-` ids are refused before it is asked.
   */
  refuses?: (nodeId: string) => boolean;
  onError?: (message: string, error: unknown) => void;
}

interface NodeWork {
  scope: string;
  /** The owner the facts were reported for (the cloud owner, or the desktop session's). */
  ownerUserId: string;
  nodeId: string;
  /** Running background subagents: their sum over the owners that reported them. */
  subagents: number;
  /** Running background commands, summed the same way. */
  commands: number;
  /**
   * Per owner the registries reported for (their nodes are per owner): on
   * the desktop one scope gathers every owner id a session carried, and one
   * owner's withdrawal must not take another's agents or commands away.
   */
  byOwner: Record<OwnedCount, Map<string, number>>;
  /** Active workflow runs launched by the conversation. */
  runs: Set<string>;
  /** undefined: not looked up yet. */
  placement: NodePlacement | null | undefined;
  /** A workspace the facts named, used when the lookup fails. */
  workspaceHint: string | null;
  /** A check-in's conversation (refusedNode); undefined: not asked yet. */
  refused: boolean | undefined;
  /** Its entry broke the wire's rules (an id too long, an empty workspace) and was logged once. */
  invalidLogged?: boolean;
  published: RunningWorkEntryV1 | null;
}

type OwnedCount = 'subagents' | 'commands';

const DESKTOP_SCOPE = '*';
/** Changes that can move a conversation, trash, restore or purge it. */
const PLACEMENT_OPS: ReadonlySet<WorkspaceStructureOp> = new Set<WorkspaceStructureOp>([
  'created', 'moved', 'archived', 'unarchived', 'deleted', 'restored', 'purged',
]);

function workKey(scope: string, nodeId: string): string {
  return `${scope}\u0000${nodeId}`;
}

function sameEntry(a: RunningWorkEntryV1 | null, b: RunningWorkEntryV1 | null): boolean {
  if (a === null || b === null) return a === b;
  return a.workspaceId === b.workspaceId && a.subagents === b.subagents && a.workflows === b.workflows
    && (a.commands ?? 0) === (b.commands ?? 0);
}

export class RunningWorkIndex {
  readonly epoch: string;
  private readonly work = new Map<string, NodeWork>();
  /** Active run id → the conversation it counts for. */
  private readonly runWork = new Map<string, string>();
  private readonly published = new Map<string, Map<string, RunningWorkEntryV1>>();
  /** Conversations left off a full list (RUNNING_WORK_LIMITS.entries), tried again as others leave. */
  private readonly overflow = new Map<string, Set<string>>();
  private readonly seqByScope = new Map<string, number>();
  private readonly subscribers = new Map<string, Set<RunningWorkSubscriber>>();

  constructor(private readonly options: RunningWorkIndexOptions) {
    this.epoch = options.epoch ?? `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
  }

  // ── Inputs ──────────────────────────────────────────────────────────────

  /** How many of the conversation's background subagents run now (registry, after its grace). */
  setSubagents(ownerUserId: string, nodeId: string, workspaceId: string | null, running: number): void {
    this.setOwnedCount('subagents', ownerUserId, nodeId, workspaceId, running);
  }

  /** How many of the conversation's background commands run now (the command registry's list). */
  setCommands(ownerUserId: string, nodeId: string, workspaceId: string | null, running: number): void {
    this.setOwnedCount('commands', ownerUserId, nodeId, workspaceId, running);
  }

  /** A workflow run as the hub committed it; active ones count for their conversation. */
  observeRun(ownerUserId: string, run: Pick<WorkflowRunDtoV1, 'id' | 'nodeId' | 'workspaceId' | 'status' | 'runtime' | 'multiModel' | 'scriptPlan'>): void {
    const target = run.nodeId && isWorkflowRunActive(run) ? workKey(this.scopeOf(ownerUserId), run.nodeId) : null;
    const before = this.runWork.get(run.id) ?? null;
    if (before === target) return;
    if (before !== null) {
      this.runWork.delete(run.id);
      const work = this.work.get(before);
      if (work) {
        work.runs.delete(run.id);
        this.evaluate(before, work);
      }
    }
    if (target === null || !run.nodeId) return;
    this.runWork.set(run.id, target);
    const work = this.work.get(target) ?? this.create(target, ownerUserId, run.nodeId, run.workspaceId);
    work.runs.add(run.id);
    this.evaluate(target, work);
  }

  /**
   * A structure frame: conversations it names, and those in the workspaces
   * a tree or workspace change names, are looked up again. A resync frame
   * looks every one up again.
   */
  structureChanged(event: WorkspaceStructureChangedEvent): void {
    const keys = new Set<string>();
    if (event.resync) {
      for (const key of this.work.keys()) keys.add(key);
    } else {
      for (const change of event.changes) {
        if (!PLACEMENT_OPS.has(change.op)) continue;
        const workspaces = new Set([change.workspaceId, ...(change.fromWorkspaceId ? [change.fromWorkspaceId] : [])]);
        for (const [key, work] of this.work) {
          const named = change.entity === 'node'
            ? change.nodeId === work.nodeId
            : this.workspaceOf(work) !== null && workspaces.has(this.workspaceOf(work)!);
          if (named) keys.add(key);
        }
      }
    }
    for (const key of keys) {
      const work = this.work.get(key);
      if (!work) continue;
      work.placement = undefined;
      this.evaluate(key, work);
    }
  }

  // ── Output ──────────────────────────────────────────────────────────────

  /** The owner's list now, at the count of changes it reflects. */
  snapshot(ownerUserId: string): Extract<RunningWorkFrameV1, { type: 'snapshot' }> {
    const scope = this.scopeOf(ownerUserId);
    return {
      protocol: RUNNING_WORK_PROTOCOL,
      epoch: this.epoch,
      seq: this.seqByScope.get(scope) ?? 0,
      type: 'snapshot',
      entries: [...(this.published.get(scope)?.values() ?? [])].map((entry) => ({ ...entry })),
    };
  }

  /** Sends the owner's snapshot now, then each change in order. */
  subscribe(ownerUserId: string, subscriber: RunningWorkSubscriber): () => void {
    const scope = this.scopeOf(ownerUserId);
    let set = this.subscribers.get(scope);
    if (!set) this.subscribers.set(scope, set = new Set());
    set.add(subscriber);
    this.deliver(subscriber, this.snapshot(ownerUserId));
    return () => {
      const current = this.subscribers.get(scope);
      if (!current?.delete(subscriber)) return;
      if (current.size === 0) this.subscribers.delete(scope);
    };
  }

  // ── Internals ───────────────────────────────────────────────────────────

  private scopeOf(ownerUserId: string): string {
    return this.options.ownerScoped() ? `u:${ownerUserId}` : DESKTOP_SCOPE;
  }

  private setOwnedCount(kind: OwnedCount, ownerUserId: string, nodeId: string, workspaceId: string | null, running: number): void {
    const key = workKey(this.scopeOf(ownerUserId), nodeId);
    const count = Math.max(0, Math.floor(running));
    let work = this.work.get(key);
    if (!work) {
      if (count === 0) return;
      work = this.create(key, ownerUserId, nodeId, workspaceId);
    }
    const byOwner = work.byOwner[kind];
    if (count > 0) byOwner.set(ownerUserId, count);
    else byOwner.delete(ownerUserId);
    let sum = 0;
    for (const value of byOwner.values()) sum += value;
    work[kind] = sum;
    if (workspaceId) work.workspaceHint = workspaceId;
    this.evaluate(key, work);
  }

  private create(key: string, ownerUserId: string, nodeId: string, workspaceHint: string | null): NodeWork {
    const work: NodeWork = {
      scope: key.slice(0, key.indexOf('\u0000')), ownerUserId, nodeId, subagents: 0, commands: 0,
      byOwner: { subagents: new Map(), commands: new Map() }, runs: new Set(),
      placement: undefined, workspaceHint, refused: undefined, published: null,
    };
    this.work.set(key, work);
    return work;
  }

  private workspaceOf(work: NodeWork): string | null {
    return work.placement ? work.placement.workspaceId : work.workspaceHint;
  }

  private place(work: NodeWork): NodePlacement | null {
    if (work.placement !== undefined) return work.placement;
    try {
      work.placement = this.options.resolvePlacement(work.nodeId);
    } catch (error) {
      this.options.onError?.('running work could not look a conversation up', error);
      // Unreadable now: shown where its facts say, and looked up again on the next change.
      return work.workspaceHint ? { workspaceId: work.workspaceHint, ownerUserId: null, live: true } : null;
    }
    return work.placement;
  }

  /** A check-in's conversation, fail closed; asked once per conversation. */
  private refusedNode(work: NodeWork): boolean {
    if (work.refused !== undefined) return work.refused;
    if (isCheckinNodeId(work.nodeId)) return (work.refused = true);
    try {
      work.refused = this.options.refuses?.(work.nodeId) ?? false;
    } catch (error) {
      this.options.onError?.('running work could not tell whether a conversation is a check-in', error);
      // Asked again on its next change.
      return true;
    }
    return work.refused;
  }

  /** Publish what changed for one conversation; forget it once nothing runs. */
  private evaluate(key: string, work: NodeWork): void {
    const running = work.subagents > 0 || work.commands > 0 || work.runs.size > 0;
    const placement = running && !this.refusedNode(work) ? this.place(work) : null;
    const shown = running && placement && placement.live
      && (!this.options.ownerScoped() || this.options.ownerMatches(placement.ownerUserId, work.ownerUserId));
    let next: RunningWorkEntryV1 | null = shown
      ? {
        nodeId: work.nodeId, workspaceId: placement!.workspaceId, subagents: work.subagents, workflows: work.runs.size,
        ...(work.commands > 0 ? { commands: work.commands } : {}),
      }
      : null;
    // Never on the wire: a window rejects a whole snapshot that holds one (parseRunningWorkFrame).
    if (next && !parseRunningWorkEntry(next)) {
      if (!work.invalidLogged) {
        work.invalidLogged = true;
        this.options.onError?.('running work left out a conversation its frames cannot carry', new Error(
          `node id length ${next.nodeId.length}, workspace id length ${next.workspaceId.length} (limit ${RUNNING_WORK_LIMITS.idLength})`,
        ));
      }
      next = null;
    }
    if (!running) this.work.delete(key);
    if (sameEntry(work.published, next)) {
      // Not shown now (gone, trashed, another owner's): it waits for no place.
      if (!next) this.overflow.get(work.scope)?.delete(key);
      return;
    }
    let list = this.published.get(work.scope);
    if (next) {
      if (!work.published && (list?.size ?? 0) >= RUNNING_WORK_LIMITS.entries) {
        let waiting = this.overflow.get(work.scope);
        if (!waiting) this.overflow.set(work.scope, waiting = new Set());
        waiting.add(key);
        return;
      }
      if (!list) this.published.set(work.scope, list = new Map());
      list.set(work.nodeId, next);
      work.published = next;
      this.emit(work.scope, { type: 'upsert', entry: { ...next } });
      return;
    }
    this.overflow.get(work.scope)?.delete(key);
    if (!work.published) return;
    list?.delete(work.nodeId);
    if (list?.size === 0) this.published.delete(work.scope);
    work.published = null;
    this.emit(work.scope, { type: 'remove', nodeId: work.nodeId });
    this.admitOverflow(work.scope);
  }

  /**
   * A place on a full list opened: the first conversation left off that is
   * still shown takes it. One that is not any more leaves the queue.
   */
  private admitOverflow(scope: string): void {
    const waiting = this.overflow.get(scope);
    if (!waiting) return;
    for (const key of [...waiting]) {
      waiting.delete(key);
      const work = this.work.get(key);
      if (!work) continue;
      this.evaluate(key, work);
      if (work.published || waiting.has(key)) break;
    }
    if (waiting.size === 0 && this.overflow.get(scope) === waiting) this.overflow.delete(scope);
  }

  private emit(scope: string, change: { type: 'upsert'; entry: RunningWorkEntryV1 } | { type: 'remove'; nodeId: string }): void {
    const seq = (this.seqByScope.get(scope) ?? 0) + 1;
    this.seqByScope.set(scope, seq);
    const frame = { protocol: RUNNING_WORK_PROTOCOL, epoch: this.epoch, seq, ...change } as RunningWorkFrameV1;
    for (const subscriber of [...(this.subscribers.get(scope) ?? [])]) this.deliver(subscriber, frame);
  }

  private deliver(subscriber: RunningWorkSubscriber, frame: RunningWorkFrameV1): void {
    try {
      subscriber(frame);
    } catch (error) {
      // One broken stream must not stop the others.
      this.options.onError?.('running work subscriber failed', error);
    }
  }
}

/** What the index listens to; the process-wide ones in server.ts. */
export interface RunningWorkSources {
  registry: Pick<BackgroundSubagentRegistry, 'subscribeRunning' | 'runningSnapshot'>;
  /** Background commands; server.ts connects it, cases about subagents and runs alone leave it out. */
  tasks?: Pick<BackgroundTaskRegistry, 'subscribe' | 'runningCounts'>;
  hub: Pick<WorkflowRunHub, 'subscribe' | 'liveRuns'>;
  structure: Pick<WorkspaceStructureEventBus, 'subscribe'>;
}

/**
 * Feed `index` from its sources: subscribe first, then seed it once with
 * what they hold now (the registries' running ids and commands, the hub's live runs), so
 * nothing between the two is missed; a repeated fact changes nothing.
 * Returns the disconnect.
 */
export function connectRunningWorkIndex(index: RunningWorkIndex, sources: RunningWorkSources): () => void {
  const disconnects = [
    sources.registry.subscribeRunning((ownerUserId, workspaceId, nodeId, runningIds) => {
      index.setSubagents(ownerUserId, nodeId, workspaceId, runningIds.length);
    }),
    ...(sources.tasks ? [sources.tasks.subscribe((ownerUserId, workspaceId, nodes) => {
      for (const [nodeId, tasks] of Object.entries(nodes)) {
        index.setCommands(ownerUserId, nodeId, workspaceId, tasks.filter(isBackgroundTaskRunning).length);
      }
    })] : []),
    sources.hub.subscribe((ownerUserId, run) => index.observeRun(ownerUserId, run)),
    sources.structure.subscribe({ send: (event) => index.structureChanged(event) }),
  ];
  for (const running of sources.registry.runningSnapshot()) {
    index.setSubagents(running.ownerUserId, running.nodeId, running.workspaceId, running.ids.length);
  }
  for (const running of sources.tasks?.runningCounts() ?? []) {
    index.setCommands(running.ownerUserId, running.nodeId, running.workspaceId, running.running);
  }
  for (const { ownerUserId, run } of sources.hub.liveRuns()) index.observeRun(ownerUserId, run);
  return () => { for (const disconnect of disconnects) disconnect(); };
}
