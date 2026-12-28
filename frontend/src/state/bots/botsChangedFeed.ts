import { isBotsChangedEvent, type BotsChangedEvent } from 'michi-shared';
import { mapBotPayload } from './botIdentity';

/**
 * `bots_changed` frames from the background feeds (services/api/stream.ts),
 * for the Bot stores. Each machine's feed tells of its own Bots, with the ids
 * the window knows them by. An invalidation only: listeners refetch what it
 * names. A feed that opens again may have missed some, so listeners hear that
 * too and refetch what they hold of that machine.
 */

type Listener = { changed: (event: BotsChangedEvent, connectionId: string) => void; reopened: (connectionId: string) => void };

const listeners = new Set<Listener>();

export function subscribeBotsChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** One frame's data. Malformed frames are ignored like other control frames. */
export function receiveBotsChangedFrame(connectionId: string, data: string): void {
  let event: unknown;
  try { event = JSON.parse(data); } catch { return; }
  if (!isBotsChangedEvent(event)) return;
  const named = mapBotPayload(event, connectionId, 'renderer');
  for (const listener of [...listeners]) listener.changed(named, connectionId);
}

/** The feed (re)opened: frames sent while it was down are lost. */
export function receiveBotsFeedOpened(connectionId: string): void {
  for (const listener of [...listeners]) listener.reopened(connectionId);
}
