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
// Named, not `export *`: the module also holds the adapters' permission_request
// builder (permissionRequestEvent), which hosts never call; an adapter outside
// this package reaches it as its `internal/core/approvals`.
export {
  ApprovalCoordinator, approvalCoversTool, chatApprovalOptions, forcedApprovalOptions,
  type ApprovalCoordinatorOptions, type ToolNameCanonicalizer,
} from './core/approvals';

// Skills: the block a host sends for a skill a runtime does not run itself, and SKILL.md folder scans.
export {
  expandSkillPrompt, renderSkillBlock, scanSkillRoots, substituteSkillArguments, SKILL_FILE_MAX_BYTES, type SkillScanRoot,
} from './core/skills';

// Message metadata and payload types exposed by the runtime event contract.
export type {
  AgentRunWakeKind, AgentRunWakeSource, ApprovalCall, ArtifactChangePayload, AutoContinueReason, AutoContinueSource,
  BlockAnswerSource, ChatStreamPayloads, HandoffReceipt, CompanionCheckinKind, CompanionPostChange, CompanionPostChangeAction,
  CompanionPostChangeKind, CompanionPostMetadata, CompanionRunKind, CompanionSendSource, CompanionSendVia,
  CompanionTaintDetail, CompanionTurnMetadata, DurableMessageMetadata, RedoneMessageSource, SkillMessageMetadata,
  SkillOrigin, SpawnBranchTopic, StartedFromSource, ThreadMessagePlanSource, ThreadMessageSource, TokenCounts,
  ToolCallStreamPayload, TurnEndMark, TurnStartAssistantMetadata, UserInputRequestPayload,
} from 'michi-shared';

// Types reachable through the session and workflow contracts.
export { MULTI_MODEL_PHASES, MULTI_MODEL_STEP_STATUSES, MULTI_MODEL_SYNTHESIS_STATUSES } from 'michi-shared';
export type {
  ChatPermissionChoice, GraphAccess, PresetArg,
  ModelServiceTier, MultiModelContext, MultiModelPermissionMode, MultiModelPhase, MultiModelRunView,
  MultiModelStepKind, MultiModelStepStatus, MultiModelStepView, MultiModelSynthesisStatus,
  MultiModelSynthesisView, MultiModelThreadView, SessionUltracodeState,
  WorkflowLoopDto, WorkflowNodeRoundDto, WorkflowOmittedLeaves, WorkflowWatchDto,
} from 'michi-shared';

// Types and values reachable through the public runtime declarations.
export { RUNTIME_OPTION_FIELDS, USER_INPUT_APPROVAL_ICONS, WORKFLOW_ROLE_ACCESS, WORKFLOW_ROLE_CONTEXTS, WORKFLOW_ROLE_EXECUTORS, WORKFLOW_SCRIPT_CARDS, WORKFLOW_SCRIPT_SOURCES } from 'michi-shared';
export type {
  RunPermissionDenial, BackgroundTaskInfo, BackgroundTaskKind, BackgroundTaskOutput, BackgroundTaskStatus,
  RuntimeOptionFieldKinds, RuntimeOptionFields, UserInputApproval, UserInputApprovalFact,
  UserInputApprovalIcon, WorkflowApprovalKind, WorkflowChangeConflictDto,
  WorkflowChangedFileDto, WorkflowChangesDto, WorkflowNodeOpenDto, WorkflowRoleAccess,
  WorkflowRoleContext, WorkflowRoleExecutor, WorkflowSaveDto, WorkflowScriptCard,
  WorkflowScriptPermissionV1, WorkflowScriptPhaseV1, WorkflowScriptPlanViewV1,
  WorkflowScriptRoleViewV1, WorkflowScriptSource, WorkflowScriptTemplateRefV1,
  WorkflowStartedByDto,
} from 'michi-shared';

export { CR_WAKE_EVENT_KINDS } from 'michi-shared';
export type { CrWakeEventKind, CrWakeSource, AutoContinuePlan, PlannedAutoContinueReason } from 'michi-shared';
