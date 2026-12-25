import type { ThreadLinesResponse } from 'michi-shared';
import { backendConnectionIdForWorkspace, workspaceBackendApiBase } from '../../config/backendConnections';
import { serverEntityId } from '../../config/backendIdentity';
import { backendFetch } from './backendRequest';

/** The backend answered 404: it has no thread lines (an older backend). */
export class ThreadLinesMissing extends Error {}

/**
 * The lines of up to 100 threads (the backend's limit), from the backend that keeps the
 * workspace, by the root node ids given. The answer is keyed by node id, so
 * the ids are mapped here, not by the payload mapper.
 */
export async function fetchThreadLines(workspaceId: string, rootNodeIds: readonly string[]): Promise<Map<string, string>> {
  const connectionId = backendConnectionIdForWorkspace(workspaceId);
  const byServerId = new Map(rootNodeIds.map((id) => [serverEntityId(id, connectionId), id]));
  const query = new URLSearchParams({ nodes: [...byServerId.keys()].join(',') });
  const res = await backendFetch(
    `${workspaceBackendApiBase(workspaceId)}/workspaces/${encodeURIComponent(workspaceId)}/thread-lines?${query}`,
    {},
    { mapPayload: false },
  );
  if (res.status === 404) throw new ThreadLinesMissing();
  if (!res.ok) throw new Error(`fetchThreadLines failed: ${res.status}`);
  const body = await res.json() as ThreadLinesResponse | null;
  const lines = new Map<string, string>();
  for (const [serverId, line] of Object.entries(body?.lines ?? {})) {
    const id = byServerId.get(serverId);
    if (id !== undefined && typeof line === 'string' && line) lines.set(id, line);
  }
  return lines;
}
