/**
 * Where a conversation Michi opened came from, on its first user message
 * (`DurableMessageMetadata.startedFrom`): a Today item's work
 * (backend services/companion/itemWork.ts; `auto` when Michi took that step
 * itself, not the user's ✦), or the chat that spawned it as a child thread
 * (backend services/spawnChild.ts; `agentRun` when it is a Run the person
 * opened as a chat, services/agentRunActions.ts). Windows name the source over the
 * message in place of "Michi started this turn". It only labels the
 * message: the turn stays Michi's for the rules that tell the user's turns
 * from Michi's (backend turnGuard.ts).
 */
export type StartedFromSource =
  | { kind: 'today'; itemId: string; auto: boolean }
  | { kind: 'thread'; fromNodeId: string; fromTitle: string; agentRun?: true };

const MAX_ID_CHARS = 200;
const MAX_TITLE_CHARS = 200;

const id = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_CHARS ? value : undefined;

export function parseStartedFromSource(value: unknown): StartedFromSource | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const source = value as Record<string, unknown>;
  if (source.kind === 'today') {
    const itemId = id(source.itemId);
    return itemId && typeof source.auto === 'boolean' ? { kind: 'today', itemId, auto: source.auto } : undefined;
  }
  if (source.kind === 'thread') {
    const fromNodeId = id(source.fromNodeId);
    if (!fromNodeId) return undefined;
    const fromTitle = typeof source.fromTitle === 'string' ? source.fromTitle.slice(0, MAX_TITLE_CHARS) : '';
    return { kind: 'thread', fromNodeId, fromTitle, ...(source.agentRun === true ? { agentRun: true as const } : {}) };
  }
  return undefined;
}
