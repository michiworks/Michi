/**
 * The registry of wake sources: what each kind of wake (wakeStore.ts
 * WakeSourceKind) tells the wake dispatcher at delivery. A source renders the
 * prompt from the row's source_ref and says whether the wake is still owed;
 * it never writes the wakes row or its registration table, which wakeStore
 * does in each settle's transaction. No database access here.
 */
import type { DurableMessageMetadata } from 'michi-shared';
import type { AgentSession } from '../../agents/types';
import type { WakeRecord, WakeSourceKind } from './wakeStore';

export interface RenderedWake {
  text: string;
  /** Visible user message (the wake turn keeps it, so Resume can carry the turn on). */
  displayText?: string;
  userMetadata?: DurableMessageMetadata;
  /**
   * Owner that opens the session; defaults to wake.ownerUserId. thread_reply
   * passes the resolved sender owner (the local fallback for a NULL owner).
   */
  sessionOwnerUserId?: string;
  /** Detail for the 'began' dual write (thread_reply: the target's outcome). */
  beganDetail?: string;
  /** Runs holding the restore lock, before startRequestedSelfTurn (trust marks). Must not throw. */
  beforeStart?: (session: AgentSession) => void;
}

/** A wake that is no longer owed, and how it settles. */
export type WakeVerdict = { state: 'withdrawn' | 'undeliverable'; detail: string; notify?: boolean };

export interface WakeSource {
  kind: WakeSourceKind;
  /** False parks the wake (no attempt counted); e.g. Agent Runs switched off. */
  enabled(): boolean;
  /** Withdrawn by a Stop of caller_turn_id. */
  withdrawOnCallerStop: boolean;
  /** Synchronous, cheap: is the wake still owed? null = yes. Also run inside shouldStart. */
  stillWanted(wake: WakeRecord): WakeVerdict | null;
  /** Renders the prompt from source_ref at delivery. Throw = transient failure (backoff). */
  render(wake: WakeRecord): Promise<RenderedWake | WakeVerdict>;
}

export class WakeSourceRegistry {
  private readonly sources = new Map<WakeSourceKind, WakeSource>();

  /** One source per kind; registering a kind twice is a wiring error. */
  register(...sources: WakeSource[]): void {
    for (const source of sources) {
      if (this.sources.has(source.kind)) throw new Error(`Wake source already registered: ${source.kind}`);
      this.sources.set(source.kind, source);
    }
  }

  get(kind: WakeSourceKind): WakeSource | undefined {
    return this.sources.get(kind);
  }
}
