import { RUNNING_WORK_EVENT, parseRunningWorkFrame, type RunningWorkEntryV1 } from 'michi-shared';
import { useSyncExternalStore } from 'react';
import { backendEntityId } from '../config/backendIdentity';

/**
 * The running-work list each backend connection keeps (running_work frames
 * on its background feed, shared/src/runningWork.ts): the conversations
 * whose work goes on after their turn ended. One list per connection: a
 * snapshot replaces it, an upsert or remove changes one conversation.
 *
 * Whether a connection keeps a list is decided per feed attempt by its
 * first frame: a backend that keeps it sends the snapshot first; any other
 * first frame, or an attempt that ends before its first frame, means it
 * does not (an older backend), and the connection holds no list. A frame
 * that does not follow (another epoch, a skipped number) drops the list
 * until the next attempt's snapshot. An attempt that ends after its
 * snapshot keeps the list as its last word while the feed reconnects; the
 * next attempt's snapshot replaces it. A feed the window stops forgets its
 * connection.
 *
 * An attempt that fails or is refused before its first frame (a network
 * error, 401/403/404, 5xx) leaves the connection without a list too.
 *
 * serverRunningWorkNodeIds answers only while every connection with a feed,
 * and every connection the window's workspaces name
 * (requireRunningWorkConnections), holds a list; until then the window
 * works the set out itself (runningWork.ts). A transport that stops
 * forgets its connection (forgetRunningWorkConnection), also between
 * attempts. A leaf module: the feed parser (services/api/stream.ts) and the
 * background transport write here.
 */

interface ConnectionList {
  /** The feed attempt this state follows; frames of older attempts are ignored. */
  attempt: number;
  /** The attempt has delivered no frame yet. */
  awaitingFirstFrame: boolean;
  list: { epoch: string; seq: number; entries: Map<string, RunningWorkEntryV1> } | null;
}

export interface RunningWorkFeed {
  /**
   * One frame of the feed, before the feed routes it. True when it was a
   * running_work frame (consumed here); false for every other event.
   */
  frame(event: string, data: string): boolean;
  /** The attempt ended. `stopped`: the window let the feed go, rather than lost it. */
  close(stopped: boolean): void;
}

const connections = new Map<string, ConnectionList>();
const listeners = new Set<() => void>();
let attempts = 0;
/** Counts changes; each view below is worked out again once per change. */
let version = 0;
/** Connections the window's workspaces name: each must hold a list before the lists answer. */
let required: ReadonlySet<string> = new Set();

function changed(): void {
  version += 1;
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // A failing reader must not stop the feed.
    }
  }
}

function drop(state: ConnectionList): void {
  if (!state.list) return;
  state.list = null;
  changed();
}

function receive(state: ConnectionList, data: string): void {
  let value: unknown;
  try {
    value = JSON.parse(data);
  } catch {
    value = null;
  }
  const frame = parseRunningWorkFrame(value);
  const first = state.awaitingFirstFrame;
  state.awaitingFirstFrame = false;
  if (!frame) {
    // Unreadable: what the list holds can no longer be trusted.
    drop(state);
    return;
  }
  if (frame.type === 'snapshot') {
    state.list = { epoch: frame.epoch, seq: frame.seq, entries: new Map(frame.entries.map((entry) => [entry.nodeId, entry])) };
    changed();
    return;
  }
  const list = state.list;
  if (first || !list || list.epoch !== frame.epoch || frame.seq !== list.seq + 1) {
    drop(state);
    return;
  }
  list.seq = frame.seq;
  if (frame.type === 'upsert') {
    const before = list.entries.get(frame.entry.nodeId);
    list.entries.set(frame.entry.nodeId, frame.entry);
    if (!before || subagentsOnly(before) !== subagentsOnly(frame.entry)) changed();
    return;
  }
  if (list.entries.delete(frame.nodeId)) changed();
}

/** A background feed attempt of `connectionId` opened. */
export function openRunningWorkFeed(connectionId: string): RunningWorkFeed {
  const attempt = ++attempts;
  let state = connections.get(connectionId);
  if (!state) {
    state = { attempt, awaitingFirstFrame: true, list: null };
    connections.set(connectionId, state);
    changed();
  } else {
    // The last attempt's list stands until this one's first frame says otherwise.
    state.attempt = attempt;
    state.awaitingFirstFrame = true;
  }
  const current = (): ConnectionList | null => {
    const value = connections.get(connectionId);
    return value?.attempt === attempt ? value : null;
  };
  return {
    frame(event, data) {
      const owner = current();
      if (event !== RUNNING_WORK_EVENT) {
        if (owner?.awaitingFirstFrame) {
          owner.awaitingFirstFrame = false;
          // No snapshot first: this backend does not keep the list.
          drop(owner);
        }
        return false;
      }
      if (owner) receive(owner, data);
      return true;
    },
    close(stopped) {
      const owner = current();
      if (!owner) return;
      if (stopped) {
        connections.delete(connectionId);
        changed();
      } else if (owner.awaitingFirstFrame) {
        owner.awaitingFirstFrame = false;
        drop(owner);
      }
    },
  };
}

const NO_NODES: ReadonlySet<string> = Object.freeze(new Set<string>());

/** Its background subagents are all the work it is listed for: no workflow run, no command. */
function subagentsOnly(entry: RunningWorkEntryV1): boolean {
  return entry.workflows === 0 && !entry.commands;
}

/**
 * This window's ids of the listed conversations that `matches`, or null
 * while some connection with a feed holds no list.
 */
function listedIds(matches: (entry: RunningWorkEntryV1) => boolean): Set<string> | null {
  if (connections.size === 0) return null;
  for (const connectionId of required) if (!connections.get(connectionId)?.list) return null;
  const ids = new Set<string>();
  for (const [connectionId, state] of connections) {
    if (!state.list) return null;
    for (const entry of state.list.entries.values()) {
      if (!matches(entry)) continue;
      try {
        ids.add(backendEntityId(connectionId, entry.nodeId));
      } catch {
        // An id that names another connection's node marks no row of this one.
      }
    }
  }
  return ids;
}

/** A view of the lists, worked out once per change and the same Set while its members stay. */
function view<T extends ReadonlySet<string> | null>(work: () => T): () => T {
  let at = -1;
  let value: T;
  return () => {
    if (at === version) return value;
    at = version;
    const next = work();
    if (next === null || value === undefined || value === null
      || next.size !== value.size || [...next].some((id) => !value!.has(id))) {
      value = (next !== null && next.size === 0 ? NO_NODES : next) as T;
    }
    return value;
  };
}

/**
 * This window's ids (backendEntityId) of the conversations the backends
 * list as running, or null while some connection with a feed holds no list
 * (an older backend, a feed not past its first frame, a dropped list). The
 * same Set until a conversation joins or leaves, so useSyncExternalStore
 * can read it.
 */
export const serverRunningWorkNodeIds: () => ReadonlySet<string> | null = view(() => listedIds(() => true));

/**
 * Of those, the ones listed for their background subagents alone (no
 * workflow run); empty while there is no list.
 */
export const serverSubagentOnlyNodeIds: () => ReadonlySet<string> = view(() => listedIds(subagentsOnly) ?? NO_NODES);

/**
 * The connections the window's workspaces name (and the local one). While
 * one of them holds no list (its feed has not opened yet, or keeps none),
 * the lists do not answer.
 */
export function requireRunningWorkConnections(connectionIds: Iterable<string>): void {
  const next = new Set(connectionIds);
  if (next.size === required.size && [...next].every((id) => required.has(id))) return;
  required = next;
  changed();
}

/** The connection's background transport stopped: its list goes, whatever attempt was last. */
export function forgetRunningWorkConnection(connectionId: string): void {
  if (connections.delete(connectionId)) changed();
}

export function subscribeRunningWork(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** serverRunningWorkNodeIds, re-read whenever it may have changed. */
export function useServerRunningWorkNodeIds(): ReadonlySet<string> | null {
  return useSyncExternalStore(subscribeRunningWork, serverRunningWorkNodeIds, serverRunningWorkNodeIds);
}

/** serverSubagentOnlyNodeIds, re-read whenever it may have changed. */
export function useServerSubagentOnlyNodeIds(): ReadonlySet<string> {
  return useSyncExternalStore(subscribeRunningWork, serverSubagentOnlyNodeIds, serverSubagentOnlyNodeIds);
}

/**
 * The connection's entries, by the backend's node id.
 * @testonly
 */
export function runningWorkEntries(connectionId: string): RunningWorkEntryV1[] | null {
  const list = connections.get(connectionId)?.list;
  return list ? [...list.entries.values()] : null;
}

/**
 * Forget every connection and listener between test cases.
 * @testonly
 */
export function resetRunningWorkStore(): void {
  connections.clear();
  listeners.clear();
  attempts = 0;
  required = new Set();
  version += 1;
}
