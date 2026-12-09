// backend/src/agents/runtimeDeps.ts
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import type {
  HistoryStore, GlobalContextProvider, NativeStorageLookups, ProviderKeyStore, AgentConfigResolver,
} from "./ports";
import type { AgentSession } from "./types";
import { getEnvProviderApiKey, OPENROUTER_FREE_PROVIDER_ID } from "./pi/piProviders";
import type { AgentSessionState, ChatPermissionMode } from 'michi-shared';

export interface RuntimeDeps {
  historyStore: HistoryStore;
  /** Absolute base dir for per-user sandbox roots etc. */
  dataDir: string;
  /** Optional Pi ports. */
  globalContext?: GlobalContextProvider;
  nativeStorage?: NativeStorageLookups;
  providerKeys: ProviderKeyStore;
  agentConfig: AgentConfigResolver;
  onSessionStateChanged?: (session: AgentSession, ownerUserId: string | null, state: AgentSessionState) => void;
  chatPermissions?: {
    getMode(nodeId: string, ownerUserId?: string | null): ChatPermissionMode;
    /** Approve for me on top of Ask (Kiro V3 trust classifier). Absent: off. */
    getApproveForMe?(nodeId: string, ownerUserId?: string | null): boolean;
    hasGrant(nodeId: string, toolKey: string, ownerUserId?: string | null): boolean;
    grant(nodeId: string, toolKey: string, ownerUserId?: string | null): void;
    /** Changes on explicit permission updates, revoking temporary session trust. */
    resetToken?(nodeId: string, ownerUserId?: string | null): string;
  };
}

let deps: RuntimeDeps | undefined;

export function configureRuntimeDeps(next: {
  historyStore: HistoryStore;
  dataDir?: string;
  globalContext?: GlobalContextProvider;
  nativeStorage?: NativeStorageLookups;
  providerKeys?: ProviderKeyStore;
  agentConfig: AgentConfigResolver;
  chatPermissions?: RuntimeDeps['chatPermissions'];
  onSessionStateChanged?: RuntimeDeps['onSessionStateChanged'];
}): void {
  deps = {
    historyStore: next.historyStore,
    dataDir: next.dataDir ?? (process.env.AGENT_RUNTIME_DATA_DIR || path.join(os.homedir(), ".agent-runtime")),
    globalContext: next.globalContext,
    nativeStorage: next.nativeStorage,
    providerKeys: next.providerKeys ?? {
      getProviderApiKey: (provider, userId) => !userId || provider === OPENROUTER_FREE_PROVIDER_ID ? getEnvProviderApiKey(provider) : null,
    },
    agentConfig: next.agentConfig,
    chatPermissions: next.chatPermissions,
    onSessionStateChanged: next.onSessionStateChanged,
  };
  fs.mkdirSync(deps.dataDir, { recursive: true });
}

export function getRuntimeDeps(): RuntimeDeps {
  if (!deps) {
    throw new Error("runtime deps not configured; call configureRuntimeDeps() before using the runtime layer");
  }
  return deps;
}

/**
 * Test helper — reset the singleton between tests.
 * @testonly
 */
export function __resetRuntimeDeps(): void {
  deps = undefined;
}
