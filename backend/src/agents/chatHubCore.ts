/**
 * What ChatHub's modules share of the hub: the maps it holds (the very
 * objects, not copies), its injected ports, and the few hub methods they call
 * back into. ChatHub builds one over its own fields (chatHub.ts); nothing else
 * does. Each module takes the Pick of it that it uses.
 */
import type { AgentSession } from "./types";
import type { buildPageManifest } from '../services/pages/pageManifest';
import type { RecordSourceOptions, TrustSource, TurnRef } from '../services/turnTrust';
import type { MemoryInjector } from './memoryInjection';
import type { InstructionsInjector } from './instructionsInjection';
import type { DelegationInjector } from './delegationInjection';
import type {
  BackgroundSubscriber, CancelRequest, DurableTurnIdentity, HubSubscriber, PrepareModelTurn, SidecarTitleGenerator, TurnFinalizedEvent, TurnPersistence,
} from './chatHubTypes';
import type { TurnLog } from './chatTurnLog';

export interface ChatHubCore {
  prepareModelTurn?: PrepareModelTurn;
  readonly turns: Map<string, TurnLog>;
  readonly retainedTurns: Map<string, TurnLog[]>;
  readonly subscribers: Map<string, Set<HubSubscriber>>;
  readonly backgroundSubscribers: Set<BackgroundSubscriber>;
  readonly activeSessions: Map<string, AgentSession>;
  readonly idleCompactions: Map<string, Promise<void>>;
  readonly activeTurnCompletions: Map<string, Promise<void>>;
  readonly selfTurnQueues: Map<string, Promise<void>>;
  readonly pendingSelfTurns: Set<string>;
  readonly requestedSelfTurnCompletions: Map<string, Promise<void>>;
  readonly waitingPeople: Map<string, Map<string, number>>;
  readonly personGates: Map<string, () => void>;
  readonly freeWaiters: Map<string, Set<() => void>>;
  readonly shutdownWaiters: Set<() => void>;
  readonly forceReleaseWaiters: Map<string, Set<() => void>>;
  readonly queuedRuntimeSelfTurns: Map<string, number>;
  readonly cancelledTurnIds: Set<string>;
  readonly cancelRequestedAt: Map<string, number>;
  readonly cancelTimers: Map<string, ReturnType<typeof setTimeout>>;
  readonly cancelListeners: Set<(request: CancelRequest) => void>;
  readonly turnFinalizedListeners: Set<(turn: TurnFinalizedEvent) => void>;
  /** ChatHub.prepareForShutdown has run (read when used: it changes). */
  readonly shuttingDown: boolean;
  readonly personWaitMs: number;
  readonly retentionMs: number;
  readonly persistence: TurnPersistence;
  readonly workspaceIdForNode: (nodeId: string) => string | null;
  readonly lookupDurableTurn: (turnId: string) => DurableTurnIdentity | null;
  readonly titleGenerator: SidecarTitleGenerator | null;
  readonly nodeTitle: (nodeId: string) => string | null;
  readonly pageManifestBuilder: typeof buildPageManifest;
  readonly memoryInjector: Pick<MemoryInjector, 'prepare' | 'forget'> | null;
  readonly instructionsInjector: Pick<InstructionsInjector, 'prepare' | 'forget'> | null;
  readonly delegationInjector: Pick<DelegationInjector, 'prepare' | 'forget'> | null;
  readonly isAssistantNode: (nodeId: string) => boolean;
  readonly assistantPurposeOf: (nodeId: string) => string;
  readonly recordUntrusted: (ref: TurnRef, source: TrustSource, options?: RecordSourceOptions) => void;
  /** ChatHub.noteMaybeFree. */
  noteMaybeFree(chatId: string): void;
  /** ChatHub.forgetInjectedMemory. */
  forgetInjectedMemory(session: AgentSession): void;
  /** ChatHub.persistError. */
  persistError(chatId: string, log: TurnLog, err: unknown): Promise<void>;
}
