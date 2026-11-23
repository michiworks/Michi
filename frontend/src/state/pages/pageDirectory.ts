/**
 * Every page of a workspace, saved or native (docs/features/unified-pages.md):
 * the page picker, the @ list and the result cards under replies read it.
 * One cached list per workspace (resourceCache), read through every cursor of
 * GET /workspaces/:id/page-directory and filtered here, so a keystroke in a
 * search field never waits on the network. A page change in the workspace
 * (pageEvents: an edit, a receipt, an artifact save) marks the list stale;
 * open readers read it again, a moment later, once per burst.
 */
import { useCallback, useEffect } from 'react';
import type { PageDirectoryEntry, PageKind } from 'michi-shared';
import { listPageDirectory } from '../../services/api/pages';
import { readResource, resourceKey, startResourceRead, commitResourceRead, failResourceRead, useResource } from './resourceCache';
import { subscribePageChanges } from './pageEvents';

/** A list this old is read again when someone asks for it without a change event. */
const FRESH_MS = 30_000;
/** Change events closer than this share one read. */
const COALESCE_MS = 250;
/** Cursor rounds per read: PAGE_DIRECTORY_LIMIT rows each. A workspace has at most 2,000 native pages, plus its Artifacts. */
const MAX_ROUNDS = 60;

export const PAGE_KIND_LABEL: Record<PageKind, string> = {
  html: 'HTML', markdown: 'Markdown', image: 'Image', file: 'File', link: 'Link', page: 'Page',
};

export function pageDirectoryKey(connectionId: string, workspaceId: string): string {
  return resourceKey('page-directory', connectionId, workspaceId);
}

interface KeyState { readAt: number; dirty: boolean; timer: ReturnType<typeof setTimeout> | null; readers: number; inFlight: Promise<void> | null }
const states = new Map<string, KeyState>();
const watchedConnections = new Map<string, () => void>();

function stateOf(key: string): KeyState {
  let state = states.get(key);
  if (!state) {
    state = { readAt: 0, dirty: false, timer: null, readers: 0, inFlight: null };
    states.set(key, state);
  }
  return state;
}

async function readAll(connectionId: string, workspaceId: string): Promise<PageDirectoryEntry[]> {
  const items: PageDirectoryEntry[] = [];
  let cursor: string | undefined;
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const page = await listPageDirectory(workspaceId, { backendConnectionId: connectionId, ...(cursor ? { cursor } : {}) });
    items.push(...page.items);
    cursor = page.nextCursor ?? undefined;
    if (!cursor) break;
  }
  return items;
}

/** Read the workspace's directory now; a read started later wins. */
export function refreshPageDirectory(connectionId: string, workspaceId: string): Promise<void> {
  const key = pageDirectoryKey(connectionId, workspaceId);
  const state = stateOf(key);
  watchConnection(connectionId);
  if (state.timer) { clearTimeout(state.timer); state.timer = null; }
  state.dirty = false;
  const generation = startResourceRead(key);
  const read = readAll(connectionId, workspaceId).then(
    (items) => { if (commitResourceRead(key, generation, items)) state.readAt = Date.now(); },
    (error: unknown) => { failResourceRead(key, generation, error); },
  ).finally(() => { if (state.inFlight === read) state.inFlight = null; });
  state.inFlight = read;
  return read;
}

/** The directory as last read, or null before its first answer. */
export function readPageDirectory(connectionId: string, workspaceId: string): PageDirectoryEntry[] | null {
  return readResource<PageDirectoryEntry[]>(pageDirectoryKey(connectionId, workspaceId)).data;
}

/** Read the directory unless a fresh, unchanged one is held (or a read is under way). */
export function ensurePageDirectory(connectionId: string, workspaceId: string): Promise<void> {
  const key = pageDirectoryKey(connectionId, workspaceId);
  const state = stateOf(key);
  if (state.inFlight) return state.inFlight;
  const held = readResource<PageDirectoryEntry[]>(key);
  if (held.data && !state.dirty && !held.stale && Date.now() - state.readAt < FRESH_MS) return Promise.resolve();
  return refreshPageDirectory(connectionId, workspaceId);
}

/** A page of the workspace changed: the next ask reads again, and open readers do now. */
export function invalidatePageDirectory(connectionId: string, workspaceId?: string): void {
  for (const [key, state] of states) {
    const [kind, connection, workspace] = key.split('|').map(decodeURIComponent);
    if (kind !== 'page-directory' || connection !== connectionId || (workspaceId && workspace !== workspaceId)) continue;
    state.dirty = true;
    if (state.readers > 0 && !state.timer) {
      state.timer = setTimeout(() => { state.timer = null; void refreshPageDirectory(connection!, workspace!); }, COALESCE_MS);
    }
  }
}

/** One page-event listener per connection whose directory was read, for as long as the window lives. */
function watchConnection(connectionId: string): void {
  if (watchedConnections.has(connectionId)) return;
  watchedConnections.set(connectionId, subscribePageChanges({ backendConnectionId: connectionId }, (changed) => {
    invalidatePageDirectory(connectionId, changed.workspaceId);
  }));
}

export interface UsePageDirectoryResult {
  entries: PageDirectoryEntry[] | null;
  status: 'loading' | 'ready' | 'error';
  error: string | null;
  refresh: () => void;
}

/** The workspace's directory, read on mount (a held list shows at once) and again after changes while mounted. */
export function usePageDirectory({ backendConnectionId, workspaceId, enabled = true }: {
  backendConnectionId: string | null | undefined;
  workspaceId: string | null | undefined;
  enabled?: boolean;
}): UsePageDirectoryResult {
  const on = enabled && !!backendConnectionId && !!workspaceId;
  const key = on ? pageDirectoryKey(backendConnectionId!, workspaceId!) : resourceKey('page-directory', '', '');
  const snapshot = useResource<PageDirectoryEntry[]>(key);
  const refresh = useCallback(() => {
    if (on) void refreshPageDirectory(backendConnectionId!, workspaceId!);
  }, [backendConnectionId, on, workspaceId]);
  useEffect(() => {
    if (!on) return undefined;
    const state = stateOf(key);
    state.readers += 1;
    void ensurePageDirectory(backendConnectionId!, workspaceId!);
    return () => { state.readers -= 1; };
  }, [backendConnectionId, key, on, workspaceId]);
  return {
    entries: on ? snapshot.data : null,
    status: on ? snapshot.status : 'loading',
    error: on ? snapshot.error : null,
    refresh,
  };
}

const fileNameOf = (path: string) => path.split(/[\\/]/).pop() ?? path;

/** Whether a directory row answers a search: its title, an old @name, its path or file name, or its address. Case-insensitive. */
export function pageMatchesQuery(entry: PageDirectoryEntry, query: string): boolean {
  const q = query.trim().toLowerCase().replace(/^@/, '');
  if (!q) return true;
  const fields = [entry.title, ...entry.aliases, entry.path ?? '', entry.path ? fileNameOf(entry.path) : '', entry.url ?? ''];
  return fields.some((field) => field.toLowerCase().includes(q));
}

/** Where a row's page lives, in a few words: its file name, its address, or nothing for a native page. */
export function pageWhere(entry: Pick<PageDirectoryEntry, 'path' | 'url'>): string {
  if (entry.path) return fileNameOf(entry.path);
  if (entry.url) return entry.url.replace(/^https?:\/\//, '');
  return '';
}

/** A saved page's file or link, as the shared renderer (pageview/ResourceBody) takes it; null for a native page. */
export function directoryEntrySource(entry: Pick<PageDirectoryEntry, 'collection' | 'path' | 'url'>): { kind: 'file'; path: string } | { kind: 'link'; url: string } | null {
  if (entry.collection !== 'saved') return null;
  if (entry.path) return { kind: 'file', path: entry.path };
  if (entry.url) return { kind: 'link', url: entry.url };
  return null;
}

/** @testonly */
export function resetPageDirectoryForTests(): void {
  for (const state of states.values()) if (state.timer) clearTimeout(state.timer);
  states.clear();
  for (const stop of watchedConnections.values()) stop();
  watchedConnections.clear();
}
