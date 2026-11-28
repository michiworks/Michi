import { getRuntimeDeps } from "../runtimeDeps";
import { isRunOwner } from "../ownerMapping";
import type { AgentSession, CompactResult } from "../types";
import { PiSession, type PiSessionDeps } from "./PiSession";
import { createPiSdkHarness, invalidatePiSdkTranscript, isPiEphemeralSession, piSdkScopeOf, type PiSdkFeatures } from './piSdkHarness';
import type { JsonValue } from 'michi-shared';
import { sessionReplayRows, type ReplayRow, type TimedReplayEntry } from '../sessionReplayView';
import { getCompanionSettings } from '../../services/companion/settings';

export type PiSessionKind = "sdk" | "agent-core";
/** The old engine remains available for operational rollback. */
export function selectPiSessionKind(env: NodeJS.ProcessEnv = process.env): PiSessionKind {
  return env.MICHI_PI_SESSION_SDK === '0' ? 'agent-core' : 'sdk';
}

/** Michi branches always own an independent transcript. */
export function shouldNavigatePiTreeOnMichiBranch(): false { return false; }

/**
 * A node's stored history as Pi rebuilds and settles against it: the session
 * replay view (posted check-ins as one-line facts, never their text, and no
 * two assistant entries in a row; DESIGN-v2 §2.8 T2, §9 risk 11). Restore
 * (PiRuntime) and the settled-turn checkpoint below both read it, so the
 * native transcript is resumed only against the same view. A post written
 * after a checkpoint changes that view, so the transcript is retired and
 * rebuilt from it rather than carrying the post in as text.
 */
export function piHostHistory(rows: readonly ReplayRow[]): TimedReplayEntry[] {
  return sessionReplayRows(rows, { name: () => getCompanionSettings().displayName });
}

/** What a Run Attempt records so a later one can resume its transcript (parsePiRunResumeToken). */
export interface PiRunResumeToken { v: 1; engine: 'pi-sdk'; scopeAttemptId: string; scopeProfileHash: string | null }

const RUN_TOKEN_PREFIX = 'pi-run:v1:';

/** The token's fields when `value` is a well-formed one; null otherwise (never throws). */
export function parsePiRunResumeToken(value: unknown): PiRunResumeToken | null {
  const token = value as Partial<PiRunResumeToken> | null;
  if (!token || typeof token !== 'object' || token.v !== 1 || token.engine !== 'pi-sdk'
    || typeof token.scopeAttemptId !== 'string' || !token.scopeAttemptId
    || (token.scopeProfileHash !== null && typeof token.scopeProfileHash !== 'string')) return null;
  return { v: 1, engine: 'pi-sdk', scopeAttemptId: token.scopeAttemptId, scopeProfileHash: token.scopeProfileHash };
}

export class PiSdkSession extends PiSession {
  private sdkHarness: any;
  /** A Run's session names its transcript scope: the Attempt's own, or the one it resumed. Chats name none. */
  readonly nativeSessionId: string | null;
  private readonly runScopeToken: PiRunResumeToken | null;
  constructor(id: string, private readonly sdkDeps: PiSessionDeps) {
    super(id, sdkDeps);
    if (isRunOwner(this.owner) && !isPiEphemeralSession(sdkDeps)) {
      const scope = piSdkScopeOf(id, sdkDeps);
      this.runScopeToken = { v: 1, engine: 'pi-sdk', scopeAttemptId: scope.id, scopeProfileHash: scope.profileHash };
      this.nativeSessionId = `${RUN_TOKEN_PREFIX}${scope.id}`;
    } else {
      this.runScopeToken = null;
      this.nativeSessionId = null;
    }
  }

  /** The scope token of a Run session; null for a chat, which resumes by its node id. */
  getNativeResumeToken(): JsonValue {
    return this.runScopeToken ? { ...this.runScopeToken } : null;
  }

  protected override async createHarness(core: any, options: any, features: PiSdkFeatures): Promise<any> {
    return this.sdkHarness = await createPiSdkHarness(this.id, this.sdkDeps, core, options, features);
  }

  protected override supportsToolSearch(): boolean { return true; }

  protected override async onTurnSettled(): Promise<void> {
    if (!this.sdkHarness) return;
    // ChatHub finalizes SQLite before returning the generator at turn_end.
    // Read that canonical view: it includes displayText, steered users and
    // finalized assistant sentinels, unlike the model-facing raw transcript.
    if (!isRunOwner(this.owner)) {
      const store = getRuntimeDeps().historyStore;
      if (store.getNode(this.id)) {
        this.sdkHarness.checkpoint(piHostHistory(store.listMessages(this.id)));
        return;
      }
    }
    this.sdkHarness.checkpoint(this.getHistory());
  }

  override describeNativeState(): Record<string, unknown> {
    return { ...super.describeNativeState(), kind: 'pi-sdk' };
  }

  /** SDK manual compaction between turns (POST /chats/:chatId/compact). The agent-core rollback has none. */
  compact(instructions?: string): Promise<CompactResult> {
    return this.compactBetweenTurns(instructions);
  }
}

export async function createPiSession(id: string, deps: PiSessionDeps): Promise<AgentSession> {
  if (selectPiSessionKind() === 'sdk') return new PiSdkSession(id, deps);
  invalidatePiSdkTranscript(id, deps);
  return new PiSession(id, deps);
}
