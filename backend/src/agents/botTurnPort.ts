import type { ChatStreamEvent, DurableTurnSnapshot } from 'michi-shared';
import { log } from '../services/logger';

/** What a turn puts in front of a Bot beside its text. `delivered` runs once the runtime took it. */
export interface BotTurnContext { text: string; delivered(): void }
export interface BotTurnSource { nodeId: string; turnId: string; ownerUserId: string | null; runtimeId?: string | null }

/**
 * The three places a chat turn touches the Bots' work (services/bots/work/turns.ts
 * installs it at boot). Without it, and for a conversation that is no Bot's,
 * a turn runs as it always did.
 */
export interface BotTurnPort {
  /** False: not a task's turn, begin it the ordinary way. True: `begin` ran, together with what the turn changes in the task. */
  begin(snapshot: DurableTurnSnapshot, begin: () => void): boolean;
  /** Each event once it is stamped, before it is shown. */
  event(turn: BotTurnSource, event: ChatStreamEvent): void;
  context(turn: BotTurnSource): BotTurnContext | null;
}

let port: BotTurnPort | null = null;
export function configureBotTurns(next: BotTurnPort | null): void { port = next; }

export const beginBotTurn = (snapshot: DurableTurnSnapshot, begin: () => void): boolean => port?.begin(snapshot, begin) ?? false;

/** A Bot's own bookkeeping never fails the turn it is about. */
export function botTurnEvent(turn: BotTurnSource, event: ChatStreamEvent): void {
  if (!port) return;
  try { port.event(turn, event); }
  catch (error) { log.warn('chat', 'Bot turn event not recorded', { nodeId: turn.nodeId, turnId: turn.turnId, event: event.event, error: String(error) }); }
}

export const prepareBotTurnContext = (turn: BotTurnSource): BotTurnContext | null => port?.context(turn) ?? null;
