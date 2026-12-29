/** Explicit review decisions, not a claim that every official feature is implemented. */
export interface DispositionGroup {
  names: string[];
  disposition: 'handled' | 'partial' | 'compatibility' | 'ignored' | 'unsupported' | 'deferred';
  reason: string;
  test?: string;
}

// Both generators were run from the same binary with --experimental. Preserve
// the mismatch instead of editing either official artifact to make them agree.
export const tsOnlyNotifications: Record<string, string[]> = {
  '0.156.1': ['rawResponse/completed', 'rawResponseItem/completed'],
  '0.175.0': ['rawResponse/completed', 'rawResponseItem/completed'],
  '0.177.4': ['rawResponse/completed', 'rawResponseItem/completed'],
  '0.178.0': ['rawResponse/completed', 'rawResponseItem/completed'],
  '0.179.0': ['rawResponse/completed', 'rawResponseItem/completed'],
  '0.180.0': ['rawResponse/completed', 'rawResponseItem/completed'],
};

export const notifications: DispositionGroup[] = [
  { names: ['item/agentMessage/delta', 'item/reasoning/textDelta', 'item/reasoning/summaryTextDelta',
    'item/commandExecution/outputDelta', 'item/mcpToolCall/progress'],
    disposition: 'handled', reason: 'Translate text, thought and tool activity deltas.', test: 'translator notifications' },
  { names: ['item/started', 'item/completed'], disposition: 'partial',
    reason: 'Per-item coverage below; authoritative text/diff/media reconciliation is deferred.', test: 'compact lifecycle' },
  { names: ['turn/started', 'turn/completed', 'error'], disposition: 'partial',
    reason: 'Active-turn lifecycle and terminal status; independent idle turns and retry UX are deferred.', test: 'terminal lifecycle' },
  { names: ['thread/tokenUsage/updated'], disposition: 'partial',
    reason: 'Active context uses last, not total; cache-write tokens and durable usage history are deferred.', test: 'translator notifications' },
  { names: ['thread/started', 'thread/status/changed', 'thread/closed'], disposition: 'partial',
    reason: 'Session discovers children; child reactivation and external parent lifecycle are deferred.' },
  { names: ['mcpServer/startupStatus/updated'], disposition: 'partial',
    reason: 'Active thread failures only; global/idle startup errors remain deferred.', test: 'translator notifications' },
  { names: ['serverRequest/resolved'], disposition: 'partial',
    reason: 'Suppress late replies and cancel local waits; permission-banner UI resolution remains deferred.', test: 'request identity' },
  { names: ['thread/compacted'], disposition: 'compatibility',
    reason: 'Deprecated end notification; prefer contextCompaction items.', test: 'compact lifecycle' },
  { names: ['item/fileChange/outputDelta'], disposition: 'compatibility',
    reason: 'Legacy apply_patch output; does not replace final changes/diff handling.', test: 'translator notifications' },
  { names: ['item/reasoning/summaryPartAdded'], disposition: 'ignored',
    reason: 'Summary boundaries are recovered from subsequent delta itemId and summaryIndex.' },
  { names: ['item/plan/delta'], disposition: 'ignored',
    reason: 'Codex says proposed-plan deltas need not match the completed plan item, which is shown instead.' },
  { names: ['turn/plan/updated'], disposition: 'handled',
    reason: 'Translate the checklist into a plan event (whole list each time).', test: 'translator notifications' },
  { names: ['turn/diff/updated'], disposition: 'handled',
    reason: 'Emit the active parent turn’s latest unified diff, including an empty snapshot.', test: 'translator notifications' },
  { names: ['item/fileChange/patchUpdated',
    'item/commandExecution/terminalInteraction', 'hook/started', 'hook/completed'], disposition: 'deferred',
    reason: 'Audited gap: patch and auxiliary activity still lack adapter mappings.' },
  { names: ['model/rerouted', 'model/verification', 'modelProvider/authRecoveryStarted',
    'modelProvider/authRecoveryCompleted', 'model/safetyBuffering/updated', 'warning', 'guardianWarning',
    'deprecationNotice', 'configWarning'], disposition: 'deferred',
    reason: 'Audited gap: model/auth/warning observability needs a scoped non-turn event path.' },
  { names: ['thread/name/updated', 'thread/settings/updated'], disposition: 'ignored',
    reason: 'Michi owns title/settings changes; external native changes are not synchronized.' },
  { names: ['thread/deleted'], disposition: 'ignored', test: 'thread delete',
    reason: 'discardNativeSession waits for the thread/delete answer; the notification that follows adds nothing.' },
  { names: ['thread/archived', 'thread/unarchived', 'thread/reverted',
    'thread/attachment/updated', 'thread/goal/updated', 'thread/goal/cleared', 'thread/queue/changed',
    'project/changed', 'thread/project/updated', 'thread/environment/connected', 'thread/environment/disconnected'],
    disposition: 'ignored', reason: 'Native project, archive, goal, queue and environment APIs are not used; goals are off in every thread.' },
  { names: ['item/autoApprovalReview/started', 'item/autoApprovalReview/completed', 'autoApprovalReview/strictReviewRequired'],
    disposition: 'ignored', reason: 'Runtime requests approvalsReviewer=user, not guardian review.' },
  { names: ['rawResponseItem/completed', 'rawResponse/completed'], disposition: 'ignored',
    reason: 'Raw-response subscription is not enabled; ResponseItem is not ThreadItem.' },
  { names: ['command/exec/outputDelta', 'process/outputDelta', 'process/exited', 'fs/changed'],
    disposition: 'ignored', reason: 'Standalone exec/process/fs APIs are not used.' },
  { names: ['account/rateLimits/updated'], disposition: 'partial',
    reason: 'Keeps the usage windows so a turn failed on usageLimitExceeded reports when they reset; no usage UI.', test: 'rate limits' },
  { names: ['mcpServer/oauthLogin/completed', 'mcpServer/event/stream/notification', 'account/updated',
    'account/login/completed', 'app/list/updated',
    'remoteControl/status/changed', 'externalAgentConfig/import/progress', 'externalAgentConfig/import/completed',
    'turn/moderationMetadata'], disposition: 'ignored',
    reason: 'Native account/catalog/OAuth/import/remote-control/metadata UIs are outside this adapter.' },
  { names: ['skills/changed'], disposition: 'handled',
    reason: 'Drops the cached skills/list answers; the next listing asks app-server again.', test: 'skills' },
  { names: ['fuzzyFileSearch/sessionUpdated', 'fuzzyFileSearch/sessionCompleted'], disposition: 'ignored',
    reason: 'Native fuzzy-search API is not used.' },
  { names: ['thread/sample/textDelta'], disposition: 'ignored',
    reason: 'Provisional text for a thread/sample request on this connection; Michi never sends thread/sample.' },
  { names: ['thread/search/partial'], disposition: 'ignored',
    reason: 'Partial rows for a thread/search/stream request on this connection; Michi never sends it and keeps its own search.' },
  { names: ['thread/prediction/updated'], disposition: 'ignored',
    reason: 'Result of thread/prediction/request, which Michi never sends; follow-ups are Michi’s own.' },
  { names: ['thread/readState/changed', 'thread/section/changed'], disposition: 'ignored',
    reason: 'Native unread position and sidebar sections; Michi keeps its own thread state and never calls readState/update or section/move.' },
  { names: ['account/gatewayOAuth/changed'], disposition: 'ignored',
    reason: 'Gateway OAuth login progress for account/gatewayOAuth/login, which Michi never starts; login stays in the Codex CLI.' },
  { names: ['thread/realtime/started', 'thread/realtime/itemAdded', 'thread/realtime/item/started',
    'thread/realtime/item/transcript/delta', 'thread/realtime/item/completed', 'thread/realtime/transcript/delta',
    'thread/realtime/transcript/done', 'thread/realtime/outputAudio/delta', 'thread/realtime/sdp',
    'thread/realtime/error', 'thread/realtime/closed'], disposition: 'ignored', reason: 'Realtime API is not used.' },
  { names: ['windows/worldWritableWarning', 'windowsSandbox/setupCompleted'], disposition: 'deferred',
    reason: 'Windows-native sandbox status requires separate platform coverage.' },
];

export const requests: DispositionGroup[] = [
  { names: ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'], disposition: 'partial',
    reason: 'Basic approval decisions; availableDecisions and additional scope presentation remain deferred.', test: 'wire approvals' },
  { names: ['item/tool/requestUserInput'], disposition: 'partial',
    reason: 'ID-keyed answers, skip and duplicate labels; secrets fail closed, nonblocking/timeout UX deferred.', test: 'wire input' },
  { names: ['item/permissions/requestApproval'], disposition: 'unsupported',
    reason: 'Grant an empty subset until permission-profile UI and subset validation are implemented.', test: 'wire fallback' },
  { names: ['mcpServer/elicitation/request'], disposition: 'partial',
    reason: 'Typed forms in a chat become a user-input card naming the server; Runs, URL, verification and untyped forms are declined.', test: 'wire elicitation' },
  { names: ['item/tool/call', 'account/chatgptAuthTokens/refresh', 'attestation/generate', 'applyPatchApproval', 'execCommandApproval'],
    disposition: 'unsupported', reason: 'Not negotiated/registered, or legacy v1; return JSON-RPC method-not-found, never a command decision.', test: 'wire fallback' },
];

export const items: DispositionGroup[] = [
  { names: ['contextCompaction'], disposition: 'handled', reason: 'Active-turn compaction start/end.', test: 'compact lifecycle' },
  { names: ['commandExecution', 'fileChange'], disposition: 'partial',
    reason: 'Lifecycle and declined status; final file changes and rich command metadata still deferred.', test: 'terminal lifecycle' },
  { names: ['mcpToolCall', 'dynamicToolCall', 'webSearch'], disposition: 'partial',
    reason: 'Generic tool lifecycle only; authoritative dynamic content/search results still deferred.' },
  { names: ['agentMessage', 'reasoning'], disposition: 'partial', reason: 'Consume deltas; final reconciliation and message metadata deferred.' },
  { names: ['userMessage', 'hookPrompt'], disposition: 'ignored', reason: 'Avoid duplicating local user messages or exposing hook injections.' },
  { names: ['functionCallOutput', 'enteredReviewMode', 'exitedReviewMode'], disposition: 'ignored',
    reason: 'Standalone tool output and native review APIs are not used.' },
  { names: ['plan'], disposition: 'partial',
    reason: 'A completed proposed plan is shown as answer text; no dedicated plan block.', test: 'collaboration modes' },
  { names: ['collabAgentToolCall', 'subAgentActivity'], disposition: 'partial',
    reason: 'Translated to a chip and the subagent roster; native rendering of every field is not complete (covered by codexSubagents.test).', test: 'translator notifications' },
  { names: ['imageView', 'imageGeneration'], disposition: 'partial',
    reason: 'Chip; generated image copied into .attachments and shown; result bytes and savedPath-less failures not rendered', test: 'translator notifications' },
  { names: ['sleep'], disposition: 'deferred', reason: 'Audited native item rendering gap; not silently counted as supported.' },
];

export const consumedEnums: Record<string, Record<string, string>> = {
  CommandExecutionStatus: { inProgress: 'in_progress', completed: 'completed', failed: 'failed', declined: 'declined' },
  PatchApplyStatus: { inProgress: 'in_progress', completed: 'completed', failed: 'failed', declined: 'declined' },
  TurnPlanStepStatus: { pending: 'pending', inProgress: 'in_progress', completed: 'completed' },
  TurnStatus: { inProgress: 'start', completed: 'completed', failed: 'runtime_error', interrupted: 'cancelled' },
};

export const responseTypes: Record<string, string> = {
  'item/commandExecution/requestApproval': 'CommandExecutionRequestApprovalResponse',
  'item/fileChange/requestApproval': 'FileChangeRequestApprovalResponse',
  'item/tool/requestUserInput': 'ToolRequestUserInputResponse',
  'mcpServer/elicitation/request': 'McpServerElicitationRequestResponse',
  'item/permissions/requestApproval': 'PermissionsRequestApprovalResponse',
  'item/tool/call': 'DynamicToolCallResponse',
  'account/chatgptAuthTokens/refresh': 'ChatgptAuthTokensRefreshResponse',
  'attestation/generate': 'AttestationGenerateResponse',
  applyPatchApproval: 'ApplyPatchApprovalResponse',
  execCommandApproval: 'ExecCommandApprovalResponse',
};

/**
 * Server requests the runtime still answers although the current official
 * schema no longer declares them, because a CLI back to
 * MIN_TESTED_CODEX_VERSION (runtime codexBinary.ts) can still send them. The
 * inventory asserts this is exactly the set of CODEX_SERVER_REQUESTS missing
 * from the baseline. `params` and `response` are copied verbatim from the
 * protocol.schema.json of `lastCliVersion`: the newest baselined CLI that
 * declares the method (CLIs between it and the current baseline were not
 * baselined).
 */
export interface CompatibilityMethod {
  lastCliVersion: string;
  reason: string;
  test: string;
  params: object;
  response: object;
}

export const compatibilityRequests: Record<string, CompatibilityMethod> = {
  'currentTime/read': {
    lastCliVersion: '0.156.1',
    reason: 'Absent from the 0.175.0 schema; older CLIs read the client clock with it. Answered with whole Unix seconds.',
    test: 'wire fallback',
    params: { properties: { threadId: { type: 'string' } }, required: ['threadId'], title: 'CurrentTimeReadParams', type: 'object' },
    response: { properties: { currentTimeAt: { description: 'Current time as whole Unix seconds.', format: 'int64', type: 'integer' } },
      required: ['currentTimeAt'], title: 'CurrentTimeReadResponse', type: 'object' },
  },
};
