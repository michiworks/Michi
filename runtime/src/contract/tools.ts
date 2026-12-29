import type { ResultBundleV1 } from 'michi-shared';
import type { RuntimeSessionOwner, RuntimeToolProfile } from './types';

// The result bundle a Run worker submits and its parts, which a host names when it receives one.
export type {
  ResultBundleV1, ResultBundleStatus, ResultArtifactRefV1, GitChangeSetRefV1, ExternalActionReceiptV1,
  ResourceMutationReceiptV1, RunUsageSummaryV1,
} from 'michi-shared';

// ---------------------------------------------------------------------------
// Tool contracts
//
// Names and shapes shared by adapters and the host's MCP tools: the Agent Run
// tool names and invoker, the tool bridge the adapters call for business
// effects, and the Run worker's result-submission tool. Only types, constants
// and pure functions live here; the implementations (createAgentToolBridge,
// createAgentRunToolBridge, RunResultCollector) stay in the host.
// ---------------------------------------------------------------------------

export const RUN_EXTERNAL_TOOL_NAMES = ['external_list_tools', 'external_call_tool'] as const;
export type RunExternalToolName = typeof RUN_EXTERNAL_TOOL_NAMES[number];
export function isRunExternalTool(name: string): name is RunExternalToolName {
  return name === 'external_list_tools' || name === 'external_call_tool';
}

export const AGENT_RUN_TOOL_NAMES = [
  ...RUN_EXTERNAL_TOOL_NAMES,
  'list_agents',
  'spawn_agent',
  'check_agent',
  'wait_agent',
  'send_agent_input',
  'cancel_agent',
  'watch_agent_runs',
  'update_agent_watch',
  // A chat's: a Run is never offered it (no user confirms the card there).
  'propose_delegation_policy',
] as const;
export type AgentRunToolName = typeof AGENT_RUN_TOOL_NAMES[number];

/** What one Agent Run tool call carries besides its arguments, from the session that makes it. */
export interface AgentRunToolCallMeta {
  runtimeToolCallId?: string | null;
  /**
   * The calling session's spawn_branches effect (AgentToolBridge.spawnBranches
   * with its own chat, cwd and follow-up setting), as its spawn_branches tool
   * calls it: spawn_agent with surface "thread" opens its branches through it.
   * Absent where the session may not branch.
   */
  spawnBranches?: (topics: BridgeSpawnBranchesArgs['topics']) => Promise<BranchResult[]>;
}

export interface AgentRunToolInvoker {
  /** Current catalog availability, independent of a warm session's eventual owner. */
  isAvailable?(): boolean;
  invoke(name: Exclude<AgentRunToolName, RunExternalToolName>, args: Record<string, unknown>, meta?: AgentRunToolCallMeta): Promise<Record<string, unknown>>;
}

export interface AgentRunToolSessionBinding {
  runtimeId: string;
  sessionId: string;
  owner: RuntimeSessionOwner;
  ownerUserId: string | null;
  workspaceId: string | null;
  nodeId: string | null;
}

export type AgentRunToolInvokerFactory = (
  binding: Readonly<AgentRunToolSessionBinding>,
) => AgentRunToolInvoker | null | undefined;

/**
 * Shared handlers for the business effects of the host's spawn_branches,
 * save_artifact and update_artifact tools.
 *
 * The bridge does NOT surface events. The host's MCP tools report their
 * effects through the slot's event sink (McpSlotCallbacks.sink), which each
 * adapter routes into its own session's events; a runtime whose tools run
 * in process reports them itself.
 *
 * The runtime calls bridge.spawnBranches(...) etc. and consumes the
 * structured result. The bridge handles the durable side effects (creating
 * a new chat, persisting a context file).
 */
export interface SpawnedBranch {
  title: string;
  prompt: string;
  chatId: string;
  nodeId: string;
}

export interface BridgeFailure {
  error: {
    code: 'INVALID_ARGUMENT' | 'NOT_FOUND' | 'NOT_ALLOWED' | 'UNAVAILABLE';
    message: string;
  };
}

export type BranchRefusal = { title: string } & BridgeFailure;
export type BranchResult = SpawnedBranch | BranchRefusal;

export interface BridgeSpawnBranchesArgs {
  /** The chatId that initiated the spawn (the "parent" branch). */
  parentChatId: string;
  /** Cwd inherited by the children. */
  cwd: string;
  /** Whether children should also instruct the agent to call set_follow_ups. */
  enableFollowUps: boolean;
  /** Cloud owner of the parent session, forwarded to durable graph lookup. */
  ownerUserId?: string | null;
  /**
   * taskClass or profile (at most one): the branch runs on that delegation
   * policy rule's or profile's runtime and model instead of the parent's.
   */
  topics: Array<{ title: string; prompt: string; taskClass?: string; profile?: string }>;
}

export interface BridgeSaveContextArgs {
  cwd: string;
  /** Runtime chat id used to resolve the durable workspace owner. */
  chatId?: string;
  ownerUserId?: string | null;
  /** Letters of any language, digits, _ and -, at most 200 UTF-8 bytes, in NFC (artifactNameProblem in the shared package). The bridge enforces this. */
  name: string;
  body?: string;
  /** Existing regular file inside the workspace, of any type. Exclusive with body. */
  path?: string;
}

export interface BridgeContextResult {
  /** Durable contexts row id. Present in the production bridge. */
  id?: string;
  /** The Artifact's page, on a host that keeps Artifacts as pages (Michi's unified pages). */
  pageId?: string;
  name: string;
  filePath: string;
  size: number;
}

export type BridgeSaveContextResult = BridgeContextResult | BridgeFailure;
export type BridgeUpdateContextResult = BridgeContextResult | BridgeFailure;

export interface BridgeUpdateContextArgs {
  cwd: string;
  /** Runtime chat id used to resolve the durable workspace owner. */
  chatId?: string;
  ownerUserId?: string | null;
  /** Letters of any language, digits, _ and -, at most 200 UTF-8 bytes, in NFC (artifactNameProblem in the shared package). The bridge enforces this. */
  name: string;
  body: string;
}

export interface AgentToolBridge {
  /** Host tool extension: the adapters offer spawn_branches only when it is present. */
  spawnBranches?(args: BridgeSpawnBranchesArgs): Promise<BranchResult[]>;
  /** Host tool extension: the adapters offer save_artifact only when it is present. */
  saveContext?(args: BridgeSaveContextArgs): BridgeSaveContextResult;
  /** Host tool extension: the adapters offer update_artifact only when it is present. */
  updateContext?(args: BridgeUpdateContextArgs): BridgeUpdateContextResult;
  /** Optional generic Agent Run tools shared by every session; prefer
   * agentRunToolsForSession. Absent, chat tools are unchanged. */
  agentRuns?: AgentRunToolInvoker;
  /** Production path: bind orchestration tools to one immutable runtime
   * session identity. A factory avoids cross-session caller leakage when
   * several chats/Run Attempts execute concurrently. */
  agentRunToolsForSession?: AgentRunToolInvokerFactory;
  /** Feature state independent of session binding; lets native catalogs refresh only when it changes. */
  agentRunToolsEnabled?: () => boolean;
}

export function resolveAgentRunToolsForSession(
  bridge: AgentToolBridge,
  binding: AgentRunToolSessionBinding,
): AgentRunToolInvoker | null {
  if (bridge.agentRunToolsForSession) {
    const immutable = Object.freeze({
      ...binding,
      // Shallow: hostRef is passed by reference, and hosts give an immutable one.
      owner: Object.freeze({ ...binding.owner }) as RuntimeSessionOwner,
    });
    return bridge.agentRunToolsForSession(immutable) ?? null;
  }
  // A bridge with one shared invoker. Hosts should provide the session
  // factory, so a singleton invoker is never shared concurrently.
  return bridge.agentRuns ?? null;
}

export const SUBMIT_AGENT_RESULT_TOOL = 'submit_agent_result';

export interface RunWorkerToolProfile extends RuntimeToolProfile {
  /** In-process hook consumed by fake transports and future native tool bridges. */
  runWorkerTools: {
    submitAgentResult(owner: RuntimeSessionOwner, payload: unknown): ResultBundleV1;
  };
}
