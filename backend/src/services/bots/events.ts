import { BOTS_CHANGED_EVENT, type BotsChangedEvent } from 'michi-shared';
import { runAfterCommit } from '../db';

/** One SSE frame for the background feed. */
export function encodeBotsChangedEvent(event: BotsChangedEvent): string {
  return `event: ${BOTS_CHANGED_EVENT}\ndata: ${JSON.stringify(event)}\n\n`;
}

type Listener = { ownerUserId: string; send: (event: BotsChangedEvent) => void };

/**
 * Owner-scoped fan-out of Bot invalidations to the renderer background feeds.
 * publish() runs after the current transaction commits (dropped on rollback)
 * and coalesces repeats of the same change in one transaction.
 */
class BotEventBus {
  private readonly listeners = new Set<Listener>();

  subscribe(ownerUserId: string, send: (event: BotsChangedEvent) => void): () => void {
    const listener = { ownerUserId, send };
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  publish(ownerUserId: string, event: Omit<BotsChangedEvent, 'at'>): void {
    const key = `bots:${ownerUserId}:${event.change}:${event.botId}:${event.workspaceId}:${event.now?.taskId ?? ''}`;
    runAfterCommit(() => {
      const frame: BotsChangedEvent = { ...event, at: Date.now() };
      for (const listener of [...this.listeners]) {
        if (listener.ownerUserId !== ownerUserId) continue;
        try { listener.send(frame); } catch { /* one broken stream must not stop the others */ }
      }
    }, key);
  }
}

export const botEvents = new BotEventBus();
