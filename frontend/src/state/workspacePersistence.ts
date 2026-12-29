import { probeBackendHealth } from '../services/api/backendReachability';
import { clearRemoteRecoveryIssue, markRemoteRecoveryRetrying, reportRemoteRecoveryFailure, REMOTE_WORKSPACE_RETRY_EVENT } from './remoteRecovery';
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import {
  fetchAllWorkspacesMeta,
  fetchPersistenceCapabilities,
  applyWorkspaceCommands,
  listBackendConnections,
} from '../services/api';
import type { PersistenceCapabilities, WorkspaceCommand } from '../services/api';
import { findTreeIdForNode } from './tree';
import {
  hydrateBackendWorkspaces,
  hydrateSavedState,
  applyTreeMessages,
  buildMessagesByNode,
  STATE_SCHEMA_VERSION,
  type HydratedState,
  type SavedState,
} from './chatHydration';
import type { TrashOperation, TrashPlan } from 'michi-shared';
import { noteServerAttentionCapabilities } from '../services/serverAttentionStore';
import type { ChatNodeState, Project } from './chatTypes';
import {
  rebaseOnAdoption,
  type AdoptionRebase,
  type StructureAdoption,
} from './structureAdoption';
import type { StructureEditGuards } from './structureMerge';
import { sameTrashOperation, trashAdoption, type AppliedTrashOperation } from './trashOperations';
import { sleep } from '../utils/sleep';
import { serializedEdgeId } from './edgeIds';
import { firstLiveUserWorkspaceId, isSystemWorkspace } from './assistant/systemWorkspace';
import { startupMarkOnce } from '../services/startupTrace';
import { WorkspaceSyncQueue } from './workspaceSyncQueue';
import {
  COMMAND_CONFLICT_NOTICE_AFTER_MS,
  DEFAULT_MAX_COMMANDS_PER_BATCH,
  chunkWorkspaceCommands,
  classifyCommandFailure,
  commandRetryDelay,
  smallerCommandLimit,
  type CommandFailure,
} from './workspaceCommandBatches';
import {
  clearWorkspaceSyncNotice,
  requestWorkspaceStructureRead,
  showWorkspaceSyncNotice,
} from './workspaceSyncNotices';
import type { WorkspaceStructureChange } from 'michi-shared';
import { backendEntityId, namesRemoteEntity, remoteEntityIdentity, serverEntityId } from '../config/backendIdentity';
import { backendRequestOptions } from '../services/api/backendRequest';
import { supportsArtifactWriteAnswers, supportsTrashOperations, supportsWorkspaceWrites, workspaceCommandsBody, type WorkspaceCommandsAnswer } from '../services/api/persistence';
import { assertNever } from '../utils/assertNever';
import {
  BACKEND_CONNECTION_UNAVAILABLE,
  backendConnectionProvisional,
  confirmBackendConnection,
  markBackendConnectionProvisional,
  backendConnectionGeneration,
  backendConnectionUnavailable,
  markBackendConnectionReady,
  markBackendConnectionUnavailable,
  whenBackendConnectionConfirmed,
} from '../config/backendConnectionState';
import type { TreeMessagePage } from '../services/api';
import { fetchTreeFirstPage, treeFirstPage, type TreeMessageRequests } from './treeMessageRequests';
import { isPhoneLayout } from '../hooks/usePhoneLayout';
import {
  defaultRemoteSnapshotCache,
  type CachedRemoteConnection,
  type CachedRemoteSnapshot,
  type RemoteSnapshotCache,
} from './remoteSnapshotCache';
import { installMatchingPage, mergeFreshOverCached, pageBehindNodes, pageShowable, retainUnlistedThreads, type CachedOrigin } from './remoteCacheMerge';
import { markRemoteFirstPaint, resetRemoteFirstPaint } from './remoteFirstPaint';
import { localFirstScreenNodeIds, rememberedPaneNodeIds, rememberedPaneTreeIds } from './paneStorage';
import { isFirstScreenSnapshot, markStructurePartial } from './structureCompleteness';
import {
  connectionRevision,
  isLocalProject,
  LOCAL_BACKEND_CONNECTION_ID,
  projectConnectionId,
  setKnownBackendConnections,
  workspaceBackendApiBase,
  type BackendConnectionSummary,
} from '../config/backendConnections';
import {
  serializeNodeRow,
  workspaceFieldValues,
  treeFieldValues,
  workspaceRowKey,
  treeRowKey,
  edgeRowKey,
  contextRowKey,
  serializedComposerDraft,
} from './workspacePersistenceRows';
import {
  UNANSWERED,
  UNANSWERED_COLUMN,
  WORKSPACE_FIELD_COLUMNS,
  TREE_FIELD_COLUMNS,
  NODE_FIELD_COLUMNS,
  NODE_STRUCTURE_COLUMNS,
  confirmFields,
  carriedFields,
  fieldEdited,
  noteHeld,
  noteProjectHeld,
  noteDurableViewedAt,
  noteDurableSeenCompletion,
  rememberConfirmedDelete,
  writeRefs,
  NODE_PATCH_NOT_PROJECTED,
  type FieldConfirmations,
  type UnwrittenRows,
} from './workspacePersistenceConfirmations';
import {
  emptyWorkspaceDirtyDelta,
  backendInstallLanded,
  rememberBackendInstalled,
  withoutBackendInstalled,
  commandsDelta,
  deltaIsEmpty,
  pendingThatWrites,
  nodeCommandPatch,
  changedNodeFields,
  changedFields,
  workspaceWrite,
  treeWrite,
  buildExplicitWorkspaceCommands,
  mergeWorkspaceDirtyDelta,
  accumulateWorkspaceDirtyDelta,
  type WorkspaceDirtyDelta,
  type BackendInstalledEntities,
  type PendingBackendDeletes,
  type ExplicitCommandBatch,
  type ConfirmedRows,
} from './workspacePersistenceDelta';

/** Prefix for per-user namespaced workspace state keys. */
export const STATE_KEY_PREFIX = 'michi:v1:state:';

/** Legacy shared key used before per-user namespacing. Kept for migration + signOut cleanup. */
export const LEGACY_STATE_KEY = 'michi:v1:state';

/** Key set to '1' after the one-time localStorage-to-SQLite migration completes. */
export const MIGRATED_KEY = 'michi:migrated';

/** Build the per-user localStorage key for workspace state. */
export function buildStateKey(userId: string): string {
  return `${STATE_KEY_PREFIX}${userId}`;
}

// ── Per-project scoped localStorage layout ─────────────────────────────────
// Old layout: a single key (baseKey) holding {version, projects, activeProjectId, nodes}.
// New layout: a small index key + one blob per project, so a dirty tick only
// re-serializes the projects that actually changed.
//   `${baseKey}:index`   -> { version, activeProjectId, projectIds: string[] }
//   `${baseKey}:p:<id>`  -> { project: Project, nodes: Record<nodeId, ChatNodeState> }
// baseKey is `michi:v1:state:<userId>` (per-user) or `michi:v1:state` (legacy),
// so both derived keys start with STATE_KEY_PREFIX and are cleared by signOut.

interface StateIndex {
  version: number;
  activeProjectId: string | null;
  projectIds: string[];
}

/** localStorage key for the per-user/legacy state index. */
export function stateIndexKey(baseKey: string): string {
  return `${baseKey}:index`;
}

/** Remove the legacy durable chat mirror after backend v2 hydration succeeds.
 *  Also vacuums orphaned keys: old schema versions, stale per-window active
 *  project entries, and project blobs not referenced by the current index. */
export function clearDurableLocalStorageMirror(baseKey: string): void {
  try {
    const rawIndex = window.localStorage.getItem(stateIndexKey(baseKey));
    if (rawIndex) {
      const parsed = JSON.parse(rawIndex) as Partial<StateIndex>;
      for (const projectId of parsed.projectIds ?? []) {
        window.localStorage.removeItem(stateProjectKey(baseKey, projectId));
      }
    }
    window.localStorage.removeItem(stateIndexKey(baseKey));
    window.localStorage.removeItem(baseKey);

    // Vacuum: remove orphaned michi:* keys that accumulate over time.
    vacuumOrphanedKeys(baseKey);
  } catch {
    // Storage can be unavailable in private browsing; backend state remains authoritative.
  }
}

/**
 * Remove localStorage keys that are no longer referenced:
 * - Old schema version blobs (any `michi:v1:state*` key not under the current baseKey)
 * - Orphaned per-window active-project keys (keep the 3 most recent)
 * - The legacy shared blob if a per-user key was in use
 */
function vacuumOrphanedKeys(baseKey: string): void {
  const ls = window.localStorage;
  const winKeys: string[] = [];

  for (let i = ls.length - 1; i >= 0; i--) {
    const key = ls.key(i);
    if (!key || !key.startsWith('michi:')) continue;

    // Remove project/index blobs from a DIFFERENT base namespace (old user ids,
    // old schema versions). Current baseKey's children were already cleared above.
    if (
      key.startsWith(STATE_KEY_PREFIX) &&
      !key.startsWith(baseKey) &&
      key !== LEGACY_STATE_KEY &&
      key !== MIGRATED_KEY
    ) {
      ls.removeItem(key);
      continue;
    }

    // Collect per-window keys for pruning.
    if (key.includes(':win:') && key.endsWith(':activeProject')) {
      winKeys.push(key);
    }
  }

  // Keep only the 3 most recently written window keys (they're tiny but unbounded).
  if (winKeys.length > 3) {
    winKeys.sort();
    for (let i = 0; i < winKeys.length - 3; i++) {
      ls.removeItem(winKeys[i]);
    }
  }

  // Legacy shared blob: if a per-user namespace was active, the shared one is stale.
  if (baseKey !== LEGACY_STATE_KEY) {
    ls.removeItem(LEGACY_STATE_KEY);
  }
}

/** localStorage key for a single project's blob. */
export function stateProjectKey(baseKey: string, projectId: string): string {
  return `${baseKey}:p:${projectId}`;
}

/** localStorage key for a single window's active project id. */
export function activeProjectKey(baseKey: string, windowId: string): string {
  const ns = baseKey || LEGACY_STATE_KEY;
  return `${ns}:win:${windowId}:activeProject`;
}

export function readActiveProjectId(
  baseKey: string,
  windowId: string,
  legacy: string | null,
): string | null {
  if (typeof window === 'undefined') return legacy;
  const v = window.localStorage.getItem(activeProjectKey(baseKey, windowId));
  return v !== null ? v : legacy;
}

export function writeActiveProjectId(
  baseKey: string,
  windowId: string,
  projectId: string | null,
): void {
  if (typeof window === 'undefined') return;
  try {
    if (projectId === null) {
      window.localStorage.removeItem(activeProjectKey(baseKey, windowId));
    } else {
      window.localStorage.setItem(activeProjectKey(baseKey, windowId), projectId);
    }
  } catch {
    // Best effort: private browsing / quota errors should not break app state.
  }
}

const EMPTY_HYDRATED: HydratedState = { projects: [], activeProjectId: null, nodes: {} };

/**
 * The workspace a window opens on: its preference when loaded and not the
 * assistant's hidden system workspace (kept even trashed or archived, as a
 * running window keeps it), else the first live user workspace.
 * A preference not loaded (yet: typically a remote workspace whose snapshot
 * has not landed) comes back as `pendingPreferredId`, to restore once it does.
 */
export function resolveOpenableWorkspace(
  projects: readonly Project[],
  preferred: string | null,
): { activeId: string | null; pendingPreferredId: string | null } {
  const saved = preferred ? projects.find((project) => project.id === preferred) : undefined;
  if (saved && !isSystemWorkspace(saved)) return { activeId: saved.id, pendingPreferredId: null };
  return { activeId: firstLiveUserWorkspaceId(projects), pendingPreferredId: saved ? null : preferred };
}

/**
 * Remote content is never restored from this localStorage mirror. A reload
 * may show a remote workspace from the remote snapshot cache
 * (remoteSnapshotCache.ts, revision-checked), but only read-only: its
 * connection stays provisional, writes to it wait, and it becomes
 * authoritative only once the connection itself answers, whose metadata then
 * replaces the cached copy (remoteCacheMerge.ts).
 */
function localOnlySavedState(state: SavedState): SavedState {
  const projects = state.projects.filter(isLocalProject);
  const ids = new Set(projects.map(project => project.id));
  return {
    ...state, projects,
    activeProjectId: ids.has(state.activeProjectId ?? '') ? state.activeProjectId : null,
    nodes: Object.fromEntries(Object.entries(state.nodes).filter(([, node]) => ids.has(node.projectId))),
  };
}

/**
 * Backoff between hydration reachability retries while the backend is still
 * starting. Short enough that a cold start feels instant once the backend
 * binds; the loop only runs while every probe is rejecting.
 */
export const HYDRATION_RETRY_DELAY_MS = 250;
export const REMOTE_HYDRATION_RETRY_INITIAL_MS = 1_000;
export const REMOTE_HYDRATION_RETRY_MAX_MS = 15_000;
const REMOTE_HYDRATION_TIMEOUT_MS = 8_000;
/**
 * How long the hydration barrier waits for the active tree's message bodies
 * before painting with placeholders. The eager load exists to avoid a
 * placeholder→content flicker on first paint; a local ~5MB tree answers in
 * well under this budget, so the common case still paints real messages. A
 * slow answer (large tree, cold disk) hands the tree to the lazy loader
 * instead of holding the whole UI behind "loading workspaces…".
 */
export const ACTIVE_TREE_EAGER_BUDGET_MS = 750;

/**
 * Read the raw (pre-hydration) SavedState from localStorage. Prefers the new
 * per-project layout (index + per-project blobs) and falls back to the legacy
 * single-key blob. Returns null when nothing is stored. Does NOT run
 * hydrateSavedState — `readLocalStorageState` wraps the result for live state.
 */
export function readLocalStoragePayload(userId?: string): SavedState | null {
  if (typeof window === 'undefined') return null;
  const baseKey = userId ? buildStateKey(userId) : LEGACY_STATE_KEY;

  const rawIndex = window.localStorage.getItem(stateIndexKey(baseKey));
  if (rawIndex) {
    try {
      const index = JSON.parse(rawIndex) as StateIndex;
      const projects: SavedState['projects'] = [];
      const nodes: SavedState['nodes'] = {};
      for (const pid of index.projectIds ?? []) {
        const rawBlob = window.localStorage.getItem(stateProjectKey(baseKey, pid));
        if (!rawBlob) continue; // tolerate a missing / half-written blob
        try {
          const blob = JSON.parse(rawBlob) as { project: SavedState['projects'][number]; nodes: SavedState['nodes'] };
          if (!blob || !blob.project) continue;
          if (!isLocalProject(blob.project)) {
            window.localStorage.removeItem(stateProjectKey(baseKey, pid));
            continue;
          }
          projects.push(blob.project);
          // node ids are unique across projects by invariant, so no key collision
          Object.assign(nodes, blob.nodes ?? {});
        } catch {
          continue; // tolerate a corrupt blob, same as a missing one
        }
      }
      return {
        version: index.version ?? STATE_SCHEMA_VERSION,
        projects,
        activeProjectId: index.activeProjectId ?? null,
        nodes,
      };
    } catch {
      // Malformed index — fall through to the legacy single-key layout.
    }
  }

  // Legacy single-key layout. Per-user falls back to the shared legacy key,
  // matching the prior readLocalStorageState behavior.
  const rawSingle =
    window.localStorage.getItem(baseKey) ??
    (userId ? window.localStorage.getItem(LEGACY_STATE_KEY) : null);
  if (!rawSingle) return null;
  try {
    const state = localOnlySavedState(JSON.parse(rawSingle) as SavedState);
    window.localStorage.setItem(baseKey, JSON.stringify(state));
    if (userId) window.localStorage.removeItem(LEGACY_STATE_KEY);
    return state;
  } catch {
    return null;
  }
}

export function readLocalStorageState(userId?: string): HydratedState {
  const payload = readLocalStoragePayload(userId);
  if (!payload) return EMPTY_HYDRATED;
  return hydrateSavedState(payload);
}

export const readInitialHydrated = readLocalStorageState;

/** A noted install that still hasn't landed after this many scans is let go. */
const BACKEND_INSTALL_MAX_MISSES = 20;

/** A structure read takes well under this: how long a committed trash operation is applied to one begun before it. */
const TRASH_OPERATION_REPLAY_MS = 60_000;

/** Why a workspace's pending writes are not being sent right now. */
interface WorkspaceSyncState {
  /** Consecutive transient failures (network, 5xx, 408, 429, 409). */
  failures: number;
  /** Not sent again before this (Date.now()). */
  retryAt: number;
  /** When the current run of conflicts (409) began. */
  conflictSince?: number;
  /** The backend refused these writes outright: not sent until the user retries. */
  blocked?: string;
}

/** Artifacts named here and not yet written under that name, kept per workspace (noteArtifactNamed). */
const OWN_ARTIFACT_NAMES_KEPT = 500;
/** Free names one of those tries after its own was answered name-taken (keepOwnArtifactNamed). */
const OWN_ARTIFACT_RENAME_TRIES = 3;
/** Server errors a read's probe meets in the chunks carrying it before it is dropped (dropFailedProbes). */
const PROBE_SERVER_ERRORS_KEPT = 2;

/** Chromium queues at most 64 KiB of beacons per page; leave room for headers. */
const BEACON_BUDGET_BYTES = 60 * 1024;
const BEACON_COMMANDS_PER_CHUNK = 100;

/** The connection a remote entity id names, or null (local, or not an entity id). */
function remoteConnectionOf(id: string | null | undefined): string | null {
  if (!id) return null;
  try { return remoteEntityIdentity(id)?.connectionId ?? null; } catch { return null; }
}

/** Run off the boot path: cache writes clone and measure megabytes. */
function runWhenIdle(work: () => void): void {
  if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(() => work(), { timeout: 2000 });
  } else {
    setTimeout(work, 0);
  }
}

/** The thread to read first for a remote workspace before its metadata answers. */
function bootTreeFor(cached: CachedRemoteConnection | null, workspaceId: string, connectionId: string): string | null {
  const viewed = cached?.activeTrees[workspaceId];
  if (viewed) return viewed;
  for (const raw of cached?.snapshot?.workspaces ?? []) {
    const row = raw as { workspace?: { id?: unknown; active_tree_id?: unknown } } | null;
    const id = typeof row?.workspace?.id === 'string' ? row.workspace.id : null;
    if (!id) continue;
    try {
      if (backendEntityId(connectionId, id) !== workspaceId) continue;
      const tree = row!.workspace!.active_tree_id;
      return typeof tree === 'string' && tree ? backendEntityId(connectionId, tree) : null;
    } catch { continue; }
  }
  // No copy: this window's pane slots name the thread when there was only one.
  const remembered = rememberedPaneTreeIds(workspaceId);
  return remembered.length === 1 ? remembered[0] : null;
}

/** How long boot waits on the (local) connection list to check a cached copy's revision. */
const CACHED_BOOT_DISCOVERY_WAIT_MS = 300;

/** `maxCommandsPerBatch` from /persistence/capabilities; older backends omit it. */
function advertisedBatchLimit(capabilities: unknown): number | undefined {
  const value = (capabilities as { maxCommandsPerBatch?: unknown } | null)?.maxCommandsPerBatch;
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/**
 * What `connectionId` advertises (GET /persistence/capabilities), into the
 * window's maps: its batch size, whether it answers skipped artifact writes,
 * and whether it takes creates and patches of workspaces and trees, and trash operations.
 */
function learnCapabilities(
  batchLimits: Map<string, number>, artifactWriteAnswers: Map<string, boolean>, workspaceWrites: Map<string, boolean | 'ask'>,
  trashOperations: Map<string, boolean>, connectionId: string, capabilities: PersistenceCapabilities,
): void {
  const limit = advertisedBatchLimit(capabilities);
  if (limit !== undefined) batchLimits.set(connectionId, limit);
  artifactWriteAnswers.set(connectionId, supportsArtifactWriteAnswers(capabilities));
  workspaceWrites.set(connectionId, supportsWorkspaceWrites(capabilities));
  trashOperations.set(connectionId, supportsTrashOperations(capabilities));
}

/**
 * Read `connectionId`'s capabilities, one read at a time (`reads`), and
 * `learn` them; undefined when it did not answer. A read dropped from
 * `reads` while in flight (the window forgot the connection's capabilities)
 * is not learned: it may be of the backend that was there before.
 */
function readCapabilities(
  reads: Map<string, Promise<PersistenceCapabilities | undefined>>, connectionId: string,
  learn: (capabilities: PersistenceCapabilities) => void,
): Promise<PersistenceCapabilities | undefined> {
  const asking = reads.get(connectionId);
  if (asking) return asking;
  const ask = async (): Promise<PersistenceCapabilities | undefined> => {
    try {
      return await fetchPersistenceCapabilities(connectionId, { configureTransport: false });
    } catch {
      return undefined;
    }
  };
  const read = ask().then((capabilities) => {
    if (reads.get(connectionId) === read) {
      reads.delete(connectionId);
      if (capabilities) learn(capabilities);
    }
    return capabilities;
  });
  reads.set(connectionId, read);
  return read;
}

interface UseWorkspacePersistenceArgs {
  projects: Project[];
  activeProjectId: string | null;
  nodes: Record<string, ChatNodeState>;
  /** Monotonic structural channel version; high-frequency stream events keep it stable. */
  structureVersion: number;
  /**
   * The ref behind `structureVersion`: an install advances it like every other
   * structural write, so structural selectors read the installed nodes.
   * Optional for tests that mount the hook directly.
   */
  structureVersionRef?: MutableRefObject<number>;
  hydrated: boolean;
  nodesRef: MutableRefObject<Record<string, ChatNodeState>>;
  setProjects: Dispatch<SetStateAction<Project[]>>;
  setActiveProjectId: Dispatch<SetStateAction<string | null>>;
  setNodes: Dispatch<SetStateAction<Record<string, ChatNodeState>>>;
  setHydrated: Dispatch<SetStateAction<boolean>>;
  /** Authenticated user ID used to locate a pre-v2 localStorage migration payload. */
  userId?: string;
  /** Stable per-window id used to resolve activeProjectId during async hydration. */
  windowId?: string;
  /**
   * Held true by destructive async actions while they await a backend purge
   * endpoint. The 2s command flush inspects this so structural commands do not
   * race the explicit DELETE.
   * Optional for backwards compat with tests that mount the hook directly.
   */
  syncPausedRef?: MutableRefObject<boolean>;
  /** Draft edits bypass the structural channel; dispatch records changed node IDs here. */
  dirtyDraftNodeIdsRef?: MutableRefObject<Set<string>>;
  /** The provider's tree read pool: boot hands it the visible remote thread's read. Stable. */
  treeMessageRequests?: TreeMessageRequests;
  /** Where remote copies are kept: IndexedDB by default where available; null keeps none. */
  remoteSnapshotCache?: RemoteSnapshotCache | null;
}

export function useWorkspacePersistence({
  projects,
  activeProjectId,
  nodes,
  structureVersion,
  structureVersionRef,
  hydrated,
  nodesRef,
  setProjects,
  setActiveProjectId,
  setNodes,
  setHydrated,
  userId,
  windowId,
  syncPausedRef,
  dirtyDraftNodeIdsRef,
  treeMessageRequests,
  remoteSnapshotCache,
}: UseWorkspacePersistenceArgs) {
  const [hydrationError, setHydrationError] = useState<string | null>(null);
  const retryHydrationRef = useRef<(() => void) | null>(null);
  const retryHydration = useCallback(() => {
    // An in-flight read cannot be restarted here; reload is the slow-load escape.
    if (retryHydrationRef.current) retryHydrationRef.current();
    else window.location.reload();
  }, []);
  // Compute the localStorage key used only for one-time migration and cleanup.
  const storageKey = userId ? buildStateKey(userId) : LEGACY_STATE_KEY;
  const storageKeyRef = useRef(storageKey);
  storageKeyRef.current = storageKey;
  const remoteCacheRef = useRef<RemoteSnapshotCache | null>(null);
  remoteCacheRef.current = remoteSnapshotCache === undefined ? defaultRemoteSnapshotCache() : remoteSnapshotCache;
  const treeRequestsRef = useRef(treeMessageRequests);
  treeRequestsRef.current = treeMessageRequests;
  const userIdRef = useRef(userId);
  userIdRef.current = userId;
  // The saved revision of each remote connection hydration knows (cache stamps).
  const connectionRevisionsRef = useRef(new Map<string, string>());
  const resolveActiveProjectForWindow = (legacy: string | null): string | null =>
    windowId ? readActiveProjectId(storageKeyRef.current, windowId, legacy) : legacy;

  // One-shot migration: if the legacy shared key has data and the per-user key
  // does not, copy the legacy data into the per-user slot (idempotent — guard
  // prevents repeated copies). Then record michi:migrated = '1' so that
  // signOutAndReset() knows to clean it up on the next sign-out.
  useEffect(() => {
    if (!userId) return;
    const perUserKey = buildStateKey(userId);
    const alreadyMigrated = window.localStorage.getItem(MIGRATED_KEY) === '1';
    if (alreadyMigrated) return;
    const legacyRaw = window.localStorage.getItem(LEGACY_STATE_KEY);
    const perUserRaw = window.localStorage.getItem(perUserKey);
    if (legacyRaw && !perUserRaw) {
      try {
        window.localStorage.setItem(perUserKey, legacyRaw);
        window.localStorage.setItem(MIGRATED_KEY, '1');
      } catch {
        // Quota error or private browsing — silently skip.
      }
    }
  }, [userId]);
  const projectsRef = useRef(projects);
  const activeProjectIdRef = useRef(activeProjectId);
  const hydratedRef = useRef(hydrated);
  const dirtyRef = useRef(false);
  const dirtyProjectIdsRef = useRef(new Set<string>());
  // Entity-granular pending delta per dirty project, accumulated across ticks
  // and drained by explicit command batches.
  const dirtyDeltaByProjectRef = useRef(new Map<string, WorkspaceDirtyDelta>());
  // What this window changed and the backend has not committed yet, per
  // workspace. Committed chunks leave it (see sendCommandBatch).
  const pendingCommandDeltaByProjectRef = useRef(new Map<string, WorkspaceDirtyDelta>());
  // Per workspace: why its last write failed and when to try again.
  const syncStateRef = useRef(new Map<string, WorkspaceSyncState>());
  // The chunk last sent per workspace: resending the same chunk reuses its
  // operation id, so one the backend committed without answering is not applied twice.
  const lastSentRef = useRef(new Map<string, { operationId: string; body: string }>());
  // Per connection: the batch size it advertises (capabilities) and one it
  // refused, and the connections whose capabilities were asked for (batchLimitFor).
  const advertisedBatchLimitRef = useRef(new Map<string, number>());
  const learnedBatchLimitRef = useRef(new Map<string, number>());
  const batchLimitProbesRef = useRef(new Set<string>());
  // Per connection: whether it answers the artifact writes it skips
  // (capabilities artifactWriteAnswers), and a read of its capabilities in flight.
  const artifactWriteAnswersRef = useRef(new Map<string, boolean>());
  // Likewise whether it takes workspace and tree creates and patches (capabilities
  // workspaceWrites); 'ask' when it did before a reconnect (forgetCapabilities).
  const workspaceWritesRef = useRef(new Map<string, boolean | 'ask'>());
  // Whether it takes trash operations; after a reconnect it gets their rows until it says so again.
  const takesTrashOperationsRef = useRef(new Map<string, boolean>());
  // Operations that committed, by workspace: a read begun before may not show them (trashOperationsSince).
  const doneTrashOperationsRef = useRef(new Map<string, Array<{ operation: TrashOperation; at: number }>>());
  // What a pending one put into the store, for the re-read after it.
  const trashPlansRef = useRef(new WeakMap<TrashOperation, TrashPlan>());
  const capabilityReadsRef = useRef(new Map<string, Promise<PersistenceCapabilities | undefined>>());
  // Workspaces whose notice this hook raised (its actions close over this hook).
  const raisedNoticesRef = useRef(new Set<string>());
  const nodeCommandProjectionRef = useRef(new Map<string, string>());
  // The view mark the backend holds per node, so a focus change writes only a newer one.
  const nodeViewedAtRef = useRef(new Map<string, number>());
  // Likewise the seen completion count it holds (backends with completion facts).
  const nodeSeenCompletionRef = useRef(new Map<string, number>());
  const workspaceSyncQueueRef = useRef<WorkspaceSyncQueue | null>(null);
  if (!workspaceSyncQueueRef.current) {
    workspaceSyncQueueRef.current = new WorkspaceSyncQueue((err, projectId) => {
      console.warn(`workspace persistence queue task failed (${projectId}):`, err);
      dirtyRef.current = true;
    });
  }
  // Guards against scheduling multiple idle flushes before the first one runs.
  const idleScheduledRef = useRef(false);
  const justHydratedRef = useRef(false);
  const prevProjectsRef = useRef<Project[]>(projects);
  const prevNodesRef = useRef<Record<string, ChatNodeState>>(nodes);
  // Backend snapshots installed since the last dirty scan (see noteBackendInstalled).
  const backendInstalledRef = useRef(new Map<string, { installed: BackendInstalledEntities; misses: number }>());
  // Tree/edge/artifact deletes the backend confirmed, per workspace (id → when this window heard).
  const confirmedDeletesRef = useRef(new Map<string, { trees: Map<string, number>; edges: Map<string, number>; contexts: Map<string, number> }>());
  const noteConfirmedDeletes = useCallback((projectId: string, delta: WorkspaceDirtyDelta) => {
    if (delta.treeDeleteIds.size === 0 && delta.edgeDeleteIds.size === 0 && delta.contextDeleteIds.size === 0) return;
    const at = Date.now();
    const confirmed = confirmedDeletesRef.current.get(projectId)
      ?? { trees: new Map<string, number>(), edges: new Map<string, number>(), contexts: new Map<string, number>() };
    for (const id of delta.treeDeleteIds) rememberConfirmedDelete(confirmed.trees, id, at);
    for (const id of delta.edgeDeleteIds) rememberConfirmedDelete(confirmed.edges, id, at);
    for (const id of delta.contextDeleteIds) rememberConfirmedDelete(confirmed.contexts, id, at);
    confirmedDeletesRef.current.set(projectId, confirmed);
  }, []);
  // Artifacts the backend answered gone (goneContextIds), per workspace (id →
  // when this window heard): deleted there, so this window drops them and
  // never has a delete of them to send.
  const goneContextsRef = useRef(new Map<string, Map<string, number>>());
  // A read's probes (probeArtifacts), per workspace: artifacts whose next
  // upsert asks the backend whether they are its (id → the artifact as asked
  // about, and the server errors its chunks met, dropFailedProbes), and
  // every one asked in this window (id → when), which is never asked again.
  const artifactProbesRef = useRef(new Map<string, Map<string, { row: string; serverErrors: number }>>());
  const probedArtifactsRef = useRef(new Map<string, Map<string, number>>());
  // Probes answered name-taken, per workspace: dropped from the store as not
  // the backend's, with no delete of them to send while they stay away.
  const probeDroppedContextsRef = useRef(new Map<string, Map<string, number>>());
  /** `delta` (mutated) without deletes of artifacts the backend answered gone, or a probe answered not its. */
  const dropGoneContextDeletes = (projectId: string, delta: WorkspaceDirtyDelta): void => {
    for (const id of goneContextsRef.current.get(projectId)?.keys() ?? []) delta.contextDeleteIds.delete(id);
    for (const id of probeDroppedContextsRef.current.get(projectId)?.keys() ?? []) delta.contextDeleteIds.delete(id);
  };
  // Artifacts this window made or renamed and the backend has not yet written
  // under that name, per workspace: id → the name given here (null: made
  // here, under the name the reducer gave it). See keepOwnArtifactNamed.
  const ownArtifactNamesRef = useRef(new Map<string, Map<string, string | null>>());
  // Per workspace, the free names tried for one of those (keepOwnArtifactNamed).
  const ownArtifactRenamesRef = useRef(new Map<string, Map<string, { base: string; nextSuffix: number; tries: number }>>());
  /** This window made an artifact (`name` null) or renamed it to `name` (contextActions). */
  const noteArtifactNamed = useCallback((projectId: string, contextId: string, name: string | null) => {
    const named = ownArtifactNamesRef.current.get(projectId) ?? new Map<string, string | null>();
    named.delete(contextId);
    named.set(contextId, name);
    for (const id of named.keys()) {
      if (named.size <= OWN_ARTIFACT_NAMES_KEPT) break;
      named.delete(id);
    }
    ownArtifactNamesRef.current.set(projectId, named);
    // A name the user gives starts the count of free names over.
    ownArtifactRenamesRef.current.get(projectId)?.delete(contextId);
    // And its next write is the user's, no read's probe.
    artifactProbesRef.current.get(projectId)?.delete(contextId);
  }, []);
  // Structure re-reads (structureSync) waiting for the scan that renders them.
  const structureAdoptionsRef = useRef<Array<{ adoption: StructureAdoption; misses: number }>>([]);
  // What the backend last confirmed per workspace / tree field (see confirmFields).
  const confirmedWorkspaceFieldsRef = useRef(new Map<string, FieldConfirmations>());
  const confirmedTreeFieldsRef = useRef(new Map<string, FieldConfirmations>());
  // When each node's command projection was confirmed.
  const nodeProjectionAtRef = useRef(new Map<string, number>());
  // The title the backend last confirmed per node, and when: the projection
  // carries a title only once this window has one to save (titleNeedsPersistence).
  const confirmedNodeTitlesRef = useRef(new Map<string, { value: unknown; at: number }>());
  // When this window first knew the backend held each workspace, tree and
  // node (see noteHeld): a complete re-read may remove only those.
  const heldSinceRef = useRef(new Map<string, number>());
  // Edge upserts the backend confirmed, per workspace (id → when).
  const confirmedEdgeUpsertsRef = useRef(new Map<string, Map<string, number>>());
  /** A command batch landed: what it wrote is what the backend now holds. */
  const noteConfirmedWrites = useCallback((
    projectId: string,
    commands: readonly WorkspaceCommand[],
    delta: WorkspaceDirtyDelta,
    nodeProjectionUpdates: ReadonlyMap<string, string>,
    unwritten: UnwrittenRows,
  ) => {
    const at = Date.now();
    for (const command of commands) {
      const id = command.payload.id;
      if (typeof id !== 'string') continue;
      switch (command.type) {
        case 'workspace.upsert':
        case 'workspace.create':
        case 'workspace.patch':
          if (unwritten.skipped.workspace) break;
          noteHeld(heldSinceRef.current, 'workspace', id, at);
          if (!unwritten.existing.workspace) confirmFields(confirmedWorkspaceFieldsRef.current, id, carriedFields(command), at);
          break;
        case 'tree.upsert':
        case 'tree.create':
        case 'tree.patch':
          if (unwritten.skipped.treeIds.has(id)) break;
          noteHeld(heldSinceRef.current, 'tree', id, at);
          if (!unwritten.existing.treeIds.has(id)) confirmFields(confirmedTreeFieldsRef.current, id, carriedFields(command), at);
          break;
        case 'tree.delete':
          // Back (an undo), it is a new row there.
          heldSinceRef.current.delete(`tree:${id}`);
          confirmedTreeFieldsRef.current.delete(id);
          break;
        case 'node.upsert':
          // (A patch alone proves nothing: a view mark for a missing node is ignored.)
          noteHeld(heldSinceRef.current, 'node', id, at);
          break;
        case 'node.patch':
          if ('title' in command.payload) confirmedNodeTitlesRef.current.set(id, { value: command.payload.title ?? null, at });
          break;
        case 'edge.upsert':
        case 'edge.delete':
        case 'context.upsert':
        case 'context.delete':
        // Confirmed when they were applied here (recordTrashOperation).
        case 'node.trim':
        case 'node.trash':
        case 'trash.restore':
        case 'trash.relabel': break;
        default: assertNever(command.type);
      }
    }
    for (const nodeId of nodeProjectionUpdates.keys()) nodeProjectionAtRef.current.set(nodeId, at);
    if (delta.edgeUpsertIds.size > 0) {
      // Bounded the same way as confirmed deletes.
      const edges = confirmedEdgeUpsertsRef.current.get(projectId) ?? new Map<string, number>();
      for (const edgeId of delta.edgeUpsertIds) rememberConfirmedDelete(edges, edgeId, at);
      confirmedEdgeUpsertsRef.current.set(projectId, edges);
    }
  }, []);
  /**
   * `commands` got no answer: what they changed may have been written, so
   * those fields are no longer confirmed as they were (UNANSWERED).
   */
  const noteUnanswered = (commands: readonly WorkspaceCommand[]) => {
    const at = Date.now();
    const doubt = (into: Map<string, FieldConfirmations>, id: string, command: WorkspaceCommand) => {
      const changed = changedFields(carriedFields(command), into.get(id));
      confirmFields(into, id, Object.fromEntries(Object.keys(changed).map((field) => [field, UNANSWERED])), at);
    };
    for (const command of commands) {
      const id = command.payload.id;
      if (typeof id !== 'string') continue;
      switch (command.type) {
        case 'workspace.upsert':
        case 'workspace.create':
        case 'workspace.patch': doubt(confirmedWorkspaceFieldsRef.current, id, command); break;
        case 'tree.upsert':
        case 'tree.create':
        case 'tree.patch': doubt(confirmedTreeFieldsRef.current, id, command); break;
        case 'tree.delete':
          // Back before it is known deleted, it is created again if it was.
          heldSinceRef.current.delete(`tree:${id}`);
          break;
        case 'node.patch': {
          if ('title' in command.payload) confirmedNodeTitlesRef.current.set(id, { value: UNANSWERED, at });
          // One never confirmed goes whole again.
          const known = nodeCommandProjectionRef.current.get(id);
          if (!known) break;
          const projection = JSON.parse(known) as Record<string, unknown>;
          for (const column of Object.keys(changedNodeFields(command.payload, known))) {
            if (column in NODE_PATCH_NOT_PROJECTED) continue;
            projection[column] = UNANSWERED_COLUMN;
          }
          nodeCommandProjectionRef.current.set(id, JSON.stringify(projection));
          break;
        }
        // A node upsert writes only a node that does not exist; the others carry their whole row.
        case 'node.upsert':
        case 'edge.upsert':
        case 'edge.delete':
        case 'context.upsert':
        case 'context.delete':
        // Sent again until answered: a second time changes nothing there.
        case 'node.trim':
        case 'node.trash':
        case 'trash.restore':
        case 'trash.relabel': break;
        default: assertNever(command.type);
      }
    }
  };
  /** The workspace's rows as the backend holds them (hydration, installs, a remote's answer). */
  const confirmProjectRows = (project: Project, at: number, treeIds?: readonly string[]) => {
    if (!treeIds) confirmFields(confirmedWorkspaceFieldsRef.current, project.id, workspaceFieldValues(project), at);
    for (const tree of project.trees) {
      if (treeIds && !treeIds.includes(tree.id)) continue;
      confirmFields(confirmedTreeFieldsRef.current, tree.id, treeFieldValues(project, tree), at);
    }
  };
  /**
   * Rows made here, as first seen: until the backend confirms them, only what
   * changed since is this window's edit. A send can create the row before the
   * window does, and its create is then answered `existing`.
   */
  const noteNewRows = (project: Project) => {
    if (!confirmedWorkspaceFieldsRef.current.has(project.id)) {
      confirmFields(confirmedWorkspaceFieldsRef.current, project.id, workspaceFieldValues(project), 0);
    }
    for (const tree of project.trees) {
      if (!confirmedTreeFieldsRef.current.has(tree.id)) confirmFields(confirmedTreeFieldsRef.current, tree.id, treeFieldValues(project, tree), 0);
    }
  };
  const rowsConfirmed: ConfirmedRows = {
    held: heldSinceRef.current, workspaces: confirmedWorkspaceFieldsRef.current, trees: confirmedTreeFieldsRef.current,
  };
  /** What the backend confirmed of the rows, when `connectionId`'s is known to take creates and patches; else undefined. */
  const confirmedRows = (connectionId: string): ConfirmedRows | undefined =>
    (workspaceWritesRef.current.get(connectionId) === true ? rowsConfirmed : undefined);
  /** A node row the backend holds as rendered: what the flush compares with, and its title, view and seen marks. */
  const noteNodeBaseline = (project: Project, nodes: Record<string, ChatNodeState>, nodeId: string, at: number) => {
    const row = serializeNodeRow(project, nodes, nodeId);
    if (!row) return;
    nodeCommandProjectionRef.current.set(nodeId, JSON.stringify(nodeCommandPatch(row, nodes[nodeId], windowId)));
    nodeProjectionAtRef.current.set(nodeId, at);
    confirmedNodeTitlesRef.current.set(nodeId, { value: row.title, at });
    noteDurableViewedAt(nodeViewedAtRef.current, nodeId, nodes[nodeId]);
    noteDurableSeenCompletion(nodeSeenCompletionRef.current, nodeId, nodes[nodeId]);
  };
  /**
   * A rendered adoption holds the backend's values for exactly the fields it
   * took: confirm those (and only those, so a guarded local edit stays an
   * edit), and fold them into the node projections the flush compares with.
   */
  const noteAdoptionLanded = (cur: Project, adoption: StructureAdoption, landed: AdoptionRebase['landed']) => {
    const at = adoption.readStartedAt;
    // The read (or the backend's own move) that brought it held all of this.
    noteHeld(heldSinceRef.current, 'workspace', cur.id, at);
    const workspaceColumns = landed.workspaceFields.flatMap((field) => WORKSPACE_FIELD_COLUMNS.get(field) ?? []);
    if (workspaceColumns.length > 0) {
      confirmFields(confirmedWorkspaceFieldsRef.current, cur.id, workspaceFieldValues(cur), at, workspaceColumns);
    }
    for (const { tree, fields, isNew } of landed.trees) {
      noteHeld(heldSinceRef.current, 'tree', tree.id, at);
      const columns = isNew ? undefined : fields.flatMap((field) => TREE_FIELD_COLUMNS.get(field) ?? []);
      confirmFields(confirmedTreeFieldsRef.current, tree.id, treeFieldValues(cur, tree), at, columns);
    }
    for (const { node, fields, isNew } of landed.nodes) {
      noteHeld(heldSinceRef.current, 'node', node.nodeId, at);
      const known = nodeCommandProjectionRef.current.get(node.nodeId);
      const projectionAt = Math.max(nodeProjectionAtRef.current.get(node.nodeId) ?? 0, at);
      if (isNew || !known) {
        noteNodeBaseline(cur, { [node.nodeId]: node }, node.nodeId, at);
      } else {
        const row = serializeNodeRow(cur, { [node.nodeId]: node }, node.nodeId);
        if (!row) continue;
        if (fields.includes('title')) confirmedNodeTitlesRef.current.set(node.nodeId, { value: row.title, at });
        const projection = JSON.parse(known) as Record<string, unknown>;
        const columns = new Set<string>(['tree_id', ...fields.flatMap((field) => NODE_FIELD_COLUMNS.get(field) ?? [])]);
        for (const column of columns) {
          if (column in projection && (NODE_STRUCTURE_COLUMNS as readonly string[]).includes(column)) {
            projection[column] = (row as Record<string, unknown>)[column];
          }
        }
        nodeCommandProjectionRef.current.set(node.nodeId, JSON.stringify(projection));
      }
      nodeProjectionAtRef.current.set(node.nodeId, projectionAt);
    }
  };
  projectsRef.current = projects;
  activeProjectIdRef.current = activeProjectId;
  hydratedRef.current = hydrated;

  // Mark dirty only at structural cadence (and when projects themselves
  // change). `nodes` still refreshes every streamed render, but the structural
  // version deliberately stays fixed for chunk/thought/heartbeat/tool progress
  // actions, so those frames never enter this workspace-wide scan.
  // Skip the first render after hydration to avoid writing back the state
  // that was just loaded from the backend.
  // Tracks which specific projects changed so the interval only syncs those.
  useEffect(() => {
    if (!hydrated) return;
    if (!justHydratedRef.current) {
      justHydratedRef.current = true;
      // The loaded state is the clean baseline, snapshots installed before it included.
      backendInstalledRef.current.clear();
      prevProjectsRef.current = projects;
      prevNodesRef.current = nodes;
      for (const project of projects) {
        confirmProjectRows(project, 0);
        for (const nodeId of project.chatIds) noteNodeBaseline(project, nodes, nodeId, 0);
      }
      return;
    }
    // Structure re-reads already durable on the backend: rebase the baseline
    // onto what this render shows of them, so only later local edits remain.
    if (structureAdoptionsRef.current.length > 0) {
      const waiting: typeof structureAdoptionsRef.current = [];
      for (const entry of structureAdoptionsRef.current) {
        const { adoption } = entry;
        const prevProject = prevProjectsRef.current.find((p) => p.id === adoption.projectId);
        const cur = projects.find((p) => p.id === adoption.projectId);
        const rebase = rebaseOnAdoption(prevProject, prevNodesRef.current, cur, nodes, adoption);
        if (rebase.prevProject && rebase.prevProject !== prevProject) {
          prevProjectsRef.current = prevProject
            ? prevProjectsRef.current.map((p) => (p === prevProject ? rebase.prevProject! : p))
            : [...prevProjectsRef.current, rebase.prevProject];
        }
        prevNodesRef.current = rebase.prevNodes;
        if (cur) noteAdoptionLanded(cur, adoption, rebase.landed);
        if (rebase.remaining && ++entry.misses <= BACKEND_INSTALL_MAX_MISSES) {
          waiting.push({ adoption: rebase.remaining, misses: entry.misses });
        }
      }
      structureAdoptionsRef.current = waiting;
    }
    // Detect which projects changed (content), were added, or were removed.
    // For each dirty project, accumulate entity-granular delta via the pure
    // accumulateWorkspaceDirtyDelta helper (which owns the symmetric upsert/
    // delete invariant and the node-diff logic).
    const changed = new Set<string>();
    const prevProjectById = new Map(prevProjectsRef.current.map((pp) => [pp.id, pp] as const));

    for (const p of projects) {
      const prev = prevProjectById.get(p.id);
      if (!prev) {
        changed.add(p.id);
      } else if (prev !== p) {
        changed.add(p.id); // content changed
      }
      // Accumulate entity-granular delta for every project that is new or
      // changed (accumulateWorkspaceDirtyDelta is a no-op when prev===cur for
      // all fields, so calling it on unchanged projects is safe but skipped
      // here for efficiency via the `changed` guard).
      if (changed.has(p.id)) {
        noteNewRows(p);
        const existing = dirtyDeltaByProjectRef.current.get(p.id) ?? emptyWorkspaceDirtyDelta();
        dirtyDeltaByProjectRef.current.set(
          p.id,
          accumulateWorkspaceDirtyDelta(prev, p, prevNodesRef.current, nodes, existing,
            !confirmedRows(projectConnectionId(p))),
        );
      }
    }
    for (const pp of prevProjectsRef.current) {
      if (!projects.find((p) => p.id === pp.id)) {
        changed.add(pp.id);
        // Whole project removed. We do NOT attempt entity-level deletes here —
        // workspace deletion goes through dedicated DELETE endpoints. Drop any
        // pending commands for it so we don't write a gone project.
        dirtyDeltaByProjectRef.current.delete(pp.id);
        // One of the same id made later (the Chats workspace) is a new row.
        heldSinceRef.current.delete(`workspace:${pp.id}`);
        confirmedWorkspaceFieldsRef.current.delete(pp.id);
        syncStateRef.current.delete(pp.id);
        goneContextsRef.current.delete(pp.id);
        ownArtifactNamesRef.current.delete(pp.id);
        ownArtifactRenamesRef.current.delete(pp.id);
        artifactProbesRef.current.delete(pp.id);
        probedArtifactsRef.current.delete(pp.id);
        probeDroppedContextsRef.current.delete(pp.id);
        if (raisedNoticesRef.current.delete(pp.id)) clearWorkspaceSyncNotice(pp.id);
      }
    }
    // Node changes that didn't cause a project-reference change (nodes is
    // separate from projects in the state shape). For those projects not yet
    // in `changed`, check if any of their nodes changed and accumulate.
    if (nodes !== prevNodesRef.current) {
      for (const p of projects) {
        if (changed.has(p.id)) continue; // already accumulated above
        let nodeTouched = false;
        for (const nid of p.chatIds) {
          if (nodes[nid] !== prevNodesRef.current[nid]) { nodeTouched = true; break; }
        }
        if (nodeTouched) {
          changed.add(p.id);
          const existing = dirtyDeltaByProjectRef.current.get(p.id) ?? emptyWorkspaceDirtyDelta();
          dirtyDeltaByProjectRef.current.set(
            p.id,
            accumulateWorkspaceDirtyDelta(p, p, prevNodesRef.current, nodes, existing),
          );
        }
      }
    }
    // What a backend snapshot brought in is already durable: it joins the
    // baseline like hydrated state (node projections included) instead of
    // being written back.
    // An install noted after this render's commit (its effects can run
    // later) isn't in `projects` yet: it waits for the scan that sees it.
    for (const [projectId, entry] of backendInstalledRef.current) {
      const { installed } = entry;
      const project = projects.find((p) => p.id === projectId);
      if (!project || !backendInstallLanded(project, installed)) {
        entry.misses += 1;
        if (entry.misses > BACKEND_INSTALL_MAX_MISSES) backendInstalledRef.current.delete(projectId);
        continue;
      }
      backendInstalledRef.current.delete(projectId);
      const installedAt = Date.now();
      if (installed.newProject) noteHeld(heldSinceRef.current, 'workspace', projectId, installedAt);
      for (const treeId of installed.treeIds) noteHeld(heldSinceRef.current, 'tree', treeId, installedAt);
      for (const nodeId of installed.nodeIds) {
        noteHeld(heldSinceRef.current, 'node', nodeId, installedAt);
        noteNodeBaseline(project, nodes, nodeId, installedAt);
      }
      confirmProjectRows(project, installedAt, installed.newProject ? undefined : installed.treeIds);
      const delta = dirtyDeltaByProjectRef.current.get(projectId);
      if (!delta) continue;
      // New to the store only if the last scan didn't hold it either: once
      // a scan has, its delta can carry local edits, and only the installed
      // ids leave it.
      const newProject = installed.newProject && !prevProjectById.has(projectId);
      const rest = withoutBackendInstalled(delta, { ...installed, newProject });
      if (rest) {
        dirtyDeltaByProjectRef.current.set(projectId, rest);
      } else {
        dirtyDeltaByProjectRef.current.delete(projectId);
        dirtyProjectIdsRef.current.delete(projectId);
        changed.delete(projectId);
      }
    }
    // A probe no longer in the store has nothing to ask; one dropped as not the
    // backend's that is back (a read or a report brought it) is an artifact
    // like any other again, which can be deleted.
    const heldArtifactIds = (projectId: string) =>
      new Set((projects.find((p) => p.id === projectId)?.artifacts ?? []).map((artifact) => artifact.id));
    for (const [projectId, ids] of artifactProbesRef.current) {
      const held = heldArtifactIds(projectId);
      for (const id of ids.keys()) if (!held.has(id)) ids.delete(id);
    }
    for (const [projectId, ids] of probeDroppedContextsRef.current) {
      const held = heldArtifactIds(projectId);
      for (const id of ids.keys()) if (held.has(id)) ids.delete(id);
    }
    // An artifact the backend answered gone left the store (dropGoneArtifacts),
    // and so did a probe answered not the backend's (dropProbedArtifacts):
    // there is nothing of either to delete there.
    for (const projectId of new Set([...goneContextsRef.current.keys(), ...probeDroppedContextsRef.current.keys()])) {
      const delta = dirtyDeltaByProjectRef.current.get(projectId);
      if (!delta) continue;
      dropGoneContextDeletes(projectId, delta);
      if (deltaIsEmpty(delta)) {
        dirtyDeltaByProjectRef.current.delete(projectId);
        dirtyProjectIdsRef.current.delete(projectId);
        changed.delete(projectId);
      }
    }
    if (changed.size > 0) {
      dirtyRef.current = true;
      for (const id of Array.from(changed)) dirtyProjectIdsRef.current.add(id);
    }
    prevProjectsRef.current = projects;
    prevNodesRef.current = nodes;
  }, [projects, structureVersion, hydrated]); // eslint-disable-line react-hooks/exhaustive-deps -- nodes are read at the structural boundary; the hydration transition initializes the clean baseline before the first workspace is created

  const collectDirtyDrafts = () => {
    for (const nodeId of dirtyDraftNodeIdsRef?.current ?? []) {
      const node = nodesRef.current[nodeId];
      if (!node || !projectsRef.current.some((project) => project.id === node.projectId && project.chatIds.includes(nodeId))) continue;
      const delta = dirtyDeltaByProjectRef.current.get(node.projectId) ?? emptyWorkspaceDirtyDelta();
      delta.draftNodeIds.add(nodeId);
      dirtyDeltaByProjectRef.current.set(node.projectId, delta);
      dirtyProjectIdsRef.current.add(node.projectId);
      dirtyRef.current = true;
    }
    dirtyDraftNodeIdsRef?.current.clear();
  };

  /**
   * What `connectionId` advertised may no longer hold: it was removed, or its
   * backend may have been replaced (an older build, another checkout, a
   * revert): its feed came back after a disconnect (noteConnectionRecovered),
   * or it failed a probe like an older backend (dropFailedProbes). Whether it
   * answers skipped artifact writes is asked again before the next probe, and
   * its batch size and whether it takes creates and patches with its next
   * write (batchLimitFor, whenRowsKnown); a read in flight is not learned.
   * A removed one also forgets the sizes it advertised and refused.
   */
  const forgetCapabilities = (connectionId: string, removed = false): void => {
    artifactWriteAnswersRef.current.delete(connectionId);
    takesTrashOperationsRef.current.delete(connectionId);
    if (removed || !workspaceWritesRef.current.get(connectionId)) workspaceWritesRef.current.delete(connectionId);
    else workspaceWritesRef.current.set(connectionId, 'ask');
    capabilityReadsRef.current.delete(connectionId);
    batchLimitProbesRef.current.delete(connectionId);
    if (!removed) return;
    advertisedBatchLimitRef.current.delete(connectionId);
    learnedBatchLimitRef.current.delete(connectionId);
  };

  /**
   * The background feed of `connectionId` came back after a disconnect: another
   * backend may answer there now. Asked at once: a trim is made before any
   * write could ask (recordTrashOperation).
   */
  const noteConnectionRecovered = useCallback((connectionId: string): void => {
    forgetCapabilities(connectionId);
    void askCapabilities(connectionId);
  }, []);

  const askCapabilities = (connectionId: string): Promise<PersistenceCapabilities | undefined> => {
    batchLimitProbesRef.current.add(connectionId);
    return readCapabilities(capabilityReadsRef.current, connectionId, (capabilities) => learnCapabilities(
      advertisedBatchLimitRef.current, artifactWriteAnswersRef.current, workspaceWritesRef.current, takesTrashOperationsRef.current,
      connectionId, capabilities));
  };

  /** The batch size for `connectionId`: what it advertises or last refused, else the default. */
  const batchLimitFor = (connectionId: string, probe = true): number => {
    if (probe && !batchLimitProbesRef.current.has(connectionId)) {
      // Hydration reads the local backend's; a remote's are read when it first
      // answers, and any connection's again after forgetCapabilities.
      void askCapabilities(connectionId);
    }
    return Math.min(
      advertisedBatchLimitRef.current.get(connectionId) ?? DEFAULT_MAX_COMMANDS_PER_BATCH,
      learnedBatchLimitRef.current.get(connectionId) ?? Number.POSITIVE_INFINITY,
    );
  };

  /**
   * Whether `connectionId`'s backend answers the artifact writes it skips
   * (capabilities artifactWriteAnswers), asking it when not yet known. An
   * older backend omits the field: false. An unanswered question is false
   * now and asked again next time.
   */
  const whenArtifactWriteAnswers = (connectionId: string): Promise<boolean> => {
    const known = artifactWriteAnswersRef.current.get(connectionId);
    if (known !== undefined) return Promise.resolve(known);
    return askCapabilities(connectionId).then(() => artifactWriteAnswersRef.current.get(connectionId) === true);
  };

  /**
   * confirmedRows for a write. A backend that took patches before a reconnect
   * is asked first whether it still does: a whole row would put back what
   * others changed meanwhile. Not known otherwise (or no answer): whole rows.
   */
  const whenRowsKnown = async (connectionId: string): Promise<ConfirmedRows | undefined> => {
    if (workspaceWritesRef.current.get(connectionId) === 'ask') await askCapabilities(connectionId);
    return confirmedRows(connectionId);
  };

  /**
   * Ask the backend about artifacts a background read kept beside one of its
   * own under the same name (backgroundGapReconcile mergeContexts): only this
   * window holds them, so each is stale there (deleted, or renamed and its
   * name taken since) or live and written after the read began. The window
   * sends each one's upsert once, as it holds it; the answer decides
   * (commitChunk): gone drops it (no delete), name-taken drops it without a
   * delete either (it is not the backend's: nothing of it is deleted or
   * tombstoned, and it is never renamed), written keeps it (it was live).
   *
   * Never asked: this window's own unsaved write of it (dirty, pending, made
   * or renamed here, changed since the last scan), one already asked in this
   * window, or any against a backend that does not advertise
   * artifactWriteAnswers: an older one fails a write under a taken name with
   * a 500 retried forever, holding up the workspace's every write.
   */
  const probeArtifacts = useCallback((projectId: string, contextIds: readonly string[]): void => {
    if (contextIds.length === 0) return;
    const project = projectsRef.current.find((candidate) => candidate.id === projectId);
    if (!project) return;
    const connectionId = projectConnectionId(project);
    if (artifactWriteAnswersRef.current.get(connectionId) !== true) {
      if (artifactWriteAnswersRef.current.get(connectionId) === undefined) {
        void whenArtifactWriteAnswers(connectionId).then((supported) => { if (supported) probeArtifacts(projectId, contextIds); });
      }
      return;
    }
    const scanned = new Map((prevProjectsRef.current.find((candidate) => candidate.id === projectId)?.artifacts ?? [])
      .map((artifact) => [artifact.id, artifact] as const));
    const current = new Map((project.artifacts ?? []).map((artifact) => [artifact.id, artifact] as const));
    const dirty = dirtyDeltaByProjectRef.current.get(projectId);
    const pending = pendingCommandDeltaByProjectRef.current.get(projectId);
    const named = ownArtifactNamesRef.current.get(projectId);
    const asked = probedArtifactsRef.current.get(projectId) ?? new Map<string, number>();
    const at = Date.now();
    const probes: string[] = [];
    for (const id of new Set(contextIds)) {
      const artifact = current.get(id);
      const was = scanned.get(id);
      if (!artifact || asked.has(id) || named?.has(id)
        || dirty?.contextUpsertIds.has(id) || dirty?.contextDeleteIds.has(id)
        || pending?.contextUpsertIds.has(id) || pending?.contextDeleteIds.has(id)
        || !was || (was !== artifact && contextRowKey(was) !== contextRowKey(artifact))) continue;
      probes.push(id);
    }
    if (probes.length === 0) return;
    const asking = artifactProbesRef.current.get(projectId) ?? new Map<string, { row: string; serverErrors: number }>();
    for (const id of probes) {
      rememberConfirmedDelete(asked, id, at);
      rememberConfirmedDelete(asking, id, { row: contextRowKey(current.get(id)!), serverErrors: 0 });
    }
    probedArtifactsRef.current.set(projectId, asked);
    artifactProbesRef.current.set(projectId, asking);
    const delta = dirty ?? emptyWorkspaceDirtyDelta();
    for (const id of probes) delta.contextUpsertIds.add(id);
    dirtyDeltaByProjectRef.current.set(projectId, delta);
    dirtyProjectIdsRef.current.add(projectId);
    dirtyRef.current = true;
  }, []);

  /**
   * Probes the backend answered name-taken: its artifact under that name is
   * another one, and these have no row there. The store drops them, sending
   * no delete (dropGoneContextDeletes, until one comes back).
   */
  const dropProbedArtifacts = (projectId: string, dropped: ReadonlySet<string>) => {
    const at = Date.now();
    const known = probeDroppedContextsRef.current.get(projectId) ?? new Map<string, number>();
    for (const id of dropped) rememberConfirmedDelete(known, id, at);
    probeDroppedContextsRef.current.set(projectId, known);
    setProjects((prev) => {
      let changed = false;
      const next = prev.map((project) => {
        if (project.id !== projectId || !project.artifacts?.some((artifact) => dropped.has(artifact.id))) return project;
        changed = true;
        return { ...project, artifacts: project.artifacts.filter((artifact) => !dropped.has(artifact.id)) };
      });
      return changed ? next : prev;
    });
  };

  /**
   * The backend skipped these artifacts' upserts: they were deleted (by a
   * window or an agent this one did not hear from). The store drops them, as
   * artifact_deleted would, instead of showing an artifact that is gone.
   */
  const dropGoneArtifacts = (projectId: string, gone: ReadonlySet<string>) => {
    const at = Date.now();
    const known = goneContextsRef.current.get(projectId) ?? new Map<string, number>();
    for (const id of gone) rememberConfirmedDelete(known, id, at);
    goneContextsRef.current.set(projectId, known);
    setProjects((prev) => {
      let dropped = false;
      const next = prev.map((project) => {
        if (project.id !== projectId || !project.artifacts?.some((artifact) => gone.has(artifact.id))) return project;
        dropped = true;
        return { ...project, artifacts: project.artifacts.filter((artifact) => !gone.has(artifact.id)) };
      });
      return dropped ? next : prev;
    });
  };

  /**
   * The backend answered name-taken for this window's own write of a name:
   * an artifact made or renamed here (noteArtifactNamed), not yet written
   * under it, whose name another window or an agent this one does not hear
   * took there. Left as it is, the artifact would show here and never be
   * saved. It takes the next free name by the rule a new artifact here takes
   * ("notes-2", chatReducers.ts), and the scan writes it again; after
   * OWN_ARTIFACT_RENAME_TRIES such names it stays as it is. False when the
   * write was not of a name given here (a stale copy of an artifact, or a
   * read's probe): that one is not renamed.
   */
  const keepOwnArtifactNamed = (projectId: string, id: string, sentName: string | undefined): boolean => {
    const named = ownArtifactNamesRef.current.get(projectId);
    if (sentName === undefined || !named?.has(id)) return false;
    const own = named.get(id);
    if (own !== null && own !== sentName) return false;
    const project = projectsRef.current.find((candidate) => candidate.id === projectId);
    const artifacts = project?.artifacts ?? [];
    // Changed since that write was built: the newer write goes as it is.
    if (artifacts.find((artifact) => artifact.id === id)?.name !== sentName) return true;
    const renames = ownArtifactRenamesRef.current.get(projectId) ?? new Map<string, { base: string; nextSuffix: number; tries: number }>();
    ownArtifactRenamesRef.current.set(projectId, renames);
    const attempt = renames.get(id) ?? { base: sentName, nextSuffix: 2, tries: 0 };
    if (attempt.tries >= OWN_ARTIFACT_RENAME_TRIES) {
      console.warn(`workspace ${projectId}: an artifact made or renamed here is not saved: its name and ${attempt.tries} free ones are other artifacts' there`);
      return true;
    }
    const taken = new Set(artifacts.filter((artifact) => artifact.id !== id).map((artifact) => artifact.name.toLowerCase()));
    let suffix = attempt.nextSuffix;
    while (taken.has(`${attempt.base}-${suffix}`.toLowerCase())) suffix += 1;
    const name = `${attempt.base}-${suffix}`;
    renames.set(id, { base: attempt.base, nextSuffix: suffix + 1, tries: attempt.tries + 1 });
    named.set(id, name);
    const at = Date.now();
    setProjects((prev) => {
      let renamed = false;
      const next = prev.map((candidate) => {
        if (candidate.id !== projectId) return candidate;
        const current = candidate.artifacts ?? [];
        if (current.find((artifact) => artifact.id === id)?.name !== sentName
          || current.some((artifact) => artifact.id !== id && artifact.name.toLowerCase() === name.toLowerCase())) return candidate;
        renamed = true;
        return { ...candidate, artifacts: current.map((artifact) => (artifact.id === id ? { ...artifact, name, updatedAt: at } : artifact)) };
      });
      return renamed ? next : prev;
    });
    return true;
  };

  /**
   * The backend did these, or refused them. It planned them over what it
   * holds, which can be more than this window saw: the workspace is read again.
   */
  const commitTrashOperations = (projectId: string, sentFrom: Project, operations: readonly TrashOperation[]) => {
    if (operations.length === 0) return;
    const at = Date.now();
    const committed = (operation: TrashOperation) => operations.some((each) => sameTrashOperation(each, operation));
    const pending = pendingCommandDeltaByProjectRef.current.get(projectId);
    const changes: WorkspaceStructureChange[] = [{ entity: 'workspace', op: 'updated', workspaceId: projectId }];
    if (pending) {
      for (const operation of pending.trashOperations.filter(committed)) changes.push(...trashOperationRemovals(projectId, operation));
      pendingCommandDeltaByProjectRef.current.set(projectId, {
        ...pending, trashOperations: pending.trashOperations.filter((operation) => !committed(operation)),
      });
    }
    doneTrashOperationsRef.current.set(projectId, [
      ...(doneTrashOperationsRef.current.get(projectId) ?? []).filter((done) => at - done.at < TRASH_OPERATION_REPLAY_MS),
      ...operations.map((operation) => ({ operation, at })),
    ]);
    requestWorkspaceStructureRead({ connectionId: projectConnectionId(sentFrom), changes });
  };

  /**
   * Rows this window brought back or made for an operation, as removals: the
   * re-read drops them only where the backend lacks them.
   */
  const trashOperationRemovals = (projectId: string, operation: TrashOperation): WorkspaceStructureChange[] => {
    const plan = trashPlansRef.current.get(operation);
    return [
      ...(plan?.nodes ?? []).map((node): WorkspaceStructureChange => ({ entity: 'node', op: 'purged', workspaceId: projectId, nodeId: node.id })),
      ...(plan?.treesCreated ?? []).map((tree): WorkspaceStructureChange => ({ entity: 'tree', op: 'deleted', workspaceId: projectId, treeId: tree.id })),
    ];
  };

  /**
   * `chunk` (from `batch`, built from `sentFrom`) committed: the backend
   * holds what it wrote, and it leaves the pending delta, except what changed
   * again since the batch was built (that change still waits). An artifact
   * the backend answered gone leaves it whatever changed.
   *
   * One answered name-taken (a stale write under a name another artifact
   * holds there) is alive: it stays in the store, and only the write sent
   * leaves the delta, as a committed one does. A change made since is a
   * write of its own and still goes (a rename to a free name lands).
   *
   * A row a create found `existing`, or a patch `skipped` because it is gone,
   * was not written: the workspace is read again, once. What this window
   * changed of an existing one since it made it goes next, as a patch.
   */
  const commitChunk = (
    projectId: string, sentFrom: Project, batch: ExplicitCommandBatch, chunk: readonly WorkspaceCommand[],
    skipped: WorkspaceCommandsAnswer,
  ) => {
    const written = commandsDelta(chunk);
    const unwritten: UnwrittenRows = { existing: writeRefs(projectId, skipped.existing), skipped: writeRefs(projectId, skipped.skipped) };
    const ofChunk = <T,>(updates: ReadonlyMap<string, T>) => new Map([...updates].filter(([nodeId]) => written.nodeIds.has(nodeId)));
    const projections = ofChunk(batch.nodeProjectionUpdates);
    noteConfirmedDeletes(projectId, written);
    noteConfirmedWrites(projectId, chunk, written, projections, unwritten);
    for (const [nodeId, projection] of projections) nodeCommandProjectionRef.current.set(nodeId, projection);
    for (const [nodeId, viewedAt] of ofChunk(batch.viewedAtUpdates)) nodeViewedAtRef.current.set(nodeId, viewedAt);
    for (const [nodeId, seen] of ofChunk(batch.seenCompletionUpdates)) nodeSeenCompletionRef.current.set(nodeId, seen);
    if (skipped.existing?.length || skipped.skipped?.length) {
      const changes: WorkspaceStructureChange[] = [{ entity: 'workspace', op: 'updated', workspaceId: projectId }];
      // A row it held is gone there: dropped here once the read confirms it.
      for (const { type, payload } of chunk) {
        if (type === 'workspace.patch' && unwritten.skipped.workspace) changes.push({ entity: 'workspace', op: 'purged', workspaceId: projectId });
        if (type === 'tree.patch' && unwritten.skipped.treeIds.has(String(payload.id))) {
          changes.push({ entity: 'tree', op: 'deleted', workspaceId: projectId, treeId: String(payload.id) });
        }
      }
      requestWorkspaceStructureRead({ connectionId: projectConnectionId(sentFrom), changes });
    }
    commitTrashOperations(projectId, sentFrom, written.trashOperations);
    // Only an artifact this chunk upserted can have been answered gone or name-taken.
    const gone = new Set(skipped.goneContextIds.filter((id) => written.contextUpsertIds.has(id)));
    if (gone.size > 0) dropGoneArtifacts(projectId, gone);
    const nameTaken = new Set(skipped.nameTakenContextIds.filter((id) => written.contextUpsertIds.has(id) && !gone.has(id)));
    // A read's probe this chunk sent is answered (probeArtifacts): gone (dropped
    // above), name-taken (not the backend's: dropped, nothing deleted), or
    // written (live: kept). Either way it is asked no more.
    const probes = artifactProbesRef.current.get(projectId);
    const notTheBackends = new Set<string>();
    if (probes) {
      for (const id of written.contextUpsertIds) {
        if (probes.delete(id) && nameTaken.has(id)) notTheBackends.add(id);
      }
    }
    if (notTheBackends.size > 0) dropProbedArtifacts(projectId, notTheBackends);
    // The name each artifact upsert of this chunk carried.
    const sentNames = new Map<string, string>();
    for (const command of chunk) {
      if (command.type === 'context.upsert' && typeof command.payload.id === 'string') sentNames.set(command.payload.id, String(command.payload.name ?? ''));
    }
    const stale = [...nameTaken].filter((id) => !notTheBackends.has(id) && !keepOwnArtifactNamed(projectId, id, sentNames.get(id)));
    if (stale.length > 0) {
      // This window's copy of them differs from the backend's until a reload.
      console.warn(`workspace ${projectId}: ${stale.length} artifact write(s) skipped, the name is another artifact's there`);
    }
    // Written (or gone): a name given here is no longer this window's alone.
    const named = ownArtifactNamesRef.current.get(projectId);
    if (named) {
      for (const [id, name] of sentNames) {
        if (nameTaken.has(id) || !named.has(id)) continue;
        const own = named.get(id);
        // Renamed here again since: that name is not written yet.
        if (!gone.has(id) && own !== null && own !== name) continue;
        named.delete(id);
        ownArtifactRenamesRef.current.get(projectId)?.delete(id);
      }
    }

    const pending = pendingCommandDeltaByProjectRef.current.get(projectId);
    if (!pending) return;
    const now = projectsRef.current.find((candidate) => candidate.id === projectId);
    const rest = mergeWorkspaceDirtyDelta(pending, emptyWorkspaceDirtyDelta());
    const same = <T,>(sent: T | undefined, current: T | undefined, key: (value: T) => string) =>
      sent !== undefined && current !== undefined && key(sent) === key(current);
    const byId = <T,>(items: readonly T[] | undefined, id: (item: T) => string) => new Map((items ?? []).map((item) => [id(item), item] as const));
    const sentTrees = byId(sentFrom.trees, (tree) => tree.id);
    const nowTrees = byId(now?.trees, (tree) => tree.id);
    const sentEdges = byId(sentFrom.edges, serializedEdgeId);
    const nowEdges = byId(now?.edges, serializedEdgeId);
    const sentContexts = byId(sentFrom.artifacts, (context) => context.id);
    const nowContexts = byId(now?.artifacts, (context) => context.id);
    if (chunk.some(({ type }) => type === 'workspace.upsert' || type === 'tree.upsert')) {
      if (written.workspaceChanged && now && workspaceRowKey(now) === workspaceRowKey(sentFrom)) rest.workspaceChanged = false;
      for (const id of written.treeUpsertIds) if (same(sentTrees.get(id), nowTrees.get(id), treeRowKey)) rest.treeUpsertIds.delete(id);
    } else if (now) {
      // A row still differing from what the backend now holds waits; one that is gone has nothing to wait for.
      if (written.workspaceChanged && (unwritten.skipped.workspace || !workspaceWrite(now, rowsConfirmed))) rest.workspaceChanged = false;
      for (const id of written.treeUpsertIds) {
        const tree = nowTrees.get(id);
        if (!tree || unwritten.skipped.treeIds.has(id) || !treeWrite(now, tree, rowsConfirmed)) rest.treeUpsertIds.delete(id);
      }
    }
    for (const id of written.treeDeleteIds) if (!nowTrees.has(id)) rest.treeDeleteIds.delete(id);
    for (const id of written.edgeUpsertIds) if (same(sentEdges.get(id), nowEdges.get(id), edgeRowKey)) rest.edgeUpsertIds.delete(id);
    for (const id of written.edgeDeleteIds) if (!nowEdges.has(id)) rest.edgeDeleteIds.delete(id);
    for (const id of written.contextUpsertIds) if (same(sentContexts.get(id), nowContexts.get(id), contextRowKey)) rest.contextUpsertIds.delete(id);
    for (const id of written.contextDeleteIds) if (!nowContexts.has(id)) rest.contextDeleteIds.delete(id);
    for (const id of [...gone, ...notTheBackends]) {
      rest.contextUpsertIds.delete(id);
      rest.contextDeleteIds.delete(id);
    }
    if (now) {
      // A node still differing from what the backend now holds (its projection, view mark) waits.
      const probe = emptyWorkspaceDirtyDelta();
      for (const nodeId of written.nodeIds) if (rest.nodeIds.has(nodeId)) probe.nodeIds.add(nodeId);
      const still = commandsDelta(buildExplicitWorkspaceCommands(now, nodesRef.current, probe, nodeCommandProjectionRef.current,
        windowId, nodeViewedAtRef.current, nodeSeenCompletionRef.current).commands).nodeIds;
      for (const nodeId of probe.nodeIds) if (!still.has(nodeId)) rest.nodeIds.delete(nodeId);
      for (const command of chunk) {
        const nodeId = command.payload.id;
        if (typeof nodeId !== 'string' || !('composer_draft' in command.payload) || !rest.draftNodeIds.has(nodeId)) continue;
        const node = nodesRef.current[nodeId];
        if (node && serializedComposerDraft(node) === command.payload.composer_draft) rest.draftNodeIds.delete(nodeId);
      }
    }
    if (deltaIsEmpty(rest)) pendingCommandDeltaByProjectRef.current.delete(projectId);
    else pendingCommandDeltaByProjectRef.current.set(projectId, rest);
  };

  /**
   * `chunk` (from `sentFrom`) failed with `error` while carrying a read's
   * probes. A probe is only an optimisation (probeArtifacts) and must never
   * hold up the workspace's writes: one the backend refused (`rejected`: a
   * 4xx other than a conflict or a size refusal) or answered with a server
   * error PROBE_SERVER_ERRORS_KEPT times is dropped. It is asked no more, its
   * artifact stays as this window holds it, and its write leaves the pending
   * delta unless the artifact changed since the chunk was built (that change
   * still goes). A first server error, a conflict, a timeout or throttling,
   * and no answer at all are retried as before: the backend may be busy, or
   * was not reached. So is a probe sent other than as it was asked about: it
   * carries a write of this window's own, retried as any write is.
   *
   * Server errors also make the window ask the connection's capabilities
   * again: an older backend fails such a write (UNIQUE) with a 500. Returns
   * the probes dropped; the caller sends the rest again at once.
   */
  const dropFailedProbes = (projectId: string, sentFrom: Project, chunk: readonly WorkspaceCommand[], error: unknown): ReadonlySet<string> => {
    const dropped = new Set<string>();
    const probes = artifactProbesRef.current.get(projectId);
    if (!probes?.size) return dropped;
    const failure = classifyCommandFailure(error);
    const status = (error as { status?: unknown } | null)?.status;
    const serverError = failure.kind === 'retry' && typeof status === 'number' && status >= 500;
    if (!serverError && failure.kind !== 'rejected') return dropped;
    const sent = new Map((sentFrom.artifacts ?? []).map((artifact) => [artifact.id, artifact] as const));
    for (const command of chunk) {
      const id = command.payload.id;
      if (command.type !== 'context.upsert' || typeof id !== 'string') continue;
      const probe = probes.get(id);
      const artifact = sent.get(id);
      if (!probe || !artifact || contextRowKey(artifact) !== probe.row) continue;
      if (serverError && (probe.serverErrors += 1) < PROBE_SERVER_ERRORS_KEPT) continue;
      dropped.add(id);
    }
    if (dropped.size === 0) return dropped;
    const pending = pendingCommandDeltaByProjectRef.current.get(projectId);
    const now = new Map((projectsRef.current.find((candidate) => candidate.id === projectId)?.artifacts ?? [])
      .map((artifact) => [artifact.id, artifact] as const));
    for (const id of dropped) {
      probes.delete(id);
      const current = now.get(id);
      if (current && contextRowKey(current) === contextRowKey(sent.get(id)!)) pending?.contextUpsertIds.delete(id);
    }
    if (pending && deltaIsEmpty(pending)) pendingCommandDeltaByProjectRef.current.delete(projectId);
    if (serverError) forgetCapabilities(projectConnectionId(sentFrom));
    console.warn(`workspace ${projectId}: ${dropped.size} artifact probe(s) dropped, the backend failed their write (HTTP ${String(status)})`);
    return dropped;
  };

  /**
   * Send `batch` (built from `sentFrom`) in dependency-ordered chunks the
   * backend accepts, one after another, each under its own operation id.
   * Each chunk that commits leaves the pending delta; a failure throws with
   * the rest still pending. A chunk refused as too large is split again,
   * and one that failed on a read's probe goes again without it (dropFailedProbes).
   */
  const sendCommandBatch = async (projectId: string, sentFrom: Project, batch: ExplicitCommandBatch): Promise<void> => {
    const connectionId = projectConnectionId(sentFrom);
    let remaining: readonly WorkspaceCommand[] = batch.commands;
    while (remaining.length > 0) {
      const limit = batchLimitFor(connectionId);
      const chunks = chunkWorkspaceCommands(remaining, limit);
      remaining = [];
      for (let index = 0; index < chunks.length; index += 1) {
        const chunk = chunks[index];
        const body = JSON.stringify(chunk);
        const last = lastSentRef.current.get(projectId);
        const operationId = last?.body === body
          ? last.operationId
          : `cmd-${projectId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        lastSentRef.current.set(projectId, { operationId, body });
        let skipped: WorkspaceCommandsAnswer;
        try {
          const answer = await applyWorkspaceCommands(projectId, operationId, chunk);
          skipped = { ...answer, goneContextIds: answer?.goneContextIds ?? [], nameTakenContextIds: answer?.nameTakenContextIds ?? [] };
        } catch (error) {
          const failure = classifyCommandFailure(error);
          // Only a transient failure may have committed unanswered; anything else was not applied.
          if (failure.kind !== 'retry' && failure.kind !== 'conflict') lastSentRef.current.delete(projectId);
          if (failure.kind === 'retry') noteUnanswered(chunk);
          const dropped = failure.kind === 'too_many' ? undefined : dropFailedProbes(projectId, sentFrom, chunk, error);
          if (dropped?.size) {
            remaining = chunks.slice(index).flat()
              .filter((command) => command.type !== 'context.upsert' || !dropped.has(command.payload.id as string));
            break;
          }
          if (failure.kind !== 'too_many') throw error;
          const smaller = smallerCommandLimit(chunk.length, limit, failure.maxCommands);
          if (smaller >= chunk.length) throw error;
          learnedBatchLimitRef.current.set(connectionId, smaller);
          remaining = chunks.slice(index).flat();
          break;
        }
        lastSentRef.current.delete(projectId);
        commitChunk(projectId, sentFrom, batch, chunk, skipped);
      }
    }
  };

  const dropNotice = (projectId: string) => {
    if (raisedNoticesRef.current.delete(projectId)) clearWorkspaceSyncNotice(projectId);
  };

  const syncSucceeded = (projectId: string) => {
    syncStateRef.current.delete(projectId);
    dropNotice(projectId);
  };

  const retryWorkspaceSync = (projectId: string) => {
    syncStateRef.current.delete(projectId);
    dropNotice(projectId);
    dirtyRef.current = true;
  };

  /**
   * Drop this window's unsaved changes to a workspace and take the backend's
   * state back: what the store shows stops being an edit to write or to keep
   * through a re-read, and a re-read replaces it. Trees and threads made here
   * that the backend never got are reported removed, so the re-read drops them.
   */
  const discardWorkspaceChanges = (projectId: string) => {
    const discarded = mergeWorkspaceDirtyDelta(
      pendingCommandDeltaByProjectRef.current.get(projectId) ?? emptyWorkspaceDirtyDelta(),
      dirtyDeltaByProjectRef.current.get(projectId) ?? emptyWorkspaceDirtyDelta(),
    );
    pendingCommandDeltaByProjectRef.current.delete(projectId);
    dirtyDeltaByProjectRef.current.delete(projectId);
    dirtyProjectIdsRef.current.delete(projectId);
    lastSentRef.current.delete(projectId);
    syncStateRef.current.delete(projectId);
    // Names given here go with the changes that carried them, and so do the probes waiting.
    ownArtifactNamesRef.current.delete(projectId);
    ownArtifactRenamesRef.current.delete(projectId);
    artifactProbesRef.current.delete(projectId);
    dropNotice(projectId);
    const project = projectsRef.current.find((candidate) => candidate.id === projectId);
    if (!project) return;
    const nodes = nodesRef.current;
    const prevNodes = { ...prevNodesRef.current };
    prevProjectsRef.current = prevProjectsRef.current.some((candidate) => candidate.id === projectId)
      ? prevProjectsRef.current.map((candidate) => (candidate.id === projectId ? project : candidate))
      : [...prevProjectsRef.current, project];
    confirmProjectRows(project, 0);
    for (const nodeId of project.chatIds) {
      dirtyDraftNodeIdsRef?.current.delete(nodeId);
      const node = nodes[nodeId];
      if (!node) continue;
      prevNodes[nodeId] = node;
      noteNodeBaseline(project, nodes, nodeId, 0);
    }
    prevNodesRef.current = prevNodes;
    const changes: WorkspaceStructureChange[] = [{ entity: 'workspace', op: 'renamed', workspaceId: projectId }];
    for (const treeId of discarded.treeUpsertIds) changes.push({ entity: 'tree', op: 'deleted', workspaceId: projectId, treeId });
    for (const nodeId of discarded.nodeIds) changes.push({ entity: 'node', op: 'purged', workspaceId: projectId, nodeId });
    for (const operation of discarded.trashOperations) changes.push(...trashOperationRemovals(projectId, operation));
    requestWorkspaceStructureRead({ connectionId: projectConnectionId(project), changes });
  };

  const raiseNotice = (projectId: string, failure: Extract<CommandFailure, { kind: 'rejected' | 'conflict' }>) => {
    const project = projectsRef.current.find((candidate) => candidate.id === projectId);
    raisedNoticesRef.current.add(projectId);
    showWorkspaceSyncNotice({
      workspaceId: projectId,
      workspaceName: project?.name || 'Untitled workspace',
      message: failure.message,
      kind: failure.kind,
      status: failure.kind === 'conflict' ? 409 : failure.status,
      ...(failure.code ? { code: failure.code } : {}),
      retry: () => retryWorkspaceSync(projectId),
      discard: () => discardWorkspaceChanges(projectId),
    });
  };

  /**
   * A write failed. Transient failures back off (2 s doubling to a minute);
   * a conflict also re-reads the workspace to rebase and is shown only once
   * it has kept failing for a while; a refusal stops this workspace's writes
   * until the user retries or discards them.
   */
  const syncFailed = (projectId: string, error: unknown) => {
    const failure = classifyCommandFailure(error);
    const now = Date.now();
    const state = syncStateRef.current.get(projectId) ?? { failures: 0, retryAt: 0 };
    syncStateRef.current.set(projectId, state);
    if (failure.kind === 'rejected') {
      state.blocked = failure.message;
      console.warn(`workspace ${projectId}: the backend refused its unsaved changes (HTTP ${failure.status}${failure.code ? ` ${failure.code}` : ''}): ${failure.message}`);
      raiseNotice(projectId, failure);
      return;
    }
    state.failures += 1;
    state.retryAt = now + commandRetryDelay(state.failures);
    if (state.failures === 1) console.warn(`workspace persistence write failed (${projectId}); retrying:`, error);
    if (failure.kind !== 'conflict') return;
    state.conflictSince ??= now;
    const project = projectsRef.current.find((candidate) => candidate.id === projectId);
    if (project) {
      requestWorkspaceStructureRead({
        connectionId: projectConnectionId(project),
        changes: [{ entity: 'workspace', op: 'renamed', workspaceId: projectId }],
      });
    }
    if (now - state.conflictSince >= COMMAND_CONFLICT_NOTICE_AFTER_MS) raiseNotice(projectId, failure);
  };

  // A notice's actions belong to this hook: they go with it.
  useEffect(() => () => {
    for (const projectId of raisedNoticesRef.current) clearWorkspaceSyncNotice(projectId);
    raisedNoticesRef.current.clear();
  }, []);

  // Structural mutations must see new branches and must not race an older
  // queued graph write. The callback installs the server result before sync resumes.
  const runWorkspaceMutation = useCallback(async (projectId: string, mutation: () => Promise<void>) => {
    if (!hydratedRef.current) throw new Error('Workspace is still loading');
    // Shown from the local cache: the mutation waits for the remote's own data.
    const shown = projectsRef.current.find(p => p.id === projectId);
    const connectionId = shown ? projectConnectionId(shown) : LOCAL_BACKEND_CONNECTION_ID;
    if (backendConnectionProvisional(connectionId) && !await whenBackendConnectionConfirmed(connectionId)) {
      throw new Error('This remote workspace is still loading. Try again in a moment.');
    }
    if (!syncPausedRef || syncPausedRef.current) throw new Error('Another workspace operation is in progress');
    syncPausedRef.current = true;
    try {
      await workspaceSyncQueueRef.current!.whenIdle(projectId);
      const rows = await whenRowsKnown(connectionId);
      const project = projectsRef.current.find(p => p.id === projectId);
      if (!project) throw new Error('Workspace not found');
      const pendingDelta = pendingCommandDeltaByProjectRef.current.get(projectId);
      const dirtyDelta = dirtyDeltaByProjectRef.current.get(projectId);
      let delta = mergeWorkspaceDirtyDelta(
        pendingDelta ?? emptyWorkspaceDirtyDelta(),
        dirtyDelta ?? emptyWorkspaceDirtyDelta(),
      );
      delta = accumulateWorkspaceDirtyDelta(prevProjectsRef.current.find(p => p.id === projectId), project,
        prevNodesRef.current, nodesRef.current, delta, !rows);
      dropGoneContextDeletes(projectId, delta);
      const batch = buildExplicitWorkspaceCommands(project, nodesRef.current, delta, nodeCommandProjectionRef.current, windowId,
        nodeViewedAtRef.current, nodeSeenCompletionRef.current, rows);
      // Every unsaved change goes ahead of the mutation; what does not commit stays pending.
      const writing = pendingThatWrites(delta, batch.commands);
      if (deltaIsEmpty(writing)) pendingCommandDeltaByProjectRef.current.delete(projectId);
      else pendingCommandDeltaByProjectRef.current.set(projectId, writing);
      if (dirtyDelta) {
        dirtyDeltaByProjectRef.current.delete(projectId);
        dirtyProjectIdsRef.current.delete(projectId);
      }
      await sendCommandBatch(projectId, project, batch);
      syncSucceeded(projectId);
      await mutation();
    } finally {
      syncPausedRef.current = false;
    }
  }, [nodesRef, syncPausedRef, windowId]); // eslint-disable-line react-hooks/exhaustive-deps -- the send helpers read refs only

  // Periodically turn structural state and explicit draft edits into v2 commands.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const intervalId = window.setInterval(() => {
      if (
        (!dirtyRef.current
          && !dirtyDraftNodeIdsRef?.current.size
          && pendingCommandDeltaByProjectRef.current.size === 0)
        || !hydratedRef.current
      ) return;
      // Skip while a destructive async action is mid-flight (see syncPausedRef).
      if (syncPausedRef?.current) return;
      // A flush is already queued — let it drain the (possibly grown) dirty set.
      if (idleScheduledRef.current) return;

      const flush = () => {
        idleScheduledRef.current = false;
        if (!hydratedRef.current || syncPausedRef?.current) return;
        collectDirtyDrafts();
        const deltaSnapshot = new Map(dirtyDeltaByProjectRef.current);

        for (const [projectId, delta] of deltaSnapshot) {
          // A delete scanned before the backend answered that artifact gone
          // has nothing left to delete (the scan after that answer may not run).
          dropGoneContextDeletes(projectId, delta);
          if (deltaIsEmpty(delta)) continue;
          const existing = pendingCommandDeltaByProjectRef.current.get(projectId) ?? emptyWorkspaceDirtyDelta();
          pendingCommandDeltaByProjectRef.current.set(
            projectId,
            mergeWorkspaceDirtyDelta(existing, delta),
          );
        }

        dirtyRef.current = false;
        dirtyProjectIdsRef.current.clear();
        dirtyDeltaByProjectRef.current.clear();

        // Refused outright (until the user acts), or waiting out a backoff, or
        // shown from the local cache: kept pending, sent once the remote's own
        // data replaced the copy (built then, from what the store holds).
        const held = (projectId: string) => {
          const sync = syncStateRef.current.get(projectId);
          if (sync && (sync.blocked !== undefined || Date.now() < sync.retryAt)) return true;
          const project = projectsRef.current.find((candidate) => candidate.id === projectId);
          return !!project && backendConnectionProvisional(projectConnectionId(project));
        };
        for (const project of projectsRef.current) {
          if (!pendingCommandDeltaByProjectRef.current.has(project.id)) continue;
          const projectId = project.id;
          if (held(projectId)) continue;
          const queue = workspaceSyncQueueRef.current!;
          queue.enqueue(projectId, async () => {
            // A task queued behind one that failed waits out the same backoff.
            if (syncPausedRef?.current || held(projectId)) return;
            const rows = await whenRowsKnown(projectConnectionId(project));
            if (syncPausedRef?.current) return;
            const latestProject = projectsRef.current.find((candidate) => candidate.id === projectId);
            const pending = pendingCommandDeltaByProjectRef.current.get(projectId);
            if (!latestProject || !pending) return;
            const batch = buildExplicitWorkspaceCommands(
              latestProject,
              nodesRef.current,
              pending,
              nodeCommandProjectionRef.current,
              windowId,
              nodeViewedAtRef.current,
              nodeSeenCompletionRef.current,
              rows,
            );
            // What builds to nothing has nothing left to wait for.
            const writing = pendingThatWrites(pending, batch.commands);
            if (deltaIsEmpty(writing)) pendingCommandDeltaByProjectRef.current.delete(projectId);
            else pendingCommandDeltaByProjectRef.current.set(projectId, writing);
            if (batch.commands.length === 0) return;
            try {
              await sendCommandBatch(projectId, latestProject, batch);
            } catch (error) {
              syncFailed(projectId, error);
              return;
            }
            syncSucceeded(projectId);
          });
        }
      };

      idleScheduledRef.current = true;
      if (typeof window.requestIdleCallback === 'function') {
        window.requestIdleCallback(flush, { timeout: 2000 });
      } else {
        flush(); // jsdom / older Safari: run synchronously.
      }
    }, 2000);
    return () => window.clearInterval(intervalId);
  }, [nodesRef]); // eslint-disable-line react-hooks/exhaustive-deps -- syncPausedRef is a stable MutableRefObject; .current is read at call time

  // Best effort during unload: unsent structural commands go by sendBeacon.
  // Chromium queues at most ~64 KiB of beacons per page, so the active
  // workspace goes first, each workspace's chunks go in dependency order, and
  // the first that does not fit ends that workspace's (the next load reads
  // the backend again; nothing relies on this).
  useEffect(() => {
    const handleBeforeUnload = () => {
      if (!hydratedRef.current || syncPausedRef?.current) return;
      if (typeof navigator.sendBeacon !== 'function') return;
      collectDirtyDrafts();
      const deltas = new Map(pendingCommandDeltaByProjectRef.current);
      for (const [projectId, delta] of dirtyDeltaByProjectRef.current) {
        deltas.set(
          projectId,
          mergeWorkspaceDirtyDelta(deltas.get(projectId) ?? emptyWorkspaceDirtyDelta(), delta),
        );
      }
      const active = activeProjectIdRef.current;
      const order = [...deltas.keys()].sort((a, b) => Number(b === active) - Number(a === active));
      let budget = BEACON_BUDGET_BYTES;
      for (const projectId of order) {
        if (syncStateRef.current.get(projectId)?.blocked !== undefined) continue;
        const project = projectsRef.current.find((candidate) => candidate.id === projectId);
        // Built on a cached copy the remote never confirmed: nothing to send.
        if (!project || backendConnectionProvisional(projectConnectionId(project))) continue;
        const batch = buildExplicitWorkspaceCommands(
          project,
          nodesRef.current,
          deltas.get(projectId)!,
          nodeCommandProjectionRef.current,
          windowId,
          nodeViewedAtRef.current,
          nodeSeenCompletionRef.current,
          confirmedRows(projectConnectionId(project)),
        );
        if (batch.commands.length === 0) continue;
        const url = `${workspaceBackendApiBase(projectId)}/workspaces/${encodeURIComponent(serverEntityId(projectId))}/commands`;
        const limit = Math.min(BEACON_COMMANDS_PER_CHUNK, batchLimitFor(projectConnectionId(project), false));
        const stamp = Date.now();
        for (const [index, commands] of chunkWorkspaceCommands(batch.commands, limit).entries()) {
          const payload = workspaceCommandsBody(`unload-${projectId}-${stamp}-${index}`, commands);
          const blob = new Blob([backendRequestOptions(url, { body: payload }).body as string], { type: 'application/json' });
          if (blob.size > budget || !navigator.sendBeacon(url, blob)) break;
          budget -= blob.size;
        }
      }
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [nodesRef]);

  const initialActiveProjectIdRef = useRef(activeProjectId);

  /** Keep a remote thread's first page for the next boot, stamped with its connection's revision. */
  const noteRemoteTreePageNow = (connectionId: string | undefined, workspaceId: string, treeId: string, page: TreeMessagePage) => {
    const cache = remoteCacheRef.current;
    if (!cache || !connectionId || connectionId === LOCAL_BACKEND_CONNECTION_ID) return;
    const revision = connectionRevisionsRef.current.get(connectionId);
    if (!revision) return;
    const user = userIdRef.current;
    runWhenIdle(() => {
      if (connectionRevisionsRef.current.get(connectionId) !== revision) return;
      void cache.writePage(user, connectionId, revision, workspaceId, treeId, page);
    });
  };
  const noteRemoteTreePageRef = useRef(noteRemoteTreePageNow);
  noteRemoteTreePageRef.current = noteRemoteTreePageNow;

  useEffect(() => {
    let cancelled = false;
    const activeRemoteIds = new Set<string>();
    // Keep our own saved revision: settings may publish the new list globally
    // before its change event arrives. Status updates do not change updatedAt.
    const connectionRecords = new Map<string, BackendConnectionSummary>();
    const recordConnection = (connection: BackendConnectionSummary) => {
      connectionRecords.set(connection.id, connection);
      connectionRevisionsRef.current.set(connection.id, connectionRevision(connection));
    };
    const isCurrentConnection = (connection: BackendConnectionSummary) => !cancelled
      && activeRemoteIds.has(connection.id) && connectionRecords.get(connection.id) === connection;
    const cache = remoteCacheRef.current;
    const cacheUser = userId;
    // Cache-sourced workspaces per provisional connection, as installed: what
    // the remote's own metadata is merged against (remoteCacheMerge).
    const cachedOrigins = new Map<string, CachedOrigin>();
    const keepRemoteCopy = (connection: BackendConnectionSummary, snapshot: BackendSnapshot) => {
      if (!cache) return;
      const { connectionId: _connectionId, ...received } = snapshot;
      const revision = connectionRevision(connection);
      runWhenIdle(() => {
        if (cancelled || connectionRevisionsRef.current.get(connection.id) !== revision) return;
        void cache.writeSnapshot(cacheUser, connection.id, revision, received as CachedRemoteSnapshot);
      });
    };

    // ── The visible remote thread, read alongside its metadata ─────────────
    // A window last on a remote workspace names its connection in the id: its
    // thread's first page starts as soon as the local backend (the proxy)
    // answers, instead of after local metadata → connection list → remote
    // metadata. Its result goes in with the metadata (bounded, like the local
    // eager load) or to the tree read pool, never read twice.
    const preferredAtBoot = resolveActiveProjectForWindow(initialActiveProjectIdRef.current);
    const bootConnectionId = remoteConnectionOf(preferredAtBoot);
    let resolveLocalReachable: () => void = () => {};
    const localReachable = new Promise<void>((resolve) => { resolveLocalReachable = resolve; });
    // The connection list is local too: start it then, to check a cached copy's revision.
    const earlyConnections: Promise<BackendConnectionSummary[] | null> | null = bootConnectionId && typeof listBackendConnections === 'function'
      ? localReachable.then(() => listBackendConnections()).catch(() => null)
      : null;
    const cachedConnection: Promise<CachedRemoteConnection | null> = bootConnectionId && cache
      ? cache.readConnection(cacheUser, bootConnectionId)
      : Promise.resolve(null);
    type BootRead = {
      connectionId: string; workspaceId: string; treeId: string;
      controller: AbortController; promise: Promise<TreeMessagePage>;
      page: TreeMessagePage | null; done: boolean; claimed: boolean;
    };
    let bootRead: BootRead | null = null;
    const bootReadReady: Promise<BootRead | null> = bootConnectionId && preferredAtBoot ? (async () => {
      const treeId = bootTreeFor(await cachedConnection, preferredAtBoot, bootConnectionId);
      if (!treeId || cancelled) return null;
      await localReachable;
      if (cancelled) return null;
      const controller = new AbortController();
      const read: BootRead = {
        connectionId: bootConnectionId, workspaceId: preferredAtBoot, treeId, controller,
        promise: fetchTreeFirstPage(preferredAtBoot, treeId, bootConnectionId, controller.signal),
        page: null, done: false, claimed: false,
      };
      read.promise.then((page) => {
        read.page = page;
        read.done = true;
        noteRemoteTreePageRef.current(bootConnectionId, preferredAtBoot, treeId, page);
      }, () => { read.done = true; });
      bootRead = read;
      return read;
    })().catch(() => null) : Promise.resolve(null);
    /**
     * Put the boot read in with `connectionId`'s workspaces in `state` (about
     * to be installed): the visible thread's placeholders it fits get their
     * messages now; the rest (a running turn, a page the metadata outran, one
     * still on its way) go to the read pool, checked against the metadata.
     * Over a cached copy (`fromCache`) it is fresher than what it is checked
     * against, so it is taken as is, and kept for the metadata when the copy
     * already shows the whole thread. Returns whether the visible thread has
     * nothing left to load.
     */
    const claimBootRead = (connectionId: string, state: HydratedState,
      { rereadNodeIds = new Set<string>(), fromCache = false }: { rereadNodeIds?: ReadonlySet<string>; fromCache?: boolean } = {},
    ): boolean => {
      const read = bootRead;
      const visible = state.projects.find((project) => project.id === state.activeProjectId);
      const waiting = (project: Project | undefined, treeId: string | null | undefined) => (project && treeId
        ? project.chatIds.filter((nodeId) => {
          const node = state.nodes[nodeId];
          return !!node && !node.deletedAt && node.messagesLoaded === false && !node.historyBefore
            && (node.messages.length === 0 || rereadNodeIds.has(nodeId))
            && findTreeIdForNode(nodeId, project) === treeId;
        })
        : []);
      const project = read && read.connectionId === connectionId && !read.claimed
        ? state.projects.find((candidate) => candidate.id === read.workspaceId) : undefined;
      if (read && project?.trees.some((candidate) => candidate.id === read.treeId)) {
        let candidates = waiting(project, read.treeId);
        if (!fromCache || candidates.length > 0) {
          read.claimed = true;
          if (read.page && candidates.length > 0) {
            const page = read.page;
            const result = installMatchingPage(state.nodes, page, candidates,
              fromCache ? (nodeId, node) => pageShowable(page, nodeId, node) : undefined);
            state.nodes = result.nodes;
            candidates = candidates.filter((nodeId) => !result.installed.includes(nodeId));
          }
          if (candidates.length > 0 && treeRequestsRef.current) {
            const known = new Map(candidates.map((nodeId) => [nodeId, state.nodes[nodeId]] as const));
            const checked = fromCache ? read.promise : read.promise.then((page) => {
              if (pageBehindNodes(page, known)) throw new Error('The thread moved on while it was read');
              return page;
            });
            void checked.catch(() => {});
            treeRequestsRef.current.seed(connectionId, read.workspaceId, read.treeId, checked, read.controller);
          }
        }
      }
      return !visible || projectConnectionId(visible) !== connectionId || waiting(visible, visible.activeTreeId).length === 0;
    };
    const remoteControllers = new Map<string, AbortController>();
    const retryingRemoteIds = new Map<string, BackendConnectionSummary>();
    const retryWaiters = new Map<string, () => void>();
    const retryRequested = new Set<string>();
    const onRetryRemote = (event: Event) => {
      const id = (event as CustomEvent<{ connectionId: string }>).detail?.connectionId;
      if (!activeRemoteIds.has(id)) return;
      const wake = retryWaiters.get(id);
      // Tell the caller whether a load acted on this; after hydration the gateway owns recovery.
      if (wake || remoteControllers.has(id)) event.preventDefault();
      if (wake) wake(); else retryRequested.add(id);
    };
    window.addEventListener(REMOTE_WORKSPACE_RETRY_EVENT, onRetryRemote);
    const waitForRemoteRetry = (id: string, delay: number) => new Promise<void>(resolve => {
      if (retryRequested.delete(id)) { resolve(); return; }
      const done = () => { retryWaiters.delete(id); resolve(); };
      const timer = window.setTimeout(done, delay);
      retryWaiters.set(id, () => { window.clearTimeout(timer); done(); });
    });
    const installNodes = (next: Record<string, ChatNodeState>) => {
      nodesRef.current = next;
      if (structureVersionRef) structureVersionRef.current += 1;
      setNodes(next);
    };
    const finishHydration = (hydrateSource: string) => {
      startupMarkOnce('state_hydrate_done', { hydrateSource });
      // The frame after the hydrated workspace has rendered and painted.
      requestAnimationFrame(() => requestAnimationFrame(() => startupMarkOnce('workspace_painted')));
      setHydrationError(null);
      setHydrated(true);
    };
    startupMarkOnce('state_hydrate_start');
    // The hydration barrier: never finalize hydration until the backend has
    // actually answered. On cold start the renderer runs before the backend is
    // listening, so the first fetch rejects (ECONNREFUSED). A REJECTED fetch is
    // "not ready yet" → wait and retry; it is NEVER interpreted as an empty
    // database. A RESOLVED value (even []) means the backend answered → proceed
    // and finalize. This is what keeps a startup race from wiping the UI to
    // empty over a DB that holds every workspace.
    type BackendSnapshot = { connectionId: string; workspaces: unknown[] };
    const appendBackendSnapshot = (state: HydratedState, snapshot: BackendSnapshot): number => {
      const rawBackend = snapshot.workspaces.filter(
        (workspace): workspace is Record<string, unknown> => !!workspace && typeof workspace === 'object',
      );
      const hydratedSnapshot = hydrateBackendWorkspaces(rawBackend, null, snapshot.connectionId);
      const seenProjectIds = new Set(state.projects.map((project) => project.id));
      const seenNodeIds = new Set(Object.keys(state.nodes));
      let addedProjects = 0;

      for (const project of hydratedSnapshot.projects) {
        if (seenProjectIds.has(project.id)) {
          console.warn(`workspace id collision across backends; skipping ${project.id} from ${snapshot.connectionId}`);
          continue;
        }
        const duplicateNode = project.chatIds.find((nodeId) => seenNodeIds.has(nodeId));
        if (duplicateNode) {
          console.warn(`node id collision across backends; skipping workspace ${project.id} (${duplicateNode})`);
          continue;
        }
        const taggedProject = snapshot.connectionId === LOCAL_BACKEND_CONNECTION_ID
          ? project
          : { ...project, backendConnectionId: snapshot.connectionId };
        state.projects.push(taggedProject);
        addedProjects += 1;
        seenProjectIds.add(project.id);
        for (const nodeId of project.chatIds) {
          seenNodeIds.add(nodeId);
          const node = hydratedSnapshot.nodes[nodeId];
          if (node) state.nodes[nodeId] = node;
        }
      }
      return addedProjects;
    };
    const replaceBackendSnapshot = (state: HydratedState, snapshot: BackendSnapshot): number => {
      const partial = isFirstScreenSnapshot(snapshot.workspaces);
      const cachedProjects = new Map(state.projects.filter(project => project.backendConnectionId === snapshot.connectionId)
        .map(project => [project.id, project]));
      const cachedNodes = { ...state.nodes };
      const retainedProjects: Project[] = [];
      let removedProjects = 0;
      for (const project of state.projects) {
        const connectionId = projectConnectionId(project);
        if (connectionId !== snapshot.connectionId) {
          retainedProjects.push(project);
          continue;
        }
        removedProjects += 1;
        for (const nodeId of project.chatIds) delete state.nodes[nodeId];
      }
      state.projects = retainedProjects;
      const changed = removedProjects + appendBackendSnapshot(state, snapshot);
      const listedNodeIds = new Set(Object.keys(state.nodes));
      // A metadata refresh cannot replace already-loaded history, unsent work
      // or replay watermarks. The durable event feeds reconcile missed output;
      // server removals still win because absent entities are not reintroduced.
      state.projects = state.projects.map(project => {
        const cached = cachedProjects.get(project.id);
        if (!cached) return project;
        if (partial) project = retainUnlistedThreads(project, cached, listedNodeIds);
        for (const id of project.chatIds) {
          const node = state.nodes[id], held = cachedNodes[id];
          if (!node && held) state.nodes[id] = held;
          if (!node || !held) continue;
          state.nodes[id] = { ...node, ...held,
            messageCount: Math.max(node.messageCount ?? 0, held.messageCount ?? held.messages.length),
          };
        }
        return { ...project, activeTreeId: project.trees.some(tree => tree.id === cached.activeTreeId) ? cached.activeTreeId : project.activeTreeId };
      });
      return changed;
    };
    /**
     * The remote answered for a connection shown from the local cache. Unlike
     * a live refresh (above), cached nodes are not current, so they never win:
     * the answer replaces them except where this window changed something
     * since the copy went in (remoteCacheMerge). Mutates `state`.
     */
    const mergeCachedSnapshot = (state: HydratedState, snapshot: BackendSnapshot, origin: CachedOrigin) => {
      const ofConnection = (project: Project) => projectConnectionId(project) === snapshot.connectionId;
      const held = state.projects.filter(ofConnection);
      const retained = state.projects.filter((project) => !ofConnection(project));
      const heldNodeIds = new Set(held.flatMap((project) => project.chatIds));
      const freshState: HydratedState = {
        projects: [...retained], activeProjectId: null,
        nodes: Object.fromEntries(Object.entries(state.nodes).filter(([nodeId]) => !heldNodeIds.has(nodeId))),
      };
      appendBackendSnapshot(freshState, snapshot);
      const freshProjects = freshState.projects.slice(retained.length);
      const freshNodes: Record<string, ChatNodeState> = {};
      for (const project of freshProjects) {
        for (const nodeId of project.chatIds) if (freshState.nodes[nodeId]) freshNodes[nodeId] = freshState.nodes[nodeId];
      }
      const merge = mergeFreshOverCached(origin, { projects: held, nodes: state.nodes }, { projects: freshProjects, nodes: freshNodes },
        isFirstScreenSnapshot(snapshot.workspaces));
      for (const nodeId of heldNodeIds) delete state.nodes[nodeId];
      state.projects = [...retained, ...merge.projects];
      Object.assign(state.nodes, merge.nodes);
      return merge;
    };
    type CachedBoot = {
      connection: BackendConnectionSummary; snapshot: CachedRemoteSnapshot;
      activeTrees: Record<string, string>; page: TreeMessagePage | null; treeId: string | null;
    };
    /**
     * Put a valid cached copy of the boot connection into `state`, read-only
     * (the connection is provisional until it answers), with this user's last
     * thread per workspace and the visible thread's cached first page.
     */
    const installCachedBoot = (state: HydratedState, cached: CachedBoot): void => {
      const connectionId = cached.connection.id;
      const before = state.projects.length;
      appendBackendSnapshot(state, { ...cached.snapshot, connectionId });
      const installedIds = new Set(state.projects.slice(before).map((project) => project.id));
      if (installedIds.size === 0) return;
      state.projects = state.projects.map((project) => {
        const treeId = installedIds.has(project.id) ? cached.activeTrees[project.id] : undefined;
        return treeId && treeId !== project.activeTreeId && project.trees.some((tree) => tree.id === treeId)
          ? { ...project, activeTreeId: treeId } : project;
      });
      const visible = state.projects.find((project) => project.id === preferredAtBoot && installedIds.has(project.id));
      if (cached.page && visible?.activeTreeId && visible.activeTreeId === cached.treeId) {
        const page = cached.page;
        const candidates = visible.chatIds.filter((nodeId) => {
          const node = state.nodes[nodeId];
          return !!node && !node.deletedAt && node.messagesLoaded === false && node.messages.length === 0
            && findTreeIdForNode(nodeId, visible) === visible.activeTreeId;
        });
        state.nodes = installMatchingPage(state.nodes, page, candidates, (nodeId, node) => pageShowable(page, nodeId, node)).nodes;
      }
      markBackendConnectionProvisional(connectionId);
      // What the remote's answer is merged against: the copy as shown now.
      const origin = { projects: new Map<string, Project>(), nodes: new Map<string, ChatNodeState>() };
      for (const project of state.projects) {
        if (!installedIds.has(project.id)) continue;
        origin.projects.set(project.id, project);
        for (const nodeId of project.chatIds) if (state.nodes[nodeId]) origin.nodes.set(nodeId, state.nodes[nodeId]);
      }
      cachedOrigins.set(connectionId, origin);
      // The live read takes the thread's remaining placeholders (it is newer than the copy).
      const view: HydratedState = { ...state, activeProjectId: visible?.id ?? state.activeProjectId };
      const settled = claimBootRead(connectionId, view, { fromCache: true });
      state.nodes = view.nodes;
      if (visible && settled) markRemoteFirstPaint(connectionId);
      console.info(`remote workspaces shown from the local copy (${cached.connection.name}) until it answers`);
    };
    /** A cached copy of the boot connection that its saved revision still vouches for. */
    const validCachedBoot = async (): Promise<CachedBoot | null> => {
      if (!bootConnectionId || !preferredAtBoot || !cache || !earlyConnections) return null;
      const cached = await cachedConnection;
      if (!cached?.snapshot || cancelled) return null;
      let timer: number | undefined;
      const connections = await Promise.race([
        earlyConnections,
        new Promise<undefined>((resolve) => { timer = window.setTimeout(() => resolve(undefined), CACHED_BOOT_DISCOVERY_WAIT_MS); }),
      ]);
      window.clearTimeout(timer);
      // Unknown (slow or failed list): no copy, the remote loads as it always has.
      if (!connections || cancelled) return null;
      const connection = connections.find((candidate) => candidate.id === bootConnectionId);
      if (!connection || connectionRevision(connection) !== cached.revision) {
        void cache.clearConnection(cacheUser, bootConnectionId);
        return null;
      }
      const treeId = bootTreeFor(cached, preferredAtBoot, bootConnectionId);
      const page = treeId ? await cache.readPage(cacheUser, bootConnectionId, cached.revision, preferredAtBoot, treeId) : null;
      return { connection, snapshot: cached.snapshot, activeTrees: cached.activeTrees, page, treeId };
    };
    const firstScreenOptions = (connectionId: string) => ({
      firstScreen: {
        nodeIds: connectionId === LOCAL_BACKEND_CONNECTION_ID
          ? localFirstScreenNodeIds()
          : rememberedPaneNodeIds()
            .filter(id => namesRemoteEntity(id) && remoteEntityIdentity(id)?.connectionId === connectionId)
            .map(id => serverEntityId(id, connectionId))
            .filter(id => !id.includes(',') && id.length <= 256),
      },
    });
    const fetchRemoteSnapshot = async (
      connection: BackendConnectionSummary,
      logFailure = true,
    ): Promise<BackendSnapshot | null> => {
      if (!isCurrentConnection(connection)) return null;
      const controller = new AbortController();
      remoteControllers.set(connection.id, controller);
      let timedOut = false;
      const timer = window.setTimeout(() => { timedOut = true; controller.abort(); }, REMOTE_HYDRATION_TIMEOUT_MS);
      markRemoteRecoveryRetrying(connection.id);
      try {
        const workspaces = await fetchAllWorkspacesMeta(connection.id, controller.signal, firstScreenOptions(connection.id));
        if (!isCurrentConnection(connection) || controller.signal.aborted) return null;
        retryRequested.delete(connection.id);
        clearRemoteRecoveryIssue(connection.id);
        const snapshot: BackendSnapshot = { connectionId: connection.id, workspaces };
        keepRemoteCopy(connection, snapshot);
        return snapshot;
      } catch (err) {
        if (!isCurrentConnection(connection)) return null;
        const failure = timedOut ? new Error('The remote connection timed out while loading workspaces.') : err;
        reportRemoteRecoveryFailure(connection, failure);
        if (logFailure) console.warn(`remote backend unavailable (${connection.name}):`, failure);
        return null;
      } finally {
        window.clearTimeout(timer);
        if (remoteControllers.get(connection.id) === controller) remoteControllers.delete(connection.id);
      }
    };
    type RemoteFetchResult = { connection: BackendConnectionSummary; snapshot: BackendSnapshot | null };
    type RemoteDiscovery = { connections: BackendConnectionSummary[]; remoteFetches: Promise<RemoteFetchResult>[] };
    let remoteDiscovery: Promise<RemoteDiscovery> | null = null;
    const discoverRemotes = (): Promise<RemoteDiscovery> => remoteDiscovery ??= Promise.resolve().then(async () => {
      // A list taken early (boot on a remote workspace) is reused; a failed one is asked again.
      const connections = (earlyConnections && await earlyConnections)
        ?? (typeof listBackendConnections === 'function' ? await listBackendConnections().catch(() => []) : []);
      if (cancelled) return { connections: [], remoteFetches: [] };
      setKnownBackendConnections(connections);
      for (const connection of connections) {
        activeRemoteIds.add(connection.id);
        recordConnection(connection);
      }
      return { connections, remoteFetches: connections.map(async (connection): Promise<RemoteFetchResult> => ({
        connection, snapshot: await fetchRemoteSnapshot(connection),
      })) };
    });
    /**
     * Wait for the LOCAL backend only. Remote discovery and snapshot fetches start after local metadata
     * confirms the backend is ready (and overlap local state installation) but returned as pending promises: the
     * caller decides whether to block on them. In the measured real launch the
     * remote SSH tunnel spent the full 8s timeout before the retry succeeded in
     * 0.5s — holding the whole UI behind it turned a ~0.5s boot into ~8.5s.
     */
    const awaitLocalSnapshot = async (): Promise<{
      localWorkspaces: unknown[];
      /** Only the first screen of the local structure; a full read follows hydration (useStructureSync). */
      localPartial: boolean;
      remotes: Promise<RemoteDiscovery>;
    } | null> => {
      for (;;) {
        if (cancelled) return null;
        try {
          // Capability probe is advisory: we log a v2 mismatch but do not gate
          // on it. Sharing the same attempt as the workspace fetch keeps the
          // readiness signal single-sourced — if the backend is up enough to
          // answer /workspaces/all, we proceed.
          try {
            // Read here for this machine, so writes need not ask (batchLimitFor).
            batchLimitProbesRef.current.add(LOCAL_BACKEND_CONNECTION_ID);
            const capabilitiesPromise = fetchPersistenceCapabilities();
            void capabilitiesPromise.then((capabilities) => {
              // The local backend (and with it every remote's proxy) is up.
              resolveLocalReachable();
              // Server attention (and with it completion facts, completionFacts.ts).
              noteServerAttentionCapabilities(LOCAL_BACKEND_CONNECTION_ID, capabilities);
              learnCapabilities(advertisedBatchLimitRef.current, artifactWriteAnswersRef.current, workspaceWritesRef.current,
                takesTrashOperationsRef.current, LOCAL_BACKEND_CONNECTION_ID, capabilities);
              const v2Available =
                capabilities.protocolVersion >= 2
                && capabilities.authoritativeTurnPersistence
                && capabilities.durableNodePrerequisite
                && capabilities.explicitCommands
                && capabilities.backgroundWorkspaceSync === false;
              if (!v2Available) {
                console.warn('backend does not advertise the required persistence v2 capabilities');
              }
            }).catch(() => {
              // Advisory only. The meta request below is the readiness gate.
            });
          } catch {
            // A synchronous probe failure is advisory too. The workspace meta
            // request below remains the sole readiness signal.
          }
          // Meta mode: structure + per-node counts, NO message bodies. Bodies
          // for the active tree are eager-loaded below; other trees load on
          // demand when opened. This is what shrinks the boot payload from the
          // whole-forest 13MB to a ~structural fraction. Only the first screen
          // of it: each workspace's recent threads, its active one and those
          // this window's restored panes show; the rest follows hydration.
          const localWorkspaces = await fetchAllWorkspacesMeta(LOCAL_BACKEND_CONNECTION_ID, undefined,
            firstScreenOptions(LOCAL_BACKEND_CONNECTION_ID));
          resolveLocalReachable();
          if (cancelled) return null;
          setHydrationError(null);
          return { localWorkspaces, localPartial: isFirstScreenSnapshot(localWorkspaces), remotes: discoverRemotes() };
        } catch (error) {
          if (cancelled) return null;
          setHydrationError(error instanceof Error ? error.message : String(error));
          // Connection-level failure: the backend is still starting. Wait and
          // retry — do NOT finalize as empty.
          await new Promise<void>((resolve) => {
            const done = () => { retryHydrationRef.current = null; resolve(); };
            const timer = window.setTimeout(done, HYDRATION_RETRY_DELAY_MS);
            retryHydrationRef.current = () => { window.clearTimeout(timer); done(); };
          });
        }
      }
    };
    // Which project the window wanted on boot, and which one we auto-selected
    // in its place because it was not in the local snapshot (typically: the
    // window was last on a remote workspace). When that remote snapshot lands
    // and the user has not navigated away from the auto-selection, restore the
    // preference.
    let pendingPreferredActiveId: string | null = null;
    let autoSelectedActiveId: string | null = null;
    const openOnWorkspace = (projects: readonly Project[], preferred: string | null): string | null => {
      const { activeId, pendingPreferredId } = resolveOpenableWorkspace(projects, preferred);
      if (pendingPreferredId !== null) {
        pendingPreferredActiveId = pendingPreferredId;
        autoSelectedActiveId = activeId;
      }
      return activeId;
    };
    /** Hold `connectionId`'s metadata briefly for the boot read, as the local eager load holds first paint. */
    const waitForBootRead = async (connectionId: string): Promise<void> => {
      const read = await bootReadReady;
      if (!read || read.connectionId !== connectionId || read.done || read.claimed
        || pendingPreferredActiveId !== read.workspaceId || cachedOrigins.has(connectionId)) return;
      let timer: number | undefined;
      await Promise.race([
        read.promise.catch(() => {}),
        new Promise<void>((resolve) => { timer = window.setTimeout(resolve, ACTIVE_TREE_EAGER_BUDGET_MS); }),
      ]);
      window.clearTimeout(timer);
    };
    // Remote snapshots may resolve before the local state is installed. Merging
    // into projectsRef before that would be overwritten by the local install, so
    // remote merges wait on this barrier.
    let resolveLocalInstalled: () => void = () => {};
    const localInstalled = new Promise<void>((resolve) => { resolveLocalInstalled = resolve; });
    const applyRemoteSnapshot = (connection: BackendConnectionSummary, snapshot: BackendSnapshot, replace = true): void => {
      if (!isCurrentConnection(connection)) return;
      markBackendConnectionReady(connection.id);
      confirmBackendConnection(connection.id);
      // Asks what it takes, once, ahead of its first write.
      batchLimitFor(connection.id);
      const projectsBefore = new Map(projectsRef.current.map((project) => [project.id, project] as const));
      const nodesBefore = nodesRef.current;
      const nextState: HydratedState = {
        projects: [...projectsRef.current],
        activeProjectId: activeProjectIdRef.current,
        nodes: { ...nodesRef.current },
      };
      // Shown from the local cache until now: the remote's answer replaces the
      // copy outright, keeping only what this window changed meanwhile.
      const origin = cachedOrigins.get(connection.id);
      if (origin && isFirstScreenSnapshot(snapshot.workspaces)) {
        // The copy came from a prior remote read. A later full read can prove
        // its unlisted rows were removed; rows made here are not in the origin.
        for (const project of origin.projects.values()) noteProjectHeld(heldSinceRef.current, project, 0);
      }
      const merge = origin ? mergeCachedSnapshot(nextState, snapshot, origin) : null;
      const changedProjects = merge
        ? merge.projects.length + origin!.projects.size
        : replace ? replaceBackendSnapshot(nextState, snapshot) : appendBackendSnapshot(nextState, snapshot);
      if (changedProjects > 0) {
        // The backend holds what the snapshot installs: the dirty scan takes
        // it as loaded, as hydration does, instead of writing it all back. A
        // workspace already in the store keeps its nodes' live state (and
        // with it any unsaved edit, which the node projections still see);
        // its trees and edges are the snapshot's now.
        const answered = merge ? merge.fresh.projects : hydrateBackendWorkspaces(snapshot.workspaces, null, connection.id).projects;
        const answeredTreeIds = new Set(answered.flatMap((project) => project.trees.map((tree) => tree.id)));
        const freshById = merge ? new Map(merge.fresh.projects.map((project) => [project.id, project] as const)) : null;
        for (const project of nextState.projects) {
          if (projectConnectionId(project) !== connection.id) continue;
          const before = projectsBefore.get(project.id);
          if (before === project) continue;
          if (merge) {
            const fresh = freshById!.get(project.id);
            if (!fresh) continue; // made here meanwhile: still to be written
            const nodeIds = new Set(project.chatIds);
            const treeIds = new Set(project.trees.map((tree) => tree.id));
            const edgeIds = new Set(project.edges.map(serializedEdgeId));
            // Everything the remote answered, except what this window changed:
            // that keeps being measured against the remote's row, so it is written.
            const base = origin!.projects.get(project.id);
            rememberBackendInstalled(backendInstalledRef.current, {
              projectId: project.id,
              newProject: !before,
              nodeIds: fresh.chatIds.filter((nodeId) => nodeIds.has(nodeId) && !merge.editedNodeIds.has(nodeId)),
              treeIds: fresh.trees.map((tree) => tree.id).filter((id) => treeIds.has(id) && !merge.localTreeIds.has(id)),
              edgeIds: fresh.edges.map(serializedEdgeId).filter((id) => edgeIds.has(id) && !merge.localEdgeIds.has(id)),
              contextIds: (fresh.artifacts ?? []).map((artifact) => artifact.id).filter((id) => !merge.localArtifactIds.has(id)),
              // Unchanged here (the thread on screen aside, unless picked meanwhile): the remote's row.
              workspaceRow: !!before && (!base || before.activeTreeId === base.activeTreeId)
                && workspaceRowKey({ ...project, activeTreeId: fresh.activeTreeId }) === workspaceRowKey(fresh),
            });
            const at = Date.now();
            for (const nodeId of fresh.chatIds) {
              if (merge.editedNodeIds.has(nodeId)) noteNodeBaseline(fresh, merge.fresh.nodes, nodeId, at);
            }
            continue;
          }
          rememberBackendInstalled(backendInstalledRef.current, {
            projectId: project.id,
            newProject: !before,
            nodeIds: before ? project.chatIds.filter((nodeId) => !nodesBefore[nodeId]) : project.chatIds,
            // Not one a first screen left out: it is as this window holds it.
            treeIds: project.trees.map((tree) => tree.id).filter((id) => answeredTreeIds.has(id)),
            edgeIds: project.edges.map(serializedEdgeId),
          });
        }
        const activeStillExists = nextState.projects.some(
          (project) => project.id === nextState.activeProjectId,
        );
        if (!activeStillExists) {
          nextState.activeProjectId = resolveOpenableWorkspace(nextState.projects, initialActiveProjectIdRef.current).activeId;
        } else if (
          pendingPreferredActiveId !== null
          && nextState.activeProjectId === autoSelectedActiveId
          && nextState.projects.some((project) => project.id === pendingPreferredActiveId)
        ) {
          nextState.activeProjectId = pendingPreferredActiveId;
          pendingPreferredActiveId = null;
          autoSelectedActiveId = null;
        }
        // The visible thread's first page, read alongside this metadata.
        const visibleSettled = claimBootRead(connection.id, nextState, { rereadNodeIds: merge?.rereadNodeIds });
        if (origin) {
          cachedOrigins.delete(connection.id);
          // Writes held for the copy go now, built from what the store holds.
          confirmBackendConnection(connection.id);
          dirtyRef.current = true;
        }
        projectsRef.current = nextState.projects;
        activeProjectIdRef.current = nextState.activeProjectId;
        setProjects(nextState.projects);
        setActiveProjectId(nextState.activeProjectId);
        installNodes(nextState.nodes);
        if (visibleSettled) markRemoteFirstPaint(connection.id);
        // Exactly what the remote answered: what the store keeps beside it (a
        // kept edit, this window's own open tree, local work) is not its yet.
        const loadedAt = Date.now();
        for (const project of answered) {
          confirmProjectRows(project, loadedAt);
          noteProjectHeld(heldSinceRef.current, project, loadedAt);
        }
      } else {
        if (origin) {
          cachedOrigins.delete(connection.id);
          confirmBackendConnection(connection.id);
        }
        // Nothing of it to show.
        markRemoteFirstPaint(connection.id);
      }
      if (isFirstScreenSnapshot(snapshot.workspaces)) markStructurePartial(connection.id);
      console.info(`remote backend hydrated (${connection.name}); reconciled ${changedProjects} workspace(s)`);
    };
    const retryRemoteHydration = async (connection: BackendConnectionSummary, replace = true): Promise<void> => {
      if (!isCurrentConnection(connection) || retryingRemoteIds.get(connection.id) === connection) return;
      retryingRemoteIds.set(connection.id, connection);
      try {
        let retryDelay = REMOTE_HYDRATION_RETRY_INITIAL_MS;
        while (isCurrentConnection(connection)) {
          await waitForRemoteRetry(connection.id, retryDelay);
          if (!isCurrentConnection(connection)) return;

          if (backendConnectionUnavailable(connection.id)) {
            const generation = backendConnectionGeneration(connection.id);
            // Metadata can recover even while a separate health check is slow. A late
            // health reply must not make an already hydrated connection provisional again.
            void probeBackendHealth(connection.id, 5000).then(health => {
              if (health === 'ready' && isCurrentConnection(connection) && backendConnectionUnavailable(connection.id)
                && generation === backendConnectionGeneration(connection.id)) {
                markBackendConnectionProvisional(connection.id);
                markBackendConnectionReady(connection.id);
              }
            });
          }
          const snapshot = await fetchRemoteSnapshot(connection, false);
          if (!isCurrentConnection(connection)) return;
          if (!snapshot) {
            retryDelay = Math.min(retryDelay * 2, REMOTE_HYDRATION_RETRY_MAX_MS);
            continue;
          }
          applyRemoteSnapshot(connection, snapshot, replace);
          return;
        }
      } finally {
        if (retryingRemoteIds.get(connection.id) === connection) retryingRemoteIds.delete(connection.id);
      }
    };
    const removeRemoteSnapshot = (connectionId: string): void => {
      // A cached copy goes with it; writes held for it are released (the connection refuses them now).
      cachedOrigins.delete(connectionId);
      confirmBackendConnection(connectionId);
      // What it advertised goes too, whether or not a workspace of it is shown:
      // an edited connection may point at another (older) machine.
      forgetCapabilities(connectionId, true);
      const removed = projectsRef.current.filter(project => project.backendConnectionId === connectionId
        || remoteEntityIdentity(project.id)?.connectionId === connectionId);
      if (removed.length === 0) return;
      const removedIds = new Set(removed.map(project => project.id));
      const nextProjects = projectsRef.current.filter(project => !removedIds.has(project.id));
      const nextNodes = { ...nodesRef.current };
      for (const project of removed) {
        dirtyDeltaByProjectRef.current.delete(project.id);
        pendingCommandDeltaByProjectRef.current.delete(project.id);
        dirtyProjectIdsRef.current.delete(project.id);
        syncStateRef.current.delete(project.id);
        lastSentRef.current.delete(project.id);
        dropNotice(project.id);
        for (const nodeId of project.chatIds) {
          delete nextNodes[nodeId];
          nodeCommandProjectionRef.current.delete(nodeId);
          confirmedNodeTitlesRef.current.delete(nodeId);
          nodeViewedAtRef.current.delete(nodeId);
          nodeSeenCompletionRef.current.delete(nodeId);
          dirtyDraftNodeIdsRef?.current.delete(nodeId);
        }
      }
      if (removedIds.has(activeProjectIdRef.current ?? '')) {
        pendingPreferredActiveId = activeProjectIdRef.current;
        // Never the assistant's hidden system workspace (see the boot resolution below).
        const nextActive = firstLiveUserWorkspaceId(nextProjects);
        autoSelectedActiveId = nextActive;
        activeProjectIdRef.current = nextActive;
        setActiveProjectId(nextActive);
      }
      projectsRef.current = nextProjects;
      setProjects(nextProjects);
      installNodes(nextNodes);
    };
    const onRemoteUnavailable = (event: Event) => {
      const connectionId = (event as CustomEvent<{ connectionId: string }>).detail?.connectionId;
      if (!activeRemoteIds.has(connectionId)) return;
      // Keep the visible snapshot and its pane identity while offline. The
      // connection-state barrier rejects writes until metadata answers again.
      // Only explicit connection removal clears these cached entities below.
      const connection = connectionRecords.get(connectionId);
      if (connection) void retryRemoteHydration(connection);
    };
    window.addEventListener(BACKEND_CONNECTION_UNAVAILABLE, onRemoteUnavailable);
    const mergeRemoteWhenReady = async (fetch: Promise<RemoteFetchResult>, replace = true): Promise<void> => {
      const { connection, snapshot } = await fetch;
      await localInstalled;
      if (snapshot) await waitForBootRead(connection.id);
      if (!isCurrentConnection(connection)) return;
      if (snapshot) {
        applyRemoteSnapshot(connection, snapshot, replace);
        return;
      }
      // Nothing visible comes from it unless the window waits for one of its workspaces.
      const active = projectsRef.current.find((project) => project.id === activeProjectIdRef.current);
      if ((!active || projectConnectionId(active) !== connection.id) && remoteConnectionOf(pendingPreferredActiveId) !== connection.id) {
        markRemoteFirstPaint(connection.id);
      }
      void retryRemoteHydration(connection, replace);
    };
    // New or edited connections load immediately. Unchanged saved records keep
    // their live history; a new target/credential revision gets a fresh cache.
    const knownConnectionIds = new Set<string>();
    let refreshingConnections = false;
    const onConnectionsChanged = async () => {
      if (refreshingConnections) return;
      refreshingConnections = true;
      try {
        await localInstalled;
        await discoverRemotes(); // A late initial list must not restore a removed connection.
        if (cancelled) return;
        const connections = await listBackendConnections();
        if (cancelled) return;
        setKnownBackendConnections(connections);
        const currentIds = new Set(connections.map(connection => connection.id));
        for (const id of activeRemoteIds) {
          const next = connections.find(connection => connection.id === id);
          const previous = connectionRecords.get(id);
          if (currentIds.has(id) && previous && next && connectionRevision(previous) === connectionRevision(next)) continue;
          activeRemoteIds.delete(id); knownConnectionIds.delete(id); retryRequested.delete(id);
          connectionRecords.delete(id);
          connectionRevisionsRef.current.delete(id);
          // Invalidate even when already offline: an old HTTP response or SSE
          // frame must not land in the replacement machine's identical IDs.
          markBackendConnectionUnavailable(id, true);
          remoteControllers.get(id)?.abort(); retryWaiters.get(id)?.(); clearRemoteRecoveryIssue(id);
          if (bootRead?.connectionId === id) bootRead.controller.abort();
          removeRemoteSnapshot(id);
          // Nothing kept or painted for the old target carries over.
          resetRemoteFirstPaint(id);
          void cache?.clearConnection(cacheUser, id);
        }
        for (const connection of connections) {
          activeRemoteIds.add(connection.id);
          if (knownConnectionIds.has(connection.id)) continue;
          knownConnectionIds.add(connection.id);
          recordConnection(connection);
          void mergeRemoteWhenReady((async () => ({ connection, snapshot: await fetchRemoteSnapshot(connection) }))(), false);
        }
      } catch { /* keep current workspaces when a connection refresh fails */ }
      finally { refreshingConnections = false; }
    };
    window.addEventListener('michi:backend-connections-changed', onConnectionsChanged);
    (async () => {
      try {
        const localResult = await awaitLocalSnapshot();
        if (cancelled || localResult === null) return;
        const { localWorkspaces, localPartial, remotes } = localResult;
        // A window last on a remote workspace opens on its cached copy (read-only)
        // rather than on a local workspace while the remote is asked.
        const cachedBoot = await validCachedBoot();
        if (cancelled) return;
        const snapshots: BackendSnapshot[] = [
          { connectionId: LOCAL_BACKEND_CONNECTION_ID, workspaces: localWorkspaces },
        ];
        const unavailableConnections: BackendConnectionSummary[] = [];
        if (localWorkspaces.length === 0 && !cachedBoot) {
          const { connections, remoteFetches } = await remotes;
          for (const connection of connections) knownConnectionIds.add(connection.id);
          // Remote-only setup: the local DB has nothing to paint, so finishing
          // now would flash the empty-DB "create a workspace" state and then
          // pop the remote workspaces in. Block on the remotes (bounded by
          // REMOTE_HYDRATION_TIMEOUT_MS each) exactly as before.
          for (const result of await Promise.all(remoteFetches)) {
            if (result.snapshot) snapshots.push(result.snapshot);
            else unavailableConnections.push(result.connection);
          }
        } else {
          // Local-first: paint as soon as the local backend answers. Each remote
          // snapshot merges in when it lands (or enters the retry loop).
          void remotes.then(({ connections, remoteFetches }) => {
            if (cancelled) return;
            for (const connection of connections) knownConnectionIds.add(connection.id);
            for (const fetch of remoteFetches) void mergeRemoteWhenReady(fetch);
          });
        }
        if (cancelled) return;
        const backendState: HydratedState = { projects: [], activeProjectId: null, nodes: {} };
        for (const snapshot of snapshots) {
          appendBackendSnapshot(backendState, snapshot);
          if (snapshot.connectionId !== LOCAL_BACKEND_CONNECTION_ID && isFirstScreenSnapshot(snapshot.workspaces)) {
            markStructurePartial(snapshot.connectionId);
          }
          markBackendConnectionReady(snapshot.connectionId);
        }
        if (cachedBoot) installCachedBoot(backendState, cachedBoot);
        if (backendState.projects.length > 0) {
            const resolvedActiveId = openOnWorkspace(backendState.projects, resolveActiveProjectForWindow(initialActiveProjectIdRef.current));
            backendState.activeProjectId = resolvedActiveId;
            // Eager-load the active workspace's active tree so first paint shows
            // real messages, not placeholders — but only within a bounded budget.
            // Past the budget, the tree stays placeholder and the lazy loader
            // fills it in; a slow tree must not hold the whole UI. Best-effort: a
            // failure here likewise falls through to the on-demand path.
            const activeProject = backendState.projects.find((p) => p.id === resolvedActiveId);
            const activeConnection = activeProject ? projectConnectionId(activeProject) : LOCAL_BACKEND_CONNECTION_ID;
            const remoteActive = activeConnection !== LOCAL_BACKEND_CONNECTION_ID;
            let nodes = backendState.nodes;
            // A cached copy already shows what it has (installCachedBoot).
            if (activeProject?.activeTreeId && !backendConnectionProvisional(activeConnection)) {
              let budgetTimer: number | undefined;
              const budget = new Promise<null>((resolve) => {
                budgetTimer = window.setTimeout(() => resolve(null), ACTIVE_TREE_EAGER_BUDGET_MS);
              });
              const boot = remoteActive ? await bootReadReady : null;
              try {
                if (boot && boot.connectionId === activeConnection && !boot.claimed) {
                  // Read since boot: in with the metadata, or handed to the read pool.
                  await Promise.race([boot.promise.catch(() => null), budget]);
                  if (cancelled) return;
                  if (claimBootRead(activeConnection, backendState)) markRemoteFirstPaint(activeConnection);
                  nodes = backendState.nodes;
                } else {
                  const treeId = activeProject.activeTreeId;
                  const controller = new AbortController();
                  const read = fetchTreeFirstPage(activeProject.id, treeId,
                    remoteActive ? activeConnection : activeProject.backendConnectionId, controller.signal,
                    treeFirstPage(activeProject, isPhoneLayout()));
                  void read.catch(() => {});
                  const rows = await Promise.race([read, budget]);
                  if (cancelled) { controller.abort(); return; }
                  if (rows !== null) {
                    const byNode = buildMessagesByNode(rows.messages);
                    nodes = applyTreeMessages(nodes, byNode, rows.pages, rows.turns);
                    if (remoteActive) markRemoteFirstPaint(activeConnection);
                  } else if (treeRequestsRef.current) {
                    // Still on its way: the lazy loader takes this read over
                    // rather than reading the tree a second time. It began
                    // after the metadata, so it cannot be behind the nodes;
                    // what changes later is checked when it installs.
                    treeRequestsRef.current.seed(activeProject.backendConnectionId, activeProject.id, treeId, read, controller, activeProject);
                    console.info('active tree eager-load exceeded budget; handing the read to the lazy loader');
                  } else {
                    controller.abort();
                    console.info('active tree eager-load exceeded budget; deferring to lazy loader');
                  }
                }
              } catch {
                // active tree stays placeholder → loads on first open.
              } finally {
                if (budgetTimer !== undefined) window.clearTimeout(budgetTimer);
              }
            }
            setProjects(backendState.projects);
            projectsRef.current = backendState.projects;
            setActiveProjectId(resolvedActiveId);
            activeProjectIdRef.current = resolvedActiveId;
            installNodes(nodes);
            // Loaded from the backend (unlike the localStorage fallbacks
            // below, and a cached copy, which the backend has not confirmed).
            for (const project of backendState.projects) {
              if (!backendConnectionProvisional(projectConnectionId(project))) noteProjectHeld(heldSinceRef.current, project, 0);
            }
            clearDurableLocalStorageMirror(storageKeyRef.current);
            // Before hydration ends: the structure sync reads the rest as soon as it does.
            if (localPartial) markStructurePartial(LOCAL_BACKEND_CONNECTION_ID);
            finishHydration('backend');
        } else {
          // Backend has no workspaces for this user. Michi has always shipped
          // with the SQLite backend, so there is no pre-SQLite localStorage
          // corpus to migrate — this path just hydrates from whatever local
          // payload exists (offline/fresh-install fallback) or lands empty.
          const payload = readLocalStoragePayload(userId);
          const lsState = payload ? hydrateSavedState(payload) : EMPTY_HYDRATED;
          if (lsState.projects.length > 0) {
            if (cancelled) return;
            setProjects(lsState.projects);
            projectsRef.current = lsState.projects;
            const resolvedActiveId = openOnWorkspace(lsState.projects, resolveActiveProjectForWindow(lsState.activeProjectId));
            setActiveProjectId(resolvedActiveId);
            activeProjectIdRef.current = resolvedActiveId;
            installNodes(lsState.nodes);
          }
          if (!cancelled) finishHydration(lsState.projects.length > 0 ? 'localStorage' : 'empty');
        }
        resolveLocalInstalled();
        for (const connection of unavailableConnections) {
          void retryRemoteHydration(connection);
        }
      } catch {
        if (!cancelled) {
          const lsState = readLocalStorageState(userId);
          setProjects(lsState.projects);
          projectsRef.current = lsState.projects;
          const resolvedActiveId = openOnWorkspace(lsState.projects, resolveActiveProjectForWindow(lsState.activeProjectId));
          setActiveProjectId(resolvedActiveId);
          activeProjectIdRef.current = resolvedActiveId;
          installNodes(lsState.nodes);
          finishHydration('fallbackLocalStorage');
        }
        resolveLocalInstalled();
      }
    })();
    return () => {
      cancelled = true;
      retryHydrationRef.current?.();
      resolveLocalInstalled();
      if (bootRead && !bootRead.claimed) bootRead.controller.abort();
      // Nothing is left waiting on a copy this run showed.
      for (const connectionId of cachedOrigins.keys()) confirmBackendConnection(connectionId);
      cachedOrigins.clear();
      for (const controller of remoteControllers.values()) controller.abort();
      for (const wake of retryWaiters.values()) wake();
      for (const id of activeRemoteIds) clearRemoteRecoveryIssue(id);
      window.removeEventListener(REMOTE_WORKSPACE_RETRY_EVENT, onRetryRemote);
      window.removeEventListener(BACKEND_CONNECTION_UNAVAILABLE, onRemoteUnavailable);
      window.removeEventListener('michi:backend-connections-changed', onConnectionsChanged);
    };
  }, [nodesRef, setActiveProjectId, setHydrated, setNodes, setProjects, structureVersionRef, userId]);

  // This user's thread per remote workspace: the next boot reads it first.
  const activeProjectNow = projects.find((project) => project.id === activeProjectId);
  const activeRemoteTreeId = hydrated && activeProjectNow && projectConnectionId(activeProjectNow) !== LOCAL_BACKEND_CONNECTION_ID
    ? activeProjectNow.activeTreeId : null;
  useEffect(() => {
    const cache = remoteCacheRef.current;
    const project = projectsRef.current.find((candidate) => candidate.id === activeProjectId);
    if (!cache || !project || !activeRemoteTreeId) return;
    const connectionId = projectConnectionId(project);
    const revision = connectionRevisionsRef.current.get(connectionId);
    if (revision) void cache.noteActiveTree(userIdRef.current, connectionId, revision, project.id, activeRemoteTreeId);
  }, [activeProjectId, activeRemoteTreeId]);

  // A remote in the store whose workspace is not the one on screen has no
  // visible conversation to wait for: its boot barrier opens.
  const remoteConnectionKey = useMemo(() => [...new Set(projects.map(projectConnectionId))]
    .filter((id) => id !== LOCAL_BACKEND_CONNECTION_ID).sort().join('|'), [projects]);
  useEffect(() => {
    if (!hydrated || !remoteConnectionKey) return;
    const active = projectsRef.current.find((project) => project.id === activeProjectId);
    const visible = active ? projectConnectionId(active) : null;
    for (const connectionId of remoteConnectionKey.split('|')) {
      if (connectionId !== visible) markRemoteFirstPaint(connectionId);
    }
  }, [hydrated, activeProjectId, remoteConnectionKey]);

  /** A remote tree's first page was read (the tree read pool reports each): kept for the next boot. */
  const noteRemoteTreePage = useCallback((project: Project, treeId: string, page: TreeMessagePage) => {
    noteRemoteTreePageRef.current(project.backendConnectionId, project.id, treeId, page);
  }, []);

  /**
   * Call right before putting a backend snapshot into the store: the next
   * dirty scan takes these entities as loaded rather than as local edits.
   */
  const noteBackendInstalled = useCallback((installed: BackendInstalledEntities) => {
    rememberBackendInstalled(backendInstalledRef.current, installed);
  }, []);

  /**
   * Trees, edges and artifacts removed from `current` (the store's workspace
   * as it is now) that a backend snapshot whose read began at `readStartedAt`
   * may still hold: removed since the last scan, waiting in a command batch,
   * or confirmed by the backend at or after that start (a read begun later
   * already saw the delete, so what it holds is back for real). An unknown
   * start counts every confirmed delete still remembered. Artifacts count
   * only until confirmed (PendingBackendDeletes.contextIds).
   */
  const pendingBackendDeletes = useCallback((current: Project, readStartedAt?: number): PendingBackendDeletes => {
    const treeIds = new Set<string>();
    const edgeIds = new Set<string>();
    const contextIds = new Set<string>();
    for (const delta of [dirtyDeltaByProjectRef.current.get(current.id), pendingCommandDeltaByProjectRef.current.get(current.id)]) {
      delta?.treeDeleteIds.forEach((id) => treeIds.add(id));
      delta?.edgeDeleteIds.forEach((id) => edgeIds.add(id));
      delta?.contextDeleteIds.forEach((id) => contextIds.add(id));
    }
    const scanned = prevProjectsRef.current.find((p) => p.id === current.id);
    if (scanned && scanned !== current) {
      const trees = new Set(current.trees.map((tree) => tree.id));
      for (const tree of scanned.trees) if (!trees.has(tree.id)) treeIds.add(tree.id);
      const edges = new Set(current.edges.map(serializedEdgeId));
      for (const edge of scanned.edges) {
        const id = serializedEdgeId(edge);
        if (!edges.has(id)) edgeIds.add(id);
      }
      const contexts = new Set((current.artifacts ?? []).map((context) => context.id));
      for (const context of scanned.artifacts ?? []) if (!contexts.has(context.id)) contextIds.add(context.id);
    }
    const confirmed = confirmedDeletesRef.current.get(current.id);
    if (confirmed) {
      for (const [ids, into] of [[confirmed.trees, treeIds], [confirmed.edges, edgeIds], [confirmed.contexts, contextIds]] as const) {
        for (const [id, at] of ids) if (readStartedAt === undefined || at >= readStartedAt) into.add(id);
      }
    }
    return { treeIds, edgeIds, contextIds };
  }, []);

  /**
   * Call right before putting a structure re-read into the store (see
   * structureSync): the scan that renders it rebases the dirty baseline onto
   * it, so it is never written back.
   */
  const adoptBackendStructure = useCallback((adoption: StructureAdoption) => {
    structureAdoptionsRef.current.push({ adoption, misses: 0 });
  }, []);

  /**
   * A trim, deletion or restore this window just applied to its store
   * (trashOperations.ts) goes to the backend as that operation, and its rows
   * are not written. Not taken (its rows are, as any change) when the backend
   * predates operations, or does not hold every row it changed yet.
   */
  const recordTrashOperation = useCallback((
    operation: TrashOperation, applied: AppliedTrashOperation<ChatNodeState>,
  ): void => {
    const projectId = applied.project.id;
    if (takesTrashOperationsRef.current.get(projectConnectionId(applied.project)) !== true
      || !applied.plan.nodes.every((node) => heldSinceRef.current.has(`node:${node.id}`))) return;
    structureAdoptionsRef.current.push({ adoption: trashAdoption(applied, Date.now()), misses: 0 });
    trashPlansRef.current.set(operation, applied.plan);
    const delta = dirtyDeltaByProjectRef.current.get(projectId) ?? emptyWorkspaceDirtyDelta();
    delta.trashOperations.push(operation);
    dirtyDeltaByProjectRef.current.set(projectId, delta);
    dirtyProjectIdsRef.current.add(projectId);
    dirtyRef.current = true;
  }, []);

  /** What a structure re-read may overwrite (see StructureEditGuards). */
  const structureGuards = useMemo<StructureEditGuards>(() => ({
    workspaceFieldEdited: (project, field, readStartedAt) => {
      const values = workspaceFieldValues(project);
      // Written together (workspaceWrite), so an edit of either holds both.
      const fields = field === 'cwd' || field === 'folders' ? ['cwd', 'folders'] as const : [field];
      return fields.some((each) => fieldEdited(confirmedWorkspaceFieldsRef.current.get(project.id), each, values[each], readStartedAt));
    },
    treeFieldEdited: (project, tree, field, readStartedAt) => fieldEdited(
      confirmedTreeFieldsRef.current.get(tree.id), field, treeFieldValues(project, tree)[field], readStartedAt,
    ),
    nodeFieldEdited: (project, nodes, nodeId, field, readStartedAt) => {
      const row = serializeNodeRow(project, nodes, nodeId);
      if (!row) return false;
      const value = (row as Record<string, unknown>)[field];
      // A title this window set (a rename, a derived title) is its
      // edit until the backend confirms that value, as in a replay-gap
      // reconcile; saves trail the edit by seconds, a re-read by 150ms.
      if (field === 'title' && nodes[nodeId]?.titleNeedsPersistence) {
        const confirmed = confirmedNodeTitlesRef.current.get(nodeId);
        return !confirmed || confirmed.value !== value || confirmed.at > readStartedAt;
      }
      const known = nodeCommandProjectionRef.current.get(nodeId);
      // Made here and never confirmed (not saved yet): every field is this window's.
      if (!known) return true;
      const projection = JSON.parse(known) as Record<string, unknown>;
      // A field this window never writes (a title it did not rename) is never its edit.
      if (!(field in projection)) return false;
      return value !== projection[field]
        || (nodeProjectionAtRef.current.get(nodeId) ?? 0) > readStartedAt;
    },
    pendingDeletes: (project, readStartedAt) => pendingBackendDeletes(project, readStartedAt),
    pendingEdgeUpserts: (project, readStartedAt) => {
      const ids = new Set<string>();
      for (const delta of [dirtyDeltaByProjectRef.current.get(project.id), pendingCommandDeltaByProjectRef.current.get(project.id)]) {
        delta?.edgeUpsertIds.forEach((id) => ids.add(id));
      }
      const scanned = prevProjectsRef.current.find((p) => p.id === project.id);
      if (scanned !== project) {
        const before = new Set((scanned?.edges ?? []).map(serializedEdgeId));
        for (const edge of project.edges) {
          const id = serializedEdgeId(edge);
          if (!before.has(id)) ids.add(id);
        }
      }
      for (const [id, at] of confirmedEdgeUpsertsRef.current.get(project.id) ?? []) if (at >= readStartedAt) ids.add(id);
      return ids;
    },
    trashOperationsSince: (projectId, readStartedAt) => [
      ...(doneTrashOperationsRef.current.get(projectId) ?? []).filter((done) => done.at >= readStartedAt).map((done) => done.operation),
      ...(pendingCommandDeltaByProjectRef.current.get(projectId)?.trashOperations ?? []),
      ...(dirtyDeltaByProjectRef.current.get(projectId)?.trashOperations ?? []),
    ],
    heldByBackendBefore: (entity, id, readStartedAt) => {
      const since = heldSinceRef.current.get(`${entity}:${id}`);
      return since !== undefined && since <= readStartedAt;
    },
  }), [pendingBackendDeletes]);

  /** True while this window may have a write to these workspaces in flight. */
  const workspacesBusy = useCallback((projectIds: Iterable<string>): boolean => {
    if (syncPausedRef?.current) return true;
    const queue = workspaceSyncQueueRef.current!;
    for (const id of projectIds) if (queue.isInFlight(id)) return true;
    return false;
  }, [syncPausedRef]);

  /** Resolve once no write of this window to these workspaces is in flight. */
  const whenWorkspacesSettled = useCallback(async (projectIds: Iterable<string>, signal?: AbortSignal): Promise<void> => {
    const ids = [...projectIds];
    const queue = workspaceSyncQueueRef.current!;
    while (workspacesBusy(ids)) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (syncPausedRef?.current) await sleep(50);
      else await Promise.all(ids.map((id) => queue.whenIdle(id)));
    }
  }, [syncPausedRef, workspacesBusy]);

  return {
    hydrationError,
    retryHydration,
    runWorkspaceMutation,
    noteRemoteTreePage,
    noteBackendInstalled,
    pendingBackendDeletes,
    noteArtifactNamed,
    probeArtifacts,
    noteConnectionRecovered,
    adoptBackendStructure,
    recordTrashOperation,
    structureGuards,
    workspacesBusy,
    whenWorkspacesSettled,
  };
}
