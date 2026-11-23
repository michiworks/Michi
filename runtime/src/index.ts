export { RUNTIME_CONTRACT_VERSION } from './version';

// Host-facing contract: interfaces and event types, plus side-effect-free
// helpers and error classes that adapters and hosts share.
export * from './contract/types';
export * from './contract/events';
export * from './contract/errors';

// Instance-scoped runtime registry and session directory. Factories only: no
// module-level state, so several isolated managers can share one process.
export * from './core/runtimeManager';
export * from './core/sessionDirectory';
export * from './core/sessionStateFeed';
// Headless session driver for unattended hosts (batch jobs, scheduled runs).
export * from './core/headless/driver';
export * from './core/headless/errors';
// Persistent model catalog the CLI adapters share (their options take a RuntimeModelCache).
export {
  FileRuntimeCatalogCache, type RuntimeCatalogCache, type RuntimeCatalogSnapshot, type RuntimeModelCache,
} from './core/runtimeModelCache';

export * from './contract/descriptor';
export { descriptorOf, UNKNOWN_HARNESS, UNKNOWN_RUNTIME_DESCRIPTOR } from './core/descriptors';

// Host ports: what adapters need from the embedding application.
export * from './contract/host';
export { createDefaultHost, assertHostPorts, type DefaultHostOptions, type DefaultHostPortOverrides } from './core/defaultHost';
export { discardBackgroundTurn } from './core/backgroundTurns';

// MCP slot provider and tool-name contracts: the host's MCP slots and the
// tool names, bridge and result tool that adapters and host tools share.
export * from './contract/mcp';
export * from './contract/tools';

// Permission option ids sessions accept, and the broker decision mapping.
export * from './contract/permissions';

// Chat approvals: one-time, session and always-allow answers over the host permission port.
export * from './core/approvals';

// Skills: the block a host sends for a skill a runtime does not run itself, and SKILL.md folder scans.
export {
  expandSkillPrompt, renderSkillBlock, scanSkillRoots, substituteSkillArguments, SKILL_FILE_MAX_BYTES, type SkillScanRoot,
} from './core/skills';

export type { TokenCounts } from './contract/events';

// Types reachable through the session and workflow contracts.
export { GRAPH_BLOCKED_KINDS, GRAPH_ERROR_KINDS, GRAPH_PHASES, MULTI_MODEL_PHASES, MULTI_MODEL_STEP_STATUSES, MULTI_MODEL_SYNTHESIS_STATUSES } from 'michi-shared';
export type {
  BlockedBy, BlockedKind, ChatPermissionChoice, ErrorKind, GraphAccess, GraphInputReceipt,
  GraphPhase, GraphPresetDraftAnswer, GraphPresetDraftStatus, GraphSegment,
  GraphSegmentKind, GraphStepStatus, MultiModelGraphFinishView, MultiModelGraphLaneView,
  MultiModelGraphPresetDraftView, MultiModelGraphStepView, MultiModelGraphStub,
  MultiModelGraphView, PresetArg,
  ModelServiceTier, MultiModelContext, MultiModelPermissionMode, MultiModelPhase, MultiModelRunView,
  MultiModelStepKind, MultiModelStepStatus, MultiModelStepView, MultiModelSynthesisStatus,
  MultiModelSynthesisView, MultiModelThreadView, SessionUltracodeState,
  WorkflowLoopDto, WorkflowNodeRoundDto, WorkflowOmittedLeaves, WorkflowWatchDto,
} from 'michi-shared';
