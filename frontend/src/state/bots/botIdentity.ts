import { backendEntityId, isLocalConnectionId, serverEntityId } from '../../config/backendIdentity';

/**
 * A Bot, its tasks, its questions and its pages belong to the machine whose
 * backend keeps them. In the window each of their ids says which
 * (config/backendIdentity.ts); that backend only sees its own. The generic
 * transform of backendFetch does not know `taskId` and the like, so what the
 * Bot routes carry is mapped here.
 */

const ID_FIELDS = new Set([
  'id', 'botId', 'taskId', 'stepId', 'parentId', 'afterId', 'decisionId', 'nodeId', 'pageId', 'workspaceId', 'homeWorkspaceId',
  // Who said a line to whom (WorkTalk).
  'from', 'to',
]);
const ID_LISTS = new Set(['taskIds', 'decisionIds']);
/** Not a Bot's: where a note is pinned, and what a Bot runs on. */
const OPAQUE = new Set(['anchor', 'runtime']);

type Direction = 'renderer' | 'server';

/** `value` as the window names it ('renderer'), or as the machine itself does ('server'). */
export function mapBotPayload<T>(value: T, connectionId: string, direction: Direction): T {
  // This machine's ids are the window's.
  if (direction === 'renderer' && isLocalConnectionId(connectionId)) return value;
  const mapId = (id: string) => (direction === 'renderer' ? backendEntityId(connectionId, id) : serverEntityId(id, connectionId));
  const walk = (at: unknown): unknown => {
    if (Array.isArray(at)) return at.map(walk);
    if (!at || typeof at !== 'object') return at;
    // What a suggestion comes from may be a routine, which is named within its Bot.
    const routine = (at as { kind?: unknown }).kind === 'routine';
    return Object.fromEntries(Object.entries(at).map(([key, item]) => {
      if (OPAQUE.has(key)) return [key, item];
      if (typeof item === 'string') return [key, ID_FIELDS.has(key) && !(routine && key === 'id') ? mapId(item) : item];
      if (ID_LISTS.has(key) && Array.isArray(item)) return [key, item.map((id: string) => mapId(id))];
      return [key, walk(item)];
    }));
  };
  return walk(value) as T;
}
