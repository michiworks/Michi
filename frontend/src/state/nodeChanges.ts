import type { ChatAction, ChatNodeState } from './chatTypes';

type Nodes = Record<string, ChatNodeState>;

/**
 * The node ids `reduceNodes(nodes, action)` can change: every id whose entry
 * it may replace, add or remove. Null when the action can change any node,
 * so a caller compares the whole maps instead.
 *
 * A wrong list loses updates (a pane misses a change), so each action type is
 * decided here, and a new one fails to compile until it is. Name more ids
 * than change, never fewer. NodeChangeTracker checks the lists against the
 * full comparison in tests (and with the dev self-check on).
 */
export function touchedNodeIds(action: ChatAction): readonly string[] | null {
  switch (action.type) {
    // Every chat node with an unseen completion.
    case 'mark-all-read':
      return null;
    // The parent's spawn chip and the spawned nodes.
    case 'agent-spawn':
      return [action.parentNodeId, ...action.nodes.map((spawned) => spawned.nodeId)];
    case 'clear-positions':
      return action.nodeIds;
    // applyTreeMessages: the nodes given bodies, and those whose pages carry deferred fields.
    case 'messages-loaded':
      return [...action.nodeIds, ...Object.keys(action.messagesByNode), ...(action.pages ?? []).map((page) => page.nodeId)];
    // One node each: the action's own (a parent a create reads is not written).
    case 'create':
    case 'set-permission-mode':
    case 'set-ultracode':
    case 'set-service-tier':
    case 'bind-chat':
    case 'unbind-chat':
    case 'user-send':
    case 'chunk':
    case 'steering-report':
    case 'steer-accepted':
    case 'queue-steering':
    case 'thought':
    case 'plan':
    case 'tool-call':
    case 'tool-call-update':
    case 'image-block':
    case 'chat-blocks':
    case 'done':
    case 'recover-original-result':
    case 'error-recovery':
    case 'error':
    case 'observer-turn-start':
    case 'turn-start-metadata':
    case 'apply-seq':
    case 'active-turn':
    case 'apply-background-seq':
    case 'block-reset':
    case 'realign-assistant-id':
    case 'history-page-loaded':
    case 'tool-calls-loaded':
    case 'retry-trim':
    case 'heartbeat':
    case 'set-minimized':
    case 'set-position':
    case 'consume-links':
    case 'forget-consumed-link':
    case 'create-digest':
    case 'digest-started':
    case 'digest-chunk':
    case 'digest-thought':
    case 'digest-status':
    case 'digest-generated':
    case 'digest-error':
    case 'digest-set-prompt':
    case 'digest-viewed':
    case 'node-viewed':
    case 'unread-on-open-shown':
    case 'set-title':
    case 'set-branch-overview':
    case 'rename-node':
    case 'pin-node':
    case 'unpin-node':
    case 'set-follow-ups':
    case 'visible-response-complete':
    case 'follow-ups-status':
    case 'command-result':
    case 'session-state':
    case 'set-commands':
    case 'set-current-mode':
    case 'set-pane-width':
    case 'permission-request':
    case 'permission-resolved':
    case 'user-input-request':
    case 'user-input-resolved':
    case 'subagent-list-update':
    case 'subagent-tool-activity':
    case 'background-subagents-ended':
    case 'context-usage':
    case 'usage-summary':
    case 'cancel-phase':
    case 'optimistic-cancel':
    case 'compaction':
    case 'runtime-activity':
    case 'cancel-recovery':
    case 'warning':
    case 'mcp-server-error':
    case 'set-composer-draft':
    case 'append-composer-line':
    case 'add-comment':
    case 'edit-comment':
    case 'remove-comment':
    case 'clear-comments':
    case 'queue-message':
    case 'dequeue-message':
    case 'flush-queue':
    case 'mark-queue-errored':
    case 'resume-queue':
      return [action.nodeId];
    default: {
      const unknown: never = action;
      void unknown;
      return null;
    }
  }
}

/** Every id whose entry differs between `prev` and `next` (added, replaced or removed). */
export function diffNodeIds(prev: Nodes, next: Nodes): Set<string> {
  const changed = new Set<string>();
  if (prev === next) return changed;
  for (const id of Object.keys(prev)) {
    if (prev[id] !== next[id]) changed.add(id);
  }
  for (const id of Object.keys(next)) {
    if (!(id in prev)) changed.add(id);
  }
  return changed;
}

declare global {
  interface Window {
    /**
     * Dev builds only: every N commits the chat store re-derives its node
     * status index from the whole nodes map and logs a difference, and every
     * commit compares its changed-node lists with the full comparison. Unset
     * or 0 is off; production builds never read it.
     */
    __MICHI_NODE_INDEX_SELF_CHECK__?: number;
  }
}

/** The dev self-check interval in commits (0: off). Always 0 in production builds. */
export function nodeIndexSelfCheckInterval(): number {
  if (!import.meta.env.DEV || typeof window === 'undefined') return 0;
  const every = window.__MICHI_NODE_INDEX_SELF_CHECK__;
  return typeof every === 'number' && every >= 1 ? Math.floor(every) : 0;
}

/** Tests throw on a missed change; the dev self-check logs it. Production never checks. */
function checkMode(): 'throw' | 'log' | null {
  if (!import.meta.env.DEV) return null;
  if (import.meta.env.MODE === 'test') return 'throw';
  return nodeIndexSelfCheckInterval() > 0 ? 'log' : null;
}

/** What NodeChangeTracker.take found: the changed ids, and whether it compared the whole maps. */
interface NodeChanges {
  ids: Set<string>;
  full: boolean;
}

/**
 * Which nodes changed since a base map, without comparing whole maps when it
 * can tell. Each dispatch notes the ids its action touches (touchedNodeIds);
 * any other write to the nodes map (hydration, installs, trash, moves) shows
 * up as a map the notes do not lead to, and the next `take` falls back to
 * comparing the whole maps, as it does for an action that names no ids.
 */
export class NodeChangeTracker {
  private base: Nodes;
  /** The map the noted dispatches lead to. */
  private head: Nodes;
  /** Ids the noted dispatches touched since the base; null when one could not tell. */
  private touched: Set<string> | null = new Set();

  constructor(nodes: Nodes) {
    this.base = nodes;
    this.head = nodes;
  }

  /** The map the changes are counted from. */
  get from(): Nodes {
    return this.base;
  }

  /** A dispatch took `previous` to `next`, changing at most `touched` (null: any node). */
  note(previous: Nodes, next: Nodes, touched: readonly string[] | null): void {
    if (previous === next) return;
    if (this.head !== previous || touched === null) this.touched = null;
    else if (this.touched) for (const id of touched) this.touched.add(id);
    this.head = next;
  }

  /**
   * The ids whose entries differ between the base and `current`, and whether
   * they come from comparing the whole maps; `current` becomes the base.
   */
  take(current: Nodes): NodeChanges {
    const base = this.base;
    const touched = this.touched;
    let changes: NodeChanges;
    if (current === base) {
      changes = { ids: new Set(), full: false };
    } else if (touched && this.head === current) {
      let ids = new Set<string>();
      for (const id of touched) if (base[id] !== current[id]) ids.add(id);
      const mode = checkMode();
      if (mode) ids = checkedAgainstFullDiff(ids, diffNodeIds(base, current), mode);
      changes = { ids, full: false };
    } else {
      changes = { ids: diffNodeIds(base, current), full: true };
    }
    this.base = current;
    this.head = current;
    this.touched = new Set();
    return changes;
  }
}

/** `targeted` when it holds every id of the full comparison; otherwise reports the missed ids and returns `full`. */
function checkedAgainstFullDiff(targeted: Set<string>, full: Set<string>, mode: 'throw' | 'log'): Set<string> {
  const missed = [...full].filter((id) => !targeted.has(id));
  if (missed.length === 0) return targeted;
  const message = `[nodeChanges] a dispatch changed nodes its action did not name (touchedNodeIds): ${missed.join(', ')}`;
  if (mode === 'throw') throw new Error(message);
  console.error(message);
  return full;
}
