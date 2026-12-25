// First: the background service reads ~/.michi/.env before any module reads its settings.
import './bootEnv';
import { resolveBranchBoundary } from './services/branchBoundary';
import { startMetaAgentMetrics, stopMetaAgentMetrics } from './services/metaAgentMetrics';
import { stopSearchReader } from './services/searchReader';
import { nextPerformanceContext, startEventLoopDiagnostics, withPerformanceContext } from './services/performanceDiagnostics';
import { jsonConfigErrorResponse } from "./routes/jsonConfigErrorResponse";
import { persistSessionState } from './services/sessionStatePersistence';
import { applyPendingChatModel, hasPendingChatModel } from './services/chatModelChange';
import express from 'express';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import { randomUUID } from 'node:crypto';
import { botRoutines } from './services/bots/work/routines';
import { workTasks } from './services/bots/work/tasks';
import { workDecisions } from './services/bots/work/decisions';
import { watchWorkNow } from './services/bots/work/now';
import { branchRoleRefusal, createSpawnChild, spawnRefusal } from './services/spawnChild';
import { fromNodeHeaders, toNodeHandler } from 'better-auth/node';
import { setupSpaFallback } from './routes/spaFallback';
import { setupMobileAccessRoutes } from './routes/mobileAccess';
import { setupDictationRoutes } from './routes/dictation';
import { setupTerminalRoutes } from './routes/terminals';
import { loadNodePty, TerminalHost } from './services/terminalHost';
import { setupCommandRunRoutes } from './routes/commandRuns';
import { CommandRunHost } from './services/commandRunHost';
import { setupSelfUpdateRoutes } from './routes/selfUpdate';
import { setupAcpRegistryRoutes } from './routes/acpRegistry';
import { configureAcpRegistryService, createAcpRegistryService, registryAgentsAllowed } from './agents/acpRegistryAgents';
import { SelfUpdater } from './services/selfUpdate';
import { readMobileAccessChoice, readPhoneTerminalChoice, saveMobileAccessChoice, savePhoneTerminalChoice } from './services/mobileAccess';
import { createMobileAccess, defaultMobileAccessProvider } from './services/mobileAccessManager';
import { setupAssistantRoutes } from './routes/assistant';
import { isAssistantWorkspace } from './assistant/identity';
import { currentAssistantNodeId, findAssistantWorkspace, migrateAssistantV2 } from './assistant/store';
import { createCompanionRouter } from './routes/companion';
import { bootCompanion, type RunningCompanion } from './services/companion/boot';
import { CompanionError } from './services/companion/errors';
import { createMichiSource } from './services/companion/sources/michi';
import { BackgroundReader } from './services/backgroundReader';
import { settleNewUserSourceDefaults, spacesVisitMayStartFirstRun } from './services/companion/getStarted';
import { stopConversationTurn } from './services/companion/turnedOff';
import { clearSummaryHomeCards } from './services/homeCards/repository';
import { startSpacesFirstRun } from './services/metaAgent/firstRun';
import { LOCAL_AGENT_OWNER_ID } from './services/agentOwner';
import { setCompanionCardDeps } from './services/companion/cards';
import { watchConversationWaiting } from './services/companion/conversationWaiting';
import { watchScheduledJobItems } from './services/companion/scheduledJobItems';
import { companionEvents, encodeCompanionChangedEvent } from './services/companion/delivery';
import { setCompanionAttention } from './services/companion/notices';
import { CompanionPresence } from './services/companion/presence';
import { createNoopCompanionService, startCompanionDelegation, startCompanionItemConversation } from './services/companion/service';
import { setCompanionItemWorkDeps } from './services/companion/itemWork';
import { getCompanionSettings, migrateCompanionPause } from './services/companion/settings';
import type { CompanionService } from './services/companion/types';
import { setupMetaAgentRoutes } from './routes/metaAgent';
import { setupMetaAgentOverviewRoutes } from './routes/metaAgentOverview';
import { setupMetaAgentRunNowRoutes } from './routes/metaAgentRunNow';
import { log } from './services/logger';
import { applyOutboundProxyFromEnv } from './services/outboundProxy';
import { DATA_RETENTION_STEPS, runRetentionSweep } from './services/dataRetention';
import { observeAccess } from './services/accessLog';
import { setupMichiRoutes } from './routes/michi';
import { setupDigestRoutes } from './routes/digests';
import { setupPersistenceRoutes } from './routes/persistence';
import { setupThreadTitleRoutes } from './routes/threadTitles';
import { readPrefs } from './services/prefsConfig';
import { setPrefsWrittenHandler } from './services/prefsApply';
import { claudeSubagentDefaultsTracker } from './agents/claudeSubagentDefaults';
import { claudeCodeModeTracker } from './agents/michiClaudeOptions';
import { stepsFeature } from './agents/stepsTool';
import { setupPaneInspectionRoutes } from './routes/paneInspection';
import { setupPeerRoutes } from './routes/peer';
import { setupConversationUpdatesRoutes } from './routes/conversationUpdates';
import { setupPagesRoutes } from './routes/pages';
import { setupBotWorkRoutes } from './routes/botWork';
import { setupSpacesHomeRoutes } from './routes/spacesHome';
import { chatHubLiveWait, configureHomeLiveWait } from './services/pages/homeSections';
import { setupHomeCardsRoutes } from './routes/homeCards';
import { setupSpacesHomeRunRoutes } from './routes/spacesHomeRuns';
import { retryStoppedMaintenance } from './services/metaAgent/overview';
import { chatHubLiveTurn, configureProgressCardLiveTurns } from './services/pages/progressCards';
import { configurePagePreview, createPagePreviewMiddleware } from './services/pages/pagePreview';
import { setupPageHelperRoutes } from './routes/pageHelpers';
import { setupPageComponentRoutes } from './routes/pageComponents';
import { setupAnswerUiSandboxRoutes } from './routes/answerUiSandbox';
import { setupBlockSubmissionRoutes } from './routes/blockSubmissions';
import { setupPageMaintenanceRoutes } from './routes/pageMaintenance';
import { configurePaneInspectionEventBus } from './services/paneInspectionSubscribe';
import { setupBackupRoutes } from './routes/backup';
import { setupProfileBundleRoutes } from './routes/profileBundle';
import { setupSearchRoutes } from './routes/search';
import { setupVersionRoutes } from './routes/version';
import { setupReviewDraftRoutes } from './routes/reviewDrafts';
import { setupReviewReadRoutes } from './routes/reviewReads';
import { setupAdminRoutes } from './routes/admin';
import { setupAgentRoutes } from './routes/agent';
import { setupCustomAgentRoutes } from './routes/customAgents';
import { setupDelegationPolicyRoutes } from './routes/delegationPolicies';
import { setupWorkflowScriptRoutes, setupWorkflowScriptRunRoutes } from './routes/workflowScripts';
import { setupAgentRunRoutes } from './routes/agentRuns';
import { setupWorkflowRunRoutes } from './routes/workflowRuns';
import { setupRunsFeedRoutes } from './routes/runsFeed';
import { setupBackgroundTaskRoutes } from './routes/backgroundTasks';
import { setupMultiModelRunRoutes } from './routes/multiModelRuns';
import { configureMultiModelTools } from './agents/multiModelTool';
import { multiModelToolsEnabled } from './agents/builtinTools';
import { answerChatPermission } from './services/chatPermissionAnswers';
import { createChildThread, childAvailable } from './services/multiModel/childThreads';
import { MultiModelApprovalMirror } from './services/multiModel/approvalsMirror';
import { readNodePermissionSetting, resolveChatPermissionSetting } from './services/chatPermissions';
import { carryReplyTrust, carrySenderTrust } from './agents/threadMessageWakes';
import { DEFAULT_PLATFORM_POLICY } from './agents/runs/effectivePermissionPolicy';
import { CheckoutWriteLock } from './services/workflows/executors/checkoutLock';
import { RunExecutor } from './services/workflows/executors/runExecutor';
import { ThreadExecutor } from './services/workflows/executors/threadExecutor';
import { structuredOutputOf, structuredRefusal } from './services/workflows/structuredResult';
import { MultiModelOrchestrator } from './services/multiModel/orchestrator';
import { ReadyModelsService } from './services/multiModel/readyModels';
import { isMultiModelStepTurn, SqliteMultiModelStore } from './services/multiModel/store';
import { turnViewOf } from './services/collaborationTurn';
import { threadTurnReceipt } from './services/threadMessageWakeStore';
import { workflowRunHub } from './services/workflowRunHub';
import { backgroundSubagentRegistry } from './services/backgroundSubagentRegistry';
import { backgroundTaskRegistry } from './services/backgroundTaskRegistry';
import { endNodeBackgroundSubagents, endOrphanedBackgroundSubagents } from './services/backgroundSubagentEndsRepository';
import { authModeOrigins, createAuthCors, installLocalAccessGuards } from './services/localOrigins';
import { setupUploadsRoutes } from './routes/uploads';
import { setupFilesRoutes } from './routes/files';
import { setupArtifactRoutes } from './routes/artifacts';
import { closeAllArtifactWatchers } from './services/artifactWatcher';
import { setupDiffRoutes } from './routes/diff';
import { setupReviewRoutes } from './routes/review';
import { setupBackendConnectionRoutes } from './routes/backendConnections';
import { setupSettingsSyncRoutes } from './routes/settingsSync';
import { SettingsSyncer } from './services/settingsSyncer';
import { setupHostDirectoryRoutes } from './routes/hostDirectories';
import { publicBuildInfo, runningBuild } from './services/buildInfo';
import { ChatManager } from './services/chatManager';
import { getAuthForHost, runAuthMigrations } from './services/auth';
import { resolveAccessPolicy } from './services/accessPolicy';
import { createSessionAccessMiddleware } from './routes/middleware/sessionAccess';
import { McpSlotRegistry, mountMcp } from './services/mcpServer';
import { JSON_BODY_LIMIT_BYTES } from './services/requestBodyLimit';
import { initDb, getDbPath, closeDb, closeAuditDb, openExistingAuditDb } from './services/db';
import { importRunHeaders } from './services/runs/runImporter';
import { startRunLedgerShadow } from './services/runs/ledgerShadow';
import { initDbWorker, shutdownDbWorker } from './services/dbWorkerClient';
import { auditLogHealth, recordAudit } from './services/audit';
import { installStartupSignalHandlers } from './services/startupSignals';
import { clearBootFailure, recordBootFailure } from './services/bootFailure';
import { shutdownWhenParentDisconnects } from './services/parentDisconnect';
import { scanGraphIntegrity } from './services/graphIntegrity';
import { getAgentConfig, loadAgentConfig, updateAgentConfig, reconcileRuntimeWithRegistered, resolveModel, resolveProvider, resolveReasoning } from './services/agentConfig';
import { setProviderEnvBindings, getProviderApiKey } from './services/secrets';
import { getWarmStatus, markReady, markFailed } from './services/readyState';
import { getRuntime, listRuntimes, registerRuntime } from './agents/registry';
import { findRemoteRuntimeDefault } from './services/remoteRuntimeDefault';
import { acpRegistryRuntimeFactory, getEnabledFactories, registryAgentSpawnEnv, type RuntimeFactory } from './agents/runtimeFactories';
import { createMichiRuntimeHost } from './agents/michiRuntimeHost';
import { unknownNativeEventCounts } from 'michi-runtime/internal/core/unknownNativeEvents';
import { agentRunToolsBindingFor } from './agents/agentRunInvocation';
import { createAgentToolBridge } from './agents/toolBridge';
import { artifactWriteCwd } from './services/workspaceSandbox';
import { workflowThreadRefusal, type MichiBackendHealth, type WorkflowRoleAccess } from 'michi-shared';
import type { ProviderEnvBinding } from './agents/types';
import * as sessionRegistry from './agents/sessionRegistry';
import type { AgentRuntime } from './agents/types';
import type { AcpAgentRuntime } from 'michi-runtime/internal/adapters/kiro/AcpAgentRuntime';
import { printEnvInfo } from './envDetect';
import { startupMark } from './services/startupTrace';
import { configureRuntimeDeps } from './agents/runtimeDeps';
import { resolveChatPermissionMode, resolveChatApproveForMe, hasChatToolGrant, grantChatTool, chatPermissionResetToken } from './services/chatPermissions';
import { contextPageId, getNode, getNodeLiveness, getNodeSessionBinding, listMessages, getWorkspace, getWorkspaceInstructions, recoverInterruptedTurns, upsertAgentContextMetadata } from './services/dbRepository';
import { sessionPlanSnapshot } from './services/planSnapshot';
import { getMichiDataDir } from './services/dataDir';
import {
  createRemoteAccessMiddleware,
  remoteAccessEnabled,
  remoteAccessToken,
  remoteServerId,
  resolveListenHost,
  selfLoopbackBase,
  validateRemoteAccessConfiguration,
} from './services/remoteAccess';
import { sshTunnelManager } from './services/sshTunnelManager';
import { listThreadsAnywhere, readNodeAnywhere, readNodeOverviewAnywhere, searchMessagesAnywhere } from './services/crossMachine/crossMachineReads';
import { createPeerReplyWakeSource, startPeerReplyPoller } from './services/crossMachine/crossMachineWrites';
import { configurePeerWork } from './services/crossMachine/peerWork';
import { resumePeerWrites } from './services/crossMachine/peerInbound';
import { FileRuntimeCatalogCache } from './agents/runtimeModelCache';
import { refreshRuntimeModelsInBackground } from './agents/runtimeModelRefresh';
import { createAgentRunAssembly, type AgentRunAssembly } from './agents/agentRunAssembly';
import { configureCustomAgentEditTool } from './agents/customAgentEditTool';
import { chatHub } from './agents/chatHub';
import { installWorkTurns } from './services/bots/work/turns';
import { workSpeech } from './services/bots/work/speech';
import { configureThreadMessaging } from './agents/threadMessageTool';
import { isRegisteredLiveSession } from './agents/requestedTurnStart';
import { chatHubAwaitingUser } from './services/chatAwaitingUser';
import { settleRetiredSenderWakes, settleStoppedThreadWakes } from './agents/threadMessageWakes';
import { acquireSessionRestoreLock } from './services/nativeResume';
import { AutoContinue } from './services/autoContinue';
import { michiPause } from './services/michiPause';
import { AgentRunAdministrativeLifecycle } from './services/agentRunAdministrativeLifecycle';
import { createStreamTransport } from './services/streamTransport';
import { setupScheduledJobRoutes } from './routes/scheduledJobs';
import { setupMemoryRoutes } from './routes/memories';
import { setupSkillRoutes } from './routes/skills';
import { setupMemoryExtractionRoutes } from './routes/memoryExtraction';
import {
  attachMemoryExtractionScheduler, installMemoryExtractionHooks, migrateRetiredExplicitMode, wakeMemoryExtraction,
} from './services/memory/extractionService';
import { watchConversationSwitches } from './services/memory/typedText';
import { activateLegacyPendingMemories } from './services/memory/activateLegacyPending';
import { turnBackgroundWorkOffOnce } from './services/backgroundWorkOff';
import { indexTurn, startRecallBackfill } from './services/memory/recallIndex';
import { attributeTurnInBackground } from './services/memory/replySources';
import { startNativeMemoryImport } from './services/memory/nativeMemoryImport';
import { createMemoryDirectAnswerer } from './services/memory/extractionDirect';
import { markExtractionBoot, watchConversationPresence } from './services/memory/extractionRun';
import { createLocalOriginGuard, isLoopbackListenHost } from './routes/middleware/localControl';
import { ScheduledJobsRepository } from './services/scheduledJobs/repository';
import { ScheduledJobScheduler } from './services/scheduledJobs/scheduler';
import { ChatScheduledJobExecutor, isSchedulableWorkspace } from './services/scheduledJobs/chatExecutor';
import { scheduledJobEvents } from './services/scheduledJobs/events';
import { structureEvents } from './services/structureEvents';
import { connectRunningWorkIndex } from './services/runningWork/runningWorkIndex';
import { runningWorkIndex } from './services/runningWork/runningWorkService';
import { encodeWorkActivityEvent, WorkActivity } from './services/workActivity';
import { createDesktopAppLauncher } from './services/scheduledJobs/appLauncher';
import { scheduledJobsFeatureEnabled } from './services/scheduledJobs/feature';
import { configureScheduledJobTools } from './agents/scheduledJobTools';
import { scheduledJobCreateNeedsApproval } from './services/scheduledJobs/settings';
import { customAgentsFeature } from './services/customAgentsFeatureGate';
import { scriptWorkflowsFeature } from './services/workflows/featureGate';
import { botModeFeature } from './services/bots/featureGate';
import { ScriptWorkflowError, ScriptWorkflowService } from './services/workflows/service';
import { WorkflowWaitScheduler } from './services/workflows/waits/scheduler';
import { createTimeWaitSource } from './services/workflows/waits/sources/time';
import { createReviewService } from './services/review/service';
import { createReviewSendService } from './services/review/send';
import { bootReviewReads, registerReviewReadSourceLoader } from './services/review/read/boot';
import { createReviewReadSourceLoader } from './services/review/readSourceLoader';
import { recordFinalizedTurnChanges } from './services/review/turnChanges';
import { callerWorkflowRecipe, callerWorkflowTemplates } from './services/workflows/callerLibrary';
import { createScriptRunEndWake } from './services/workflows/endWake';
import { chatTargetUnavailable } from './services/chatTarget';
import { reconcileWakesAtBoot } from './services/wakes/wakeBoot';
import { WakeDispatcher } from './services/wakes/wakeDispatcher';
import { WakeSourceRegistry } from './services/wakes/wakeSources';
import { createWorkWakeSource, sweepWork } from './services/bots/work/wakes';
import { createThreadReplyWakeSource } from './services/wakes/threadReplyWakeSource';
import { recordUntrustedSource } from './services/turnTrust';
import { oweWake } from './services/wakes/wakeStore';
import type { PlanTurnDeps } from './services/multiModel/turnRunner';
import { workflowTurnOrigin } from './services/workflows/turnOrigin';
import { convertWorkflowPresets } from './services/workflows/presetConversion';
import { workflowApplyHook, workflowDiscardHook } from './services/agentRunActions';
import { configureWorkflowScriptTools } from './agents/workflowScriptTool';
import { configureSaveWorkflowTool } from './agents/saveWorkflowTool';
import { configureScriptRunPanes } from './agents/paneInspectionScript';
import { effectiveDelegationPolicyForChat } from './services/delegationPolicies';
import { getNodeWorkspaceId } from './services/repository/ownership';
import { workConversationCwd } from './services/workConversationWorktree';
import { createWorkConversationWorktreeCleanup } from './services/workConversationWorktreeCleanup';
import { chatWorkspaceIsGit } from './services/runs/callerContext';
import { offerUiTokenToParent } from './services/uiToken';
import { reconcileSavedPagesQuietly } from './services/pages/savedPages';
import { AttentionService } from './services/attention/attentionService';
import { getNotificationLevel } from './services/attention/notificationLevel';
import { setupAttentionRoutes } from './routes/attention';
import { setupInterruptedTurnRoutes } from './routes/interruptedTurns';
import { setupAutoContinueRoutes } from './routes/autoContinue';
import { subscribeChatBlockSubmitted, subscribeNodeCompletionSeen, subscribePermissionAnswered } from './services/attentionSignals';
import { panePresenceRegistry } from './services/panePresence';
import { AgentRunsRepository } from './services/agentRunsRepository';

// Load backend/.env explicitly. The default `dotenv.config()` looks in
// process.cwd(), but in the electron + monorepo dev loop the cwd is the
// repo root, so `backend/.env` would silently be missed. Resolving from
// __dirname makes us cwd-independent.
dotenv.config({ path: path.join(__dirname, '..', '.env') });
// The background service has read ~/.michi/.env already (./bootEnv).
const SERVICE_MODE = process.env.MICHI_SERVICE_MODE === '1';
if (applyOutboundProxyFromEnv()) log.info('boot', 'outbound requests use HTTP(S)_PROXY');
/** How long after the backend starts listening the boot work no window waits for begins (afterFirstWindow). */
const AFTER_FIRST_WINDOW_MS = 10_000;
// Reject unsupported combinations before opening databases or starting runtimes.
const accessPolicy = resolveAccessPolicy();
const REQUIRE_AUTH = accessPolicy.requireAuth;
startupMark('backend_process_start', { node: process.version, serviceMode: SERVICE_MODE });

function isDirectory(absPath: string | undefined): absPath is string {
  if (!absPath || !path.isAbsolute(absPath)) return false;
  try {
    return fs.statSync(absPath).isDirectory();
  } catch {
    return false;
  }
}

function resolveDefaultCwd(): string {
  const explicit = process.env.MICHI_DEFAULT_CWD;
  if (isDirectory(explicit)) return explicit;

  const launchCwd = process.env.MICHI_LAUNCH_CWD;
  if (isDirectory(launchCwd)) return launchCwd;

  const cwd = process.cwd();
  const parent = path.dirname(cwd);
  if (
    path.basename(cwd) === 'backend' &&
    fs.existsSync(path.join(parent, 'package.json')) &&
    fs.existsSync(path.join(parent, 'backend', 'package.json'))
  ) {
    return parent;
  }

  return cwd;
}

const defaultCwd = resolveDefaultCwd();
validateRemoteAccessConfiguration();

function shouldBootWarm(cwd: string): boolean {
  // Finder-launched packaged apps often inherit "/" as cwd. Warming the
  // filesystem root is wasted work; the renderer will warm the real workspace
  // once hydration discovers it.
  return path.parse(cwd).root !== cwd;
}

log.info('boot', 'backend starting', {
  pid: process.pid,
  node: process.version,
  logDir: log.logDir(),
  defaultCwd,
  processCwd: process.cwd(),
});
const app = express();
const stopEventLoopDiagnostics = startEventLoopDiagnostics();
const port = process.env.PORT || 3000;

// Until the graceful shutdown below is installed, SIGINT/SIGTERM wait instead
// of killing startup mid-snapshot (services/startupSignals.ts).
const releaseStartupSignals = installStartupSignalHandlers();
// Initialize SQLite before anything that might need it. When that fails the
// backend exits; the launcher shows the recorded reason.
try {
  initDb();
} catch (error) {
  recordBootFailure(getMichiDataDir(), error);
  throw error;
}
clearBootFailure(getMichiDataDir());
openExistingAuditDb();
if (process.env.MICHI_CLOUD !== '1') startMetaAgentMetrics();
// Spin up the async database worker thread. It opens its own WAL connection
// to the same data.db file so writes execute off the main thread. Hot-path
// routes (ensure-session) call dbWorker.* instead of synchronous dbRepository.
void initDbWorker(getDbPath()).catch((err) => {
  log.warn('boot', 'dbWorker failed to initialize; falling back to sync writes', { error: (err as Error).message });
});
// Custom Agents / Agent Runs: Settings › Experimental turns them on and off
// without a restart (onPrefsWritten below).
customAgentsFeature.apply(readPrefs());
// Script workflows use both preferences for tool exposure and check each run's own requirements.
scriptWorkflowsFeature.apply(readPrefs());
// Bots: Bot wakes run, and a Kiro session group lists the Bot tools, only while Settings › Experimental › Bots is on.
botModeFeature.apply(readPrefs());
// Steps for longer work: the tool and its prompt rule, while Settings › Experimental has it on.
stepsFeature.apply(readPrefs());
// The Michi app that forked this backend gets the UI token over the fork's IPC channel (services/uiToken.ts).
offerUiTokenToParent();
// Unified pages (services/pages/savedPages.ts): every Artifact is a page. Boot
// repairs what a write missed (a failed sync, or an older backend with them
// switched off), before any route or agent writes one.
reconcileSavedPagesQuietly('boot');
// Every turn a previous process left active ends as interrupted, wake turns
// included: an Agent Run wake turn keeps its prompt as its user message, so
// Resume carries it on, and nothing is run again. Then the owed wakes are
// reconciled (services/wakes/wakeBoot.ts), synchronously and in the database
// only; the wake dispatcher delivers them once it opens below.
const bootAt = Date.now();
const interruptedTurns = recoverInterruptedTurns(bootAt);
if (interruptedTurns > 0) {
  log.warn('boot', 'recovered interrupted turns', { count: interruptedTurns });
}
const wakeReconciliation = reconcileWakesAtBoot({ now: bootAt });
if (Object.values(wakeReconciliation).some((count) => count > 0)) {
  log.info('boot', 'wakes reconciled', { ...wakeReconciliation });
}
// Server attention (services/attention/): decides notifications once, from
// every turn the hub runs, presence (window focus and visible panes) and the
// view marks that record a completion as seen; every window of the owner
// receives them on the background feed. Subscribed before any turn starts.
const attentionRuns = new AgentRunsRepository();
// V shows in the Companion panel, which reports no pane presence: the panel's own beacons (fed below, at the Companion
// routes) say when it has focus, and V counts as shown while it does, as a visible pane for any other conversation.
const companionPanel = new CompanionPresence(Date.now());
const attentionService = new AttentionService({
  presence: panePresenceRegistry,
  getRun: (ownerUserId, runId) => attentionRuns.getRun(ownerUserId, runId),
  // A multi-model branch's answer or review notifies nobody; the synthesis does.
  isHandOffTurn: isMultiModelStepTurn,
  // What an agent showed the user from a folded collaboration turn notifies, exchange or not.
  isFoldedTurn: (nodeId, turnId) => turnViewOf(nodeId, turnId) === 'folded',
  // The agent's own conversation speaks under the name the user gave it.
  assistantName: () => getCompanionSettings().displayName,
  // Michi's posts are seen where its panel has focus.
  agentPanelFocused: () => companionPanel.isPanelFocused(Date.now()),
  // Settings › Notifications, for Electron main's banners and the wake of a quit app.
  level: getNotificationLevel,
});
chatHub.subscribeBackground({
  includeForeground: true,
  send: (_chatId, event) => attentionService.observeChatEvent(event),
  close: () => {},
});
panePresenceRegistry.subscribeAttentionSignals((ownerUserId, shown) => attentionService.presenceChanged(ownerUserId, shown));
subscribeNodeCompletionSeen((event) => attentionService.nodeCompletionSeen(event));
subscribePermissionAnswered((event) => attentionService.permissionAnswered(event));
// A chat block's answer or skip ends the question its reply's record asks (a skip starts no turn).
subscribeChatBlockSubmitted((event) => attentionService.chatBlockSubmitted(event));
// Approvals that wait only on a workflow run: a Claude workflow agent asking between turns, a Kiro step.
workflowRunHub.subscribe((_ownerUserId, run) => attentionService.observeWorkflowRun(run));
// Trash, archive, moves and purges reach the records of their targets.
structureEvents.subscribe({ send: (frame) => attentionService.structureChanged(frame) });
// A Scheduled Job run that waits on the user, or finished with Notify on.
scheduledJobEvents.subscribe({ send: (event) => attentionService.observeScheduledRun(event) });
attentionService.start();
// Before any agent session starts: the background subagents stored as still
// waiting for an outcome ran in processes the previous backend owned, which
// are gone, so their outcome never comes. A failed sweep leaves them as they
// were (the renderer still reads them as interrupted once the live feed says
// no process tracks them).
try {
  const ended = endOrphanedBackgroundSubagents();
  if (ended.subagents > 0) log.info('boot', 'recorded background subagents ended by the restart', { ...ended });
} catch (error) {
  log.warn('boot', 'background subagent sweep failed', { error: (error as Error).message });
}
// A session whose process ends with background subagents still running
// records how they ended on the node's stored rosters.
backgroundSubagentRegistry.setEndRecorder((ownerUserId, nodeId, ends) => {
  const recorded = endNodeBackgroundSubagents(ownerUserId, nodeId, ends);
  return recorded ? { workspaceId: recorded.workspaceId } : null;
});
log.info('boot', 'db initialized');

// Load persisted agent runtime/provider/model config (with env overrides)
loadAgentConfig();
log.info('boot', 'agent config loaded');

// Wire Michi's SQLite / secrets / config into the runtime layer's injection
// seam. MUST run before any runtime is constructed or warmed, since the
// runtime modules read getRuntimeDeps() at call-time and throw if unconfigured.
configureRuntimeDeps({
  onSessionStateChanged: persistSessionState,
  chatPermissions: { getMode: resolveChatPermissionMode, getApproveForMe: resolveChatApproveForMe, hasGrant: hasChatToolGrant, grant: grantChatTool, resetToken: chatPermissionResetToken },
  historyStore: { getNode, listMessages, getWorkspace, getWorkspaceInstructions, getPlanSnapshot: sessionPlanSnapshot,
    getBranchHistory: (childNodeId, parentNodeId, userId) => resolveBranchBoundary({ childNodeId, parentNodeId, userId })?.messages,
  },
  dataDir: getMichiDataDir(),
  nativeStorage: {
    chatNodeState: getNodeLiveness,
    runAttemptState: (attemptId) => attentionRuns.getAttemptState(attemptId),
    runState: (runId) => attentionRuns.getRunState(runId),
  },
  providerKeys: { getProviderApiKey },
  // Pi's thread tools: this machine's readers, or another machine's through its saved connection.
  globalContext: { listThreads: listThreadsAnywhere, searchMessages: searchMessagesAnywhere, readNode: readNodeAnywhere, readNodeOverview: readNodeOverviewAnywhere },
  agentConfig: { getAgentConfig, resolveProvider, resolveModel, resolveReasoning },
});

// The listener's address once bound: a host name such as localhost binds one of its addresses.
let boundListenAddress: string | undefined;
const mcpRegistry = new McpSlotRegistry({ mcpPort: Number(port), mcpHost: () => boundListenAddress ?? resolveListenHost() });
const runtimeModelCache = new FileRuntimeCatalogCache(getMichiDataDir());
// One host for every runtime: the adapters read Michi through its ports.
const runtimeHost = createMichiRuntimeHost();
// Before the first runtime registers: the manager reads session ownership from this host.
sessionRegistry.configureRuntimeManager(runtimeHost);

// Register the enabled runtimes (filtered by MICHI_ENABLED_RUNTIMES, or
// all of them locally) through a single factory loop. Each factory
// creates its runtime with a bridge whose createChild opens a
// spawn_branches child (services/spawnChild.ts) in that runtime and starts
// its first turn. Provider
// env bindings are collected here and pushed into secrets.ts after
// registration.
const allEnvBindings: ProviderEnvBinding[] = [];
let kiroRuntime: AcpAgentRuntime | undefined;
let agentRunAssembly: AgentRunAssembly | null = null;
function createRuntime(factory: RuntimeFactory): AgentRuntime {
    let runtime!: AgentRuntime;
    const bridge = createAgentToolBridge({
        createChild: (args) => createSpawnChild(runtime, args, {
            startTurn: (turn) => chatHub.startRequestedSelfTurn(turn),
            isLiveSession: isRegisteredLiveSession,
        }),
        spawnRefusal,
        branchRoleRefusal,
        artifactCwd: (session) => artifactWriteCwd(session, defaultCwd),
        persistContext: ({ chatId, ownerUserId, name, filePath, size }) => {
            const userId = ownerUserId ?? undefined;
            const binding = getNodeSessionBinding(chatId, userId);
            if (!binding) {
                log.warn('bridge', 'context metadata skipped (chat has no durable binding)', { chatId, name });
                return false;
            }
            const id = upsertAgentContextMetadata({
                workspaceId: binding.workspaceId,
                nodeId: binding.nodeId,
                name,
                filePath,
                size,
                userId,
            });
            // The Artifact's page (unified pages) goes into the tool result and artifact_saved/updated.
            const pageId = id ? contextPageId(id) : null;
            return id && pageId ? { id, pageId } : id;
        },
        agentRunToolsEnabled: () => customAgentsFeature.isEnabled(),
        agentRunToolsForSession: (binding) => {
            // Null while Custom Agents is off, so ordinary chats are not handed
            // spawn_agent & co. at all.
            if (!agentRunAssembly) return null;
            const caller = agentRunToolsBindingFor(binding);
            return caller ? agentRunAssembly.toolInvokerForSession(caller) : null;
        },
    });
    runtime = factory.create({
      bridge,
      mcpRegistry,
      mcpPort: Number(port),
      defaultCwd,
      modelCache: runtimeModelCache,
      host: runtimeHost,
    });
    registerRuntime(runtime);
    if (factory.id === 'kiro') kiroRuntime = runtime as AcpAgentRuntime;
    if (factory.envBindings) allEnvBindings.push(...factory.envBindings);
    log.info('boot', 'runtime registered', { id: runtime.id });
    return runtime;
}
for (const factory of getEnabledFactories()) createRuntime(factory);
// ACP Registry agents the user installed (agents/acpRegistryAgents.ts), as
// runtimes acp-<id>: from their receipts now, and on each install, update or
// removal without a restart. Before any session starts: the sweep of what an
// interrupted install left assumes no agent process runs.
const acpRegistry = createAcpRegistryService({
  dataDir: getMichiDataDir(),
  allowed: registryAgentsAllowed(),
  createRuntime: (receipt) => createRuntime(acpRegistryRuntimeFactory(receipt, getMichiDataDir())),
  isTurnActive: (nodeId) => chatHub.isActive(nodeId) || chatHub.isOwnerTurnActive(nodeId),
  spawnEnv: registryAgentSpawnEnv,
  nodeBin: process.execPath,
});
configureAcpRegistryService(acpRegistry);
acpRegistry.registerInstalled();
setProviderEnvBindings(allEnvBindings);
reconcileRuntimeWithRegistered(listRuntimes().map((r) => r.id));

// The Companion v2 merge (DESIGN-v2 §7): the assistant's conversations become
// the one conversation V, once, synchronously, before any route opens or any
// agent session starts. It reads the registered runtimes and the agent config,
// so it runs after both; reading the registry earlier would claim the runtime
// manager before configureRuntimeManager. The assistant exists only in the
// desktop app.
if (process.env.MICHI_CLOUD !== '1') {
  try {
    const merged = migrateAssistantV2();
    log.info('boot', 'assistant v2 merge', { mergedAt: merged.mergedAt });
  } catch (error) {
    log.error('boot', 'assistant v2 merge failed', { error: (error as Error).message });
  }
  try {
    migrateCompanionPause();
  } catch (error) {
    log.error('boot', 'the Companion pause merge failed', { error: (error as Error).message });
  }
  // Before anything polls or a route answers: someone who has not met Michi starts with the outside sources off (D17).
  try {
    settleNewUserSourceDefaults();
  } catch (error) {
    log.warn('boot', 'companion source defaults not settled', { error: (error as Error).message });
  }
}
// The Spaces Home summary no longer writes the chat Home's greeting and cards (D13): what it wrote goes, once.
try {
  clearSummaryHomeCards();
} catch (error) {
  log.warn('boot', 'summary Home cards not cleared', { error: (error as Error).message });
}

// kiroRuntime may be undefined in Pi-only / Claude-only deployments;
// ChatManager guards its Kiro-specific methods accordingly.
const chatManager = new ChatManager(kiroRuntime, defaultCwd);
chatHub.configureModelTurn({
  hasPending: hasPendingChatModel,
  apply: (nodeId, session, ownerUserId, isCurrent) => applyPendingChatModel(nodeId, session, ownerUserId,
    (id, selection, owner) => chatManager.restoreModelSelection(id, selection, owner), isCurrent),
});
// The wakes Michi owes chats (services/wakes/): each source registers below,
// before the dispatcher opens at the boot gate.
const wakeSources = new WakeSourceRegistry();
const wakeDispatcher = new WakeDispatcher({
  hub: chatHub,
  ensureSession: (input) => chatManager.ensureParentSession(input),
  acquireRestoreLock: acquireSessionRestoreLock,
  isLiveSession: isRegisteredLiveSession,
  targetUnavailable: (nodeId, workspaceId) => chatTargetUnavailable(getNode(nodeId), workspaceId),
  sources: wakeSources,
  notifyUndeliverable: (wake, detail) => attentionService.wakeUndeliverable(wake.targetNodeId, wake.id, detail),
});
// A send_to_thread wake's reply, once its target turn ended.
wakeSources.register(createThreadReplyWakeSource());
// The turns a Bot's task is owed (services/bots/work/wakes.ts).
wakeSources.register(createWorkWakeSource(id => wakeDispatcher.schedule(id)));
// A reply from another machine's thread to a send_to_thread there (services/crossMachine/crossMachineWrites.ts).
wakeSources.register(createPeerReplyWakeSource());
configureThreadMessaging({
  ensureSession: (input) => chatManager.ensureParentSession(input),
  startTurn: (args) => chatHub.startRequestedSelfTurn(args),
  acquireRestoreLock: acquireSessionRestoreLock,
  isLiveSession: isRegisteredLiveSession,
  newTurnId: () => randomUUID(),
  startWaitMs: 3_000,
  awaitingUser: (chatId) => chatHubAwaitingUser(chatHub, chatId),
  isShuttingDown: () => chatHub.isShuttingDown(),
  scheduleWake: (id) => wakeDispatcher.schedule(id),
});
// A Stop withdraws the wakes owed to the stopped turn (first, so a reply
// committing its start is cancelled rather than settled), then ends the
// send_to_thread wake chain the stopped turn is part of.
chatHub.onCancel(({ turnId }) => wakeDispatcher.callerStopped(turnId));
chatHub.onCancel(({ turnId }) => settleStoppedThreadWakes(turnId));
// An archived or deleted chat (with its thread or workspace) takes no more
// turns: its wakes settle and its live session goes (ChatManager.releaseRetiredSessions).
structureEvents.subscribe({
  send: (frame) => {
    wakeDispatcher.structureChanged(frame);
    settleRetiredSenderWakes(frame);
    void chatManager.releaseRetiredSessions(frame)
      .catch((error) => log.warn('chat', 'retired chat session sweep failed', { error: error instanceof Error ? error.message : String(error) }));
  },
});
// A turn that stopped at a limit or failed on an error that clears up is carried on (services/autoContinue.ts);
// one the previous process's end cut short, once this one listens (below).
const autoContinue = new AutoContinue({
  hub: chatHub,
  ensureSession: (input) => chatManager.ensureParentSession(input),
  acquireRestoreLock: acquireSessionRestoreLock,
  isLiveSession: isRegisteredLiveSession,
  userChatsOn: () => getCompanionSettings().autoContinueChats,
  michiPaused: (ownerUserId) => michiPause(ownerUserId).paused,
  // A turn this machine's Auth lapsed under goes on once it is renewed; cloud mode has no Auth of the user's.
});
autoContinue.start();
// What Bots work on follows the turns of its conversations (services/bots/work/turns.ts).
const botWork = installWorkTurns({ carriesOn: nodeId => autoContinue.pending().some(one => one.nodeId === nodeId) });
// Multi-model plans (services/multiModel/): proposed by a chat agent, run by
// the backend once the user presses Start.
const multiModelStore = new SqliteMultiModelStore();
const multiModelReadyModels = new ReadyModelsService({ catalogCache: runtimeModelCache });
const multiModel = new MultiModelOrchestrator({
  hub: workflowRunHub,
  store: multiModelStore,
  chat: chatHub,
  ensureSession: (input) => chatManager.ensureParentSession(input),
  acquireRestoreLock: acquireSessionRestoreLock,
  isLiveSession: isRegisteredLiveSession,
  hasLiveSession: (nodeId) => !!sessionRegistry.peekLiveSession(nodeId),
  createChild: (input) => createChildThread(input, { defaultCwd, store: multiModelStore }),
  answerPermission: answerChatPermission,
  subscribePermissionAnswered,
  turnError: (turnId) => threadTurnReceipt(turnId)?.error ?? null,
  readyModels: multiModelReadyModels,
});
configureMultiModelTools({
  propose: (caller, args, opts) => multiModel.propose(caller, args, opts),
  listReadyModels: (caller) => multiModel.listReadyModels(caller),
});
// A branch deleted, restored or archived after its run ended updates the run's rows (branchGone).
structureEvents.subscribe({ send: (frame) => multiModel.structureChanged(frame) });
const workflowWaits = new WorkflowWaitScheduler({
  sources: { time: createTimeWaitSource() },
  isLeaseHolder: () => (scheduledJobScheduler ? scheduledJobScheduler.status().active : true),
});
const reviewService = createReviewService();
const reviewSend = createReviewSendService();
// Michi's reads load their source and diffs through the same review service.
registerReviewReadSourceLoader(createReviewReadSourceLoader(() => reviewService));
// Script workflows (services/workflows/): proposed by a chat agent, run in the
// QuickJS sandbox once the user presses Start. Off (the default), every tool,
// route and run of them is refused or absent.
// Their steps: agent() as an Agent Run, say() as a turn in the role's branch thread (executors/).
const workflowCheckoutLock = new CheckoutWriteLock();
const workflowRunExecutor = new RunExecutor({
  agentRuns: () => agentRunAssembly?.workflowRuns() ?? null,
  concurrency: (run) => Math.min(DEFAULT_PLATFORM_POLICY.maxConcurrentRuns,
    effectiveDelegationPolicyForChat(run.ownerUserId, run.callerNodeId)?.limits?.maxConcurrentPerChat ?? Infinity),
  writeLock: workflowCheckoutLock,
});
let workflowOpenQueue: Promise<unknown> = Promise.resolve();
// The turns a script run's say() steps start in its branch threads (the run's end wakes its chat through the wake dispatcher).
const workflowTurnDeps: PlanTurnDeps = {
  startTurn: (args) => chatHub.startRequestedSelfTurn(args),
  ensureSession: (input) => chatManager.ensureParentSession(input),
  // Branches open one at a time, as a workflow plan's do.
  serialOpen: (fn) => {
    const next = workflowOpenQueue.catch(() => {}).then(fn);
    workflowOpenQueue = next.catch(() => {});
    return next;
  },
  hasLiveSession: (nodeId) => !!sessionRegistry.peekLiveSession(nodeId),
  acquireRestoreLock: acquireSessionRestoreLock,
  isLiveSession: isRegisteredLiveSession,
  requestedTurnStatus: (turnId) => chatHub.requestedTurnStatus(turnId),
  turnError: (turnId) => threadTurnReceipt(turnId)?.error ?? null,
  turnErrorCategory: (turnId) => chatHub.turnErrorCategory(turnId),
  whenFree: (nodeId, signal) => chatHub.whenFree(nodeId, signal),
};
// What a run's branch thread starts with: its caller chat's own permission setting.
const workflowPermissionOf = (callerNodeId: string, ownerUserId: string) =>
  readNodePermissionSetting(callerNodeId, process.env.MICHI_CLOUD === '1' ? ownerUserId : undefined);
// What the plan and run cards say: the mode the branches ask by (the global setting first), as Compare's legacy card did.
const workflowCardPermissionOf = (callerNodeId: string, ownerUserId: string) =>
  resolveChatPermissionSetting(callerNodeId, process.env.MICHI_CLOUD === '1' ? ownerUserId : undefined);
function threadRefusal(runtimeId: string, access: WorkflowRoleAccess, sessionLane?: boolean): string | null {
  const runtime = getRuntime(runtimeId);
  if (!runtime) return `Runtime "${runtimeId}" is not enabled here`;
  return workflowThreadRefusal(runtimeId, sessionLane === false ? { workflowLane: false } : runtime.capabilities, access);
}
const workflowThreadExecutor: ThreadExecutor = new ThreadExecutor({
  threadRefusal,
  worktreeCwd: workConversationCwd,
  createChild: (input) => createChildThread(input, { defaultCwd, store: multiModelStore }),
  turnDeps: workflowTurnDeps,
  store: multiModelStore,
  cancelTurn: (nodeId, turnId) => { chatHub.cancel(nodeId, turnId); },
  isShuttingDown: () => chatHub.isShuttingDown(),
  // A Compare branch given another model after Start keeps its old chat, and answers in a new one.
  childAvailable: (nodeId) => childAvailable(nodeId) && !scriptWorkflows.retiredBranch(nodeId),
  threadOf: (runId: string, role: string): string | null => scriptWorkflows.branchThreadOf(runId, role),
  permissionOf: workflowPermissionOf,
  titleOf: (nodeId) => getNode(nodeId)?.title ?? null,
  runtimeLabel: (runtimeId) => getRuntime(runtimeId)?.label ?? runtimeId,
  carryTrust: carrySenderTrust,
  subscribeFrames: (listener) => chatHub.subscribeBackground({ includeForeground: true, send: (_chatId, event) => listener(event), close: () => {} }),
  mirror: new MultiModelApprovalMirror({
    hub: workflowRunHub,
    getPendingPermission: (chatId) => chatHub.getPendingPermission(chatId),
    answer: answerChatPermission,
  }),
  writeLock: workflowCheckoutLock,
});
// Plan §3.2 step 7: a run that completed or failed wakes the chat that started it with its result and Changes,
// as a wake it owes with its end and the wake dispatcher delivers.
const scriptRunEndWake = createScriptRunEndWake({
  unavailable: (nodeId, workspaceId) => chatTargetUnavailable(getNode(nodeId), workspaceId),
  effects: (runId) => scriptWorkflows.effects.list(runId),
  carryTrust: carryReplyTrust,
  titleOf: (nodeId) => getNode(nodeId)?.title ?? null,
  storedRun: (ownerUserId, runId) => scriptWorkflows.store.get(ownerUserId, runId),
  schedule: (id) => wakeDispatcher.schedule(id),
  withdraw: (sourceRef, detail) => wakeDispatcher.withdrawSource('workflow_end', sourceRef, detail),
});
const scriptWorkflows: ScriptWorkflowService = new ScriptWorkflowService({
  hub: workflowRunHub,
  activeCallerTurnId: (nodeId, turnId) => chatHub.activeTurnIdForNode(nodeId, turnId),
  allowsRun: (requirements) => scriptWorkflowsFeature.allowsRun(requirements),
  approvalFor: (nodeId, ownerUserId) => ({
    needsApproval: scriptWorkflowsFeature.needsApproval(),
    mode: resolveChatPermissionMode(nodeId, process.env.MICHI_CLOUD === '1' ? ownerUserId : undefined),
  }),
  policyFor: effectiveDelegationPolicyForChat,
  workspaceIsGit: chatWorkspaceIsGit,
  runtimeCheck: (runtimeId, executor, access) => {
    if (executor === 'thread') return threadRefusal(runtimeId, access);
    if (!getRuntime(runtimeId)) return `Runtime "${runtimeId}" is not enabled here`;
    if (executor === 'run' && agentRunAssembly && !agentRunAssembly.runRuntimeIds().includes(runtimeId)) {
      return `Runtime "${runtimeId}" cannot run an Agent Run step: give the role executor "thread", or another runtime`;
    }
    return null;
  },
  structuredRefusal: (role) => {
    const runtime = getRuntime(role.profile.runtimeId);
    const capable = listRuntimes().filter((candidate) => structuredOutputOf(candidate.capabilities)).map((candidate) => candidate.label);
    return structuredRefusal(runtime?.label ?? role.profile.runtimeId, runtime?.capabilities, capable);
  },
  callerProfile: (nodeId) => {
    const node = getNode(nodeId);
    if (!node?.runtime_id) return null;
    return { runtimeId: node.runtime_id, ...(node.model_id ? { modelId: node.model_id } : {}), ...(node.provider_id ? { providerId: node.provider_id } : {}) };
  },
  workspaceOfNode: (nodeId) => getNodeWorkspaceId(nodeId),
  // A7: the writing steps' worktrees apply into the checkout together when the run ends; the card can discard them.
  // workflow(name): the template that wins the name in the run's library, as /name finds it.
  executors: {
    agent: workflowRunExecutor, thread: workflowThreadExecutor, apply: workflowApplyHook(), discard: workflowDiscardHook(), wait: workflowWaits,
    templates: callerWorkflowTemplates,
  },
  endWake: scriptRunEndWake.port,
  // The plan card names each role's runtime and model as the multi-model cards do.
  roleLabels: (runtimeId, providerId, modelId) => multiModelReadyModels.labelsFor(runtimeId, providerId, modelId),
  // The Compare card's picks are checked against the models ready now, as propose_multi_model_plan's are.
  readyModels: (ownerUserId) => multiModelReadyModels.list(ownerUserId),
  permissionOf: workflowCardPermissionOf,
  // run_workflow and /name: the template that wins the name in the chat's library, as the / menu lists it.
  recipes: callerWorkflowRecipe,
  // Design §9: a trusted recipe runs without its plan card only for a turn the user asked for themselves,
  // with models that can run now.
  turnOrigin: (caller) => (caller.nodeId ? workflowTurnOrigin(caller.nodeId, caller.turnId ?? null) : { kind: 'unknown' }),
  unavailableRoles: async (ownerUserId, roles) => {
    const snapshot = await multiModelReadyModels.snapshot(ownerUserId);
    const out: string[] = [];
    for (const [key, role] of Object.entries(roles)) {
      const { runtimeId, providerId, modelId } = role.profile;
      try {
        await multiModelReadyModels.resolvePick(ownerUserId, { runtimeId, providerId: providerId ?? null, modelId: modelId ?? null }, snapshot);
      } catch {
        out.push(key);
      }
    }
    return out;
  },
});
const stopWorkflowStarts = chatHub.onTurnFinalized(turn => scriptWorkflows.callerTurnFinalized(turn));
configureSaveWorkflowTool(scriptWorkflows);
wakeSources.register(scriptRunEndWake.source);
configureWorkflowScriptTools({
  propose: (caller, args) => scriptWorkflows.propose(caller, args),
  run: (caller, args) => scriptWorkflows.runTemplate(caller, args),
  refusal: (error) => error instanceof ScriptWorkflowError
    ? { code: error.code, message: error.message, ...(error.problems ? { problems: error.problems } : {}) } : null,
});
configureScriptRunPanes({
  isScriptRun: (ownerUserId, runId) => scriptWorkflows.isScriptRun(ownerUserId, runId),
  describe: (ownerUserId, runId) => scriptWorkflows.describe(ownerUserId, runId),
  subscribe: (listener) => workflowRunHub.subscribe((ownerUserId, run) => listener(ownerUserId, run)),
});
agentRunAssembly = createAgentRunAssembly({
  modelCatalogs: async (ownerUserId) => (await multiModelReadyModels.snapshot(ownerUserId)).runtimes,
  isEnabled: () => customAgentsFeature.isEnabled(),
  chatManager,
  defaultCwd,
  dataDir: getMichiDataDir(),
  // Watches in notify mode become attention records (finished/failed per Run).
  notifier: attentionService.agentRunNotifier,
  // A fired chat Watch's wake (owed by fireWatch) and a waiting Run's question go through the wake dispatcher.
  wakes: {
    schedule: (id) => wakeDispatcher.schedule(id),
    oweQuestion: (input) => oweWake({ ...input, sourceKind: 'run_question' }),
    withdraw: (id, detail) => wakeDispatcher.withdraw(id, detail),
  },
});
configurePeerWork({
  runs: () => agentRunAssembly!.workflowRuns(),
  runtimeIds: () => agentRunAssembly!.runRuntimeIds(),
  definitions: agentRunAssembly.definitionService,
});
configureCustomAgentEditTool({ definitions: agentRunAssembly.definitionService, isEnabled: () => customAgentsFeature.isEnabled() });
wakeSources.register(...agentRunAssembly.wakeSources());
const stopRunLedgerShadow = startRunLedgerShadow({
  agentEvents: agentRunAssembly.coordinator.events, workflowRuns: workflowRunHub,
});
// Whether this backend is busy, for the desktop app's sleep blocker (the desktop feed below).
// Before the Agent Runs recovery and the workflow hub's re-attach, so their moves reach it.
const workActivity = new WorkActivity();
const stopWorkActivity = workActivity.connect({
  chat: chatHub, agentRuns: agentRunAssembly.coordinator.events, workflows: workflowRunHub,
  background: runningWorkIndex, ownerUserId: LOCAL_AGENT_OWNER_ID,
});

const agentRunLifecycle = new AgentRunAdministrativeLifecycle({
  quiesceRun: async (ownerUserId, runId) => {
    await agentRunAssembly!.coordinator.quiesceForAdministrativeDeletion(ownerUserId, runId);
  },
  cleanupRun: async (runId, resources) => {
    const cleaner = agentRunAssembly!.resourceCleaner;
    if (!cleaner.cleanupResources) {
      throw new Error('Agent Run resource cleaner cannot clean captured resources');
    }
    await cleaner.cleanupResources(runId, resources);
  },
  auditCleanupFailure: ({ ownerUserId, runId, message }) => {
    log.warn('boot', 'Agent Run administrative cleanup will retry', { ownerUserId, runId, message });
  },
});

let agentRunCleanupPass: Promise<void> | null = null;
const retryAgentRunCleanup = (): void => {
  if (agentRunCleanupPass) return;
  agentRunCleanupPass = agentRunLifecycle.retryPendingCleanup().then((result) => {
    if (result.cleanedRunIds.length || result.failed.length) {
      log.info('boot', 'Agent Run administrative cleanup pass complete', {
        cleaned: result.cleanedRunIds.length,
        failed: result.failed.length,
      });
    }
  }).catch((error) => {
    log.warn('boot', 'Agent Run administrative cleanup pass failed', {
      error: error instanceof Error ? error.message : String(error),
    });
  }).finally(() => {
    agentRunCleanupPass = null;
  });
};
retryAgentRunCleanup();
const agentRunCleanupTimer = setInterval(retryAgentRunCleanup, 60_000);
agentRunCleanupTimer.unref();

// Native files nothing can read again (the transcripts of purged chats and finished Runs, retired
// ones) are removed by the runtime that wrote them: once after boot, then daily. One pass at a time.
let nativeStorageSweep: Promise<unknown> | null = null;
const sweepNativeStorage = () => {
  if (nativeStorageSweep) return;
  nativeStorageSweep = Promise.allSettled(listRuntimes().map(async (runtime) => {
    if (!runtime.sweepNativeStorage) return;
    try {
      const result = await runtime.sweepNativeStorage();
      log.info('boot', 'native storage sweep complete', { runtime: runtime.id, result });
    } catch (error) {
      log.warn('boot', 'native storage sweep failed', { runtime: runtime.id, error: error instanceof Error ? error.message : String(error) });
    }
  })).finally(() => { nativeStorageSweep = null; });
};
sweepNativeStorage();
const nativeStorageSweepTimer = setInterval(sweepNativeStorage, 24 * 60 * 60 * 1000);
nativeStorageSweepTimer.unref();

// Data the owner keeps only for a while (services/dataRetention.ts): pruned in short batches and the
// freed pages handed back, 10 minutes after boot and then every 6 hours. One sweep at a time.
let dataRetentionSweep: Promise<unknown> | null = null;
const sweepRetainedData = () => {
  if (dataRetentionSweep) return;
  dataRetentionSweep = runRetentionSweep(DATA_RETENTION_STEPS)
    .then((result) => log.info('scheduler', 'data retention sweep complete', { ...result }))
    .catch((error) => log.warn('scheduler', 'data retention sweep failed', { error: error instanceof Error ? error.message : String(error) }))
    .finally(() => { dataRetentionSweep = null; });
};
setTimeout(sweepRetainedData, 10 * 60_000).unref();
const dataRetentionTimer = setInterval(sweepRetainedData, 6 * 60 * 60 * 1000);
dataRetentionTimer.unref();

// The worktrees of work conversations deleted, archived or idle for two weeks, and folders no conversation
// owns, go when nothing in them could be lost (services/workConversationWorktreeCleanup.ts): 10 minutes
// after boot, then hourly. Desktop only; one pass at a time.
const workConversationWorktreeCleanup = createWorkConversationWorktreeCleanup({
  conversationBusy: (nodeId) => chatHub.isBusy(nodeId),
  hasLiveSession: (nodeId) => !!sessionRegistry.peekLiveSession(nodeId),
  stopped: () => chatHub.isShuttingDown(),
});
let worktreeCleanupPass: Promise<unknown> | null = null;
const cleanUpWorktrees = () => {
  if (worktreeCleanupPass || process.env.MICHI_CLOUD === '1' || chatHub.isShuttingDown()) return;
  worktreeCleanupPass = workConversationWorktreeCleanup.sweep()
    .then((result) => {
      if (result.removed.length) log.info('workspace', 'work conversation worktree cleanup complete', { removed: result.removed.length, kept: result.kept.length });
    })
    .catch((error) => log.warn('workspace', 'work conversation worktree cleanup failed', { error: error instanceof Error ? error.message : String(error) }))
    .finally(() => { worktreeCleanupPass = null; });
};
setTimeout(cleanUpWorktrees, 10 * 60_000).unref();
const worktreeCleanupTimer = setInterval(cleanUpWorktrees, 60 * 60_000);
worktreeCleanupTimer.unref();

// Idle Kiro, Claude and Codex chats give their live session back (ChatManager.releaseIdleSessions);
// the next message resumes it. The Michi assistant's conversation is then
// restored in the background (ChatManager.keepAssistantResident), once this
// backend serves the Michi tools its process connects to. One pass at a time.
let idleSessionPass: Promise<unknown> | null = null;
let assistantResidentReady = false;
const runIdleSessionPass = () => {
  if (idleSessionPass) return;
  idleSessionPass = chatManager.releaseIdleSessions()
    .catch((error) => log.warn('chat', 'idle session sweep failed', { error: error instanceof Error ? error.message : String(error) }))
    .then(() => assistantResidentReady ? chatManager.keepAssistantResident() : false)
    .catch((error) => log.warn('chat', 'assistant resident pass failed', { error: error instanceof Error ? error.message : String(error) }))
    .finally(() => { idleSessionPass = null; });
};
const idleSessionTimer = setInterval(runIdleSessionPass, 60_000);
idleSessionTimer.unref();

const agentRunRecoveryPromise = agentRunAssembly.start()
  .then((summary) => {
    if (customAgentsFeature.isEnabled()) {
      agentRunAssembly!.completeFeatureEnable();
      log.info('boot', 'Agent Run recovery audit complete', { ...summary });
    }
    return summary;
  });

// The Meta agent chat window checks its tools inside each turn on some runtimes.

// Scheduled Jobs run prompts headlessly as ordinary durable chat turns. They
// are a desktop feature: cloud deployments have per-user owners and no local
// notification path, so the scheduler stays off there.
const SCHEDULED_JOBS_ENABLED = scheduledJobsFeatureEnabled();
// The one launcher that wakes a quit app to show what it missed (only the
// macOS background service may: createDesktopAppLauncher). The attention
// service wakes it for every record, so one wake a minute (DESIGN-v2 §5.1).
const appLauncher = createDesktopAppLauncher();
const scheduledJobExecutor = SCHEDULED_JOBS_ENABLED
  ? new ChatScheduledJobExecutor({
      chatHub,
      ensureSession: (input) => chatManager.ensureParentSession(input),
      releaseMaintenanceSession: (input) => chatManager.releaseMaintenanceSession(input),
      isLiveSession: isRegisteredLiveSession,
    })
  : null;
// Background discovery reads in worker threads, one per consumer, so one slow read cannot hold up or fail the other.
const maintenanceReads = new BackgroundReader(getDbPath());
const companionReads = new BackgroundReader(getDbPath());
const scheduledJobScheduler = scheduledJobExecutor
  ? new ScheduledJobScheduler({
      runPolicy: botRoutines,
      repository: new ScheduledJobsRepository(),
      executor: scheduledJobExecutor,
      events: scheduledJobEvents,
      // A hidden system workspace (the Michi assistant's) is not a place a
      // job may run in: to the scheduler it does not exist. Automatic memory
      // still reads V there, with direct calls only (extractionRun's hold).
      workspaceExists: (id) => isSchedulableWorkspace(getWorkspace(id)),
      maintenanceWorkspaceExists: (id) => isAssistantWorkspace(id),
      workspaceArchived: (id) => getWorkspace(id)?.archived_at != null,
      runtimeExists: (id) => !!getRuntime(id),
      serviceMode: SERVICE_MODE,
      maintenanceDiscovery: (records, now, activity) => maintenanceReads.maintenanceWork(records, now, activity),
      // Automatic memory answers with one direct structured call where the Meta agent's runtime has one.
      memoryDirect: createMemoryDirectAnswerer({ runtime: (id) => getRuntime(id) }),
      // The check-in lane (companion/checkinLane.ts): the Companion's, once it started (startCompanionEngine).
      checkinLane: {
        tick: (scheduler, now) => companion?.checkinLane.tick(scheduler, now),
        run: (input) => companion?.checkinLane.run(input) ?? Promise.resolve({ status: 'failed', summary: null, error: 'The Companion is not running' }),
      },
    })
  : null;
if (scheduledJobScheduler) {
  botRoutines.attachScheduler(scheduledJobScheduler);
  botRoutines.registerWorkServices({ tasks: workTasks, decisions: workDecisions });
}
// Tombstones for deleted/rejected memories are written on every backend; extraction runs only with the scheduler.
installMemoryExtractionHooks();
// Memory is on for everyone and nothing waits for approval: once per database, the retired explicit-only mode
// becomes auto and the pending memories older versions left become active. After the tombstone hook above,
// before the scheduler and the HTTP listener start; a failure is retried at the next start.
try {
  const moved = migrateRetiredExplicitMode();
  if (moved?.length) log.info('boot', 'memory: explicit-only mode moved to auto', { owners: moved.length });
} catch (error) {
  log.warn('boot', 'memory: explicit-only mode migration failed', { error: (error as Error).message });
}
try {
  const activated = activateLegacyPendingMemories();
  if (activated && (activated.activated || activated.merged)) log.info('boot', 'memory: activated legacy pending memories', { ...activated });
} catch (error) {
  log.warn('boot', 'memory: legacy pending activation failed', { error: (error as Error).message });
}
// Michi's agent and background work stay off until Settings turns them on: once per database, what older versions
// left on is turned off, before the scheduler and the Companion start. A failure is retried at the next start.
try {
  if (turnBackgroundWorkOffOnce()) log.info('boot', 'background work turned off until Settings turns it on');
} catch (error) {
  log.warn('boot', 'turning background work off failed', { error: (error as Error).message });
}
// Register the memory sources before the next prompt can replace them. Foreground listeners
// (including automatic continuation) keep their existing ordering.
// What a turn's runtime reported it changed becomes the turn's record, for its Review (services/review/turnChanges).
const pendingTurnChanges = new Set<Promise<void>>();
const stopTurnChanges = chatHub.onTurnFinalized((turn) => {
  const work = recordFinalizedTurnChanges(turn);
  pendingTurnChanges.add(work);
  void work.finally(() => pendingTurnChanges.delete(work));
});
// The CRs a turn raised, updated or was asked to follow: its chat follows them (services/crFollow/).
const pendingTurnMemory = new Set<Promise<void>>();
const stopTurnMemory = chatHub.onTurnFinalized(turn => {
  const work = attributeTurnInBackground(turn, () => indexTurn(turn));
  pendingTurnMemory.add(work);
  void work.then(() => pendingTurnMemory.delete(work), () => pendingTurnMemory.delete(work));
});
// Automatic extraction reads a conversation once it is quiet, or once the user left it (no window shows it, or
// they typed in another one); what waited when the last process stopped is read now.
markExtractionBoot(Date.now());
watchConversationPresence((nodeId) => panePresenceRegistry.getPresence({ kind: 'node', nodeId }).views.some((view) => view.visible)
  || (companionPanel.isPanelFocused(Date.now()) && nodeId === currentAssistantNodeId()));
// Leaving a conversation wakes extraction at once rather than at its next check: no window shows it any more, or the
// user typed in another one.
panePresenceRegistry.subscribeConversationsLeft(() => wakeMemoryExtraction());
watchConversationSwitches(() => wakeMemoryExtraction());
if (scheduledJobScheduler) attachMemoryExtractionScheduler(scheduledJobScheduler);
configureScheduledJobTools(scheduledJobScheduler && scheduledJobExecutor
  ? {
      scheduler: scheduledJobScheduler,
      isScheduledRunNode: (nodeId) => scheduledJobExecutor.isRunningOn(nodeId),
      workspaceName: (id) => getWorkspace(id)?.name ?? null,
      createNeedsApproval: scheduledJobCreateNeedsApproval,
    }
  : null);
// Resolved once the HTTP listener is bound (see app.listen below).
let markListening!: () => void;
const listeningPromise = new Promise<void>((resolve) => { markListening = resolve; });
/**
 * Boot work no window waits for, started once the first window has had time to
 * load: run on the same thread at boot, it slowed that window's requests.
 */
function afterFirstWindow(work: () => void): void {
  void listeningPromise.then(() => setTimeout(work, AFTER_FIRST_WINDOW_MS).unref());
}

// The Companion's engine (services/companion/boot.ts): the desktop app only,
// never with MICHI_DISABLE_COMPANION=1. It starts with the scheduler below and
// ticks only while this process holds the scheduler lease (DESIGN R2.14), so
// without a scheduler (MICHI_SCHEDULED_JOBS=0) it does not start at all. Until
// it runs, the Companion's routes answer from storage (createNoopCompanionService).
let companion: RunningCompanion | null = null;
// The tray's "<name> is waiting for you" follows V's requests (services/companion/conversationWaiting.ts); the desktop app only.
let stopConversationWaiting: (() => void) | null = null;
let stopScheduledJobItems: (() => void) | null = null;
function startCompanionEngine(): void {
  const scheduler = scheduledJobScheduler;
  if (process.env.MICHI_CLOUD === '1' || process.env.MICHI_DISABLE_COMPANION === '1' || !scheduler || shuttingDown || companion) return;
  try {
    companion = bootCompanion({
      chatHub, chatManager, isLeaseHolder: () => scheduler.status().active,
      coordinator: {
        michiSource: createMichiSource({ readConversations: (owner, now) => companionReads.companionConversations(owner, now) }),
      },
    });
    log.info('boot', 'companion started');
  } catch (error) {
    log.warn('boot', 'companion did not start', { err: error instanceof Error ? error.message : String(error) });
  }
}

// Start after interrupted-turn recovery so a run never races boot repair, and
// only once this process is reachable: a backend that failed to bind must not
// hold the scheduler lease and run jobs (or the Companion) no window can see.
void Promise.all([agentRunRecoveryPromise.catch(() => undefined), listeningPromise])
  .then(() => {
    scheduledJobScheduler?.start();
    if (scheduledJobScheduler) log.info('boot', 'scheduled jobs started', { serviceMode: SERVICE_MODE });
    startCompanionEngine();
  });
// The run header import re-reads every run (about half a second of this thread on a
// thousand-run database) to bring the runs table up to date with the stores it mirrors.
if (process.env.MICHI_DISABLE_RUNS_IMPORT !== '1') {
  afterFirstWindow(() => void importRunHeaders()
    .then(counters => log.info('boot', 'unified run header import finished', counters))
    .catch(error => log.warn('boot', 'unified run header import failed', { error: String(error) })));
}
// The graph integrity scan only reports, never repairs: a fix has to know what each window meant.
afterFirstWindow(() => {
  try {
    const integrity = scanGraphIntegrity();
    if (Object.values(integrity).some((count) => count > 0)) log.warn('boot', 'graph rows break placement invariants', integrity);
  } catch (error) {
    log.warn('boot', 'graph integrity scan failed', { error: (error as Error).message });
  }
});
// Memories and conversations from before the recall index: indexed once per database, in the background.
void listeningPromise
  .then(() => startRecallBackfill())
  .catch((error) => {
    log.warn('boot', 'memory recall index backfill failed', { error: error instanceof Error ? error.message : String(error) });
  });
// What Claude Code, Codex and Kiro remember in their own files (read, never written) becomes Michi memories, and again as they change.
void listeningPromise.then(() => startNativeMemoryImport());
// The boot gate for wakes: once this process is reachable (a woken agent's
// Michi tools call it) and Agent Run recovery has run (it cancels the Run
// questions a restart left), the dispatcher delivers the wakes owed at boot
// and every one owed since. Nothing awaits a delivery.
void Promise.all([agentRunRecoveryPromise.catch(() => undefined), listeningPromise])
  .then(() => { wakeDispatcher.open(bootAt); botWork.boot(); });
// Cross-machine writes (P1): what another machine asked of this one and a restart left half
// done goes on from the step it reached; this machine pulls the replies to what it asked of others.
if (process.env.MICHI_CLOUD !== '1') {
  void Promise.all([agentRunRecoveryPromise.catch(() => undefined), listeningPromise]).then(() => resumePeerWrites());
  startPeerReplyPoller((id) => wakeDispatcher.schedule(id));
}

async function warmConfiguredRuntime(): Promise<void> {
  if (remoteAccessEnabled()) {
    const selected = await findRemoteRuntimeDefault(listRuntimes(), getAgentConfig().runtime);
    if (!selected) {
      log.info('boot', 'remote machine ready; no configured runtime to warm');
      return;
    }
    if (selected.id !== getAgentConfig().runtime) updateAgentConfig({ runtime: selected.id });
  }
  if (!shouldBootWarm(defaultCwd)) {
    log.info('boot', 'warm skipped', { defaultCwd, reason: 'filesystem_root' });
    startupMark('chat_warm_skipped', { defaultCwd, reason: 'filesystem_root' });
    return;
  }
  const cfg = getAgentConfig();
  const runtime = getRuntime(cfg.runtime);
  if (!runtime?.capabilities.warmSessions) return;
  await runtime.warm(defaultCwd, { model: resolveModel(cfg.runtime) });
}

// Fire warm BEFORE app.listen so the active runtime spawn overlaps express
// setup, route mounting, and (in cloud mode) auth middleware
// initialization. Must remain after setProviderEnvBindings (above)
// because Pi/Claude warm hooks read provider env.
const tWarm = Date.now();
startupMark('chat_warm_start');
const warmPromise = Promise.all([warmConfiguredRuntime(), agentRunRecoveryPromise])
  .then(() => {
    log.info('boot', 'warm complete', { durMs: Date.now() - tWarm });
    startupMark('chat_warm_done', { durMs: Date.now() - tWarm });
    markReady();
  })
  .catch((err: Error) => {
    log.warn('boot', 'warm failed (will retry on first request)', { err: err.message });
    startupMark('chat_warm_failed', { durMs: Date.now() - tWarm, error: err.message });
    markFailed(err);
  });
// Suppress unhandled-rejection: state is captured via markFailed.
warmPromise.catch(() => {});

// Dynamic catalogs use stale-while-revalidate: runtime constructors load the
// previous disk snapshot synchronously, while this refresh asks each CLI for
// the current catalog. It starts each CLI (some with a blocking version check),
// so it waits for the first window; a picker opened before then reads the snapshot.
afterFirstWindow(() => refreshRuntimeModelsInBackground(listRuntimes().filter(runtime => runtime.id === getAgentConfig().runtime), (runtimeId, err) => {
  log.warn('boot', 'runtime model refresh failed; using cached catalog', {
    runtimeId,
    err: err.message,
  });
}));

// Session auth supports isolated cloud hosting and explicitly selected local
// single-account access. Desktop/dev keep their origin-protected local mode:
// no session middleware and no /api/auth/* handler; origin and host guards
// keep other web pages out (services/localOrigins.ts).

if (REQUIRE_AUTH) {
  app.use(createAuthCors(authModeOrigins()));

  // Better-Auth handler must be mounted BEFORE express.json() — its
  // internal node-handler reads the raw request stream itself, and a
  // pre-parsed body breaks the OAuth callback's form post.
  // Routes covered: /api/auth/sign-in/social, /sign-out, /get-session,
  // /callback/google, etc.
  //
  // Per-host dispatch: getAuthForHost(req.headers.host) returns the Auth
  // instance whose baseURL matches the incoming origin. This lets the
  // same service serve multiple domains (e.g. a custom domain plus the
  // Railway-default fallback) where OAuth callbacks must round-trip back
  // to the originating host. Each instance owns its own cookies, so
  // sessions don't leak across origins; users are still unified at the
  // DB layer.
  //
  // We rebuild the toNodeHandler wrapper per request rather than caching
  // it — toNodeHandler is cheap, and caching one per host doesn't save
  // anything because the Auth instance itself is already cached.
  //
  // Auth event recording: after the auth handler responds we inspect the
  // URL path + status to emit an audit record. We use res.on('finish')
  // to observe the final status code without interfering with the stream.
  app.all('/api/auth/*splat', (req, res) => {
    const inst = getAuthForHost(req.headers.host);
    const ip = ((req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim()) ?? req.ip ?? null;
    const ua = (req.headers['user-agent'] as string | undefined) ?? null;
    res.on('finish', () => {
      const status = res.statusCode;
      const urlPath = req.path; // e.g. /api/auth/sign-in/social
      // Derive actor: better-auth attaches user after sign-in; may be null for failures
      const actor = req.user ? { id: req.user.id, email: req.user.email } : null;
      if (req.method === 'POST' && urlPath.includes('/sign-in/')) {
        if (status < 400) {
          recordAudit({ action: 'auth.sign_in.success', actor, ip, ua });
        } else {
          recordAudit({ action: 'auth.sign_in.failure', actor: null, ip, ua });
        }
      } else if (req.method === 'POST' && urlPath.includes('/sign-out') && status < 400) {
        recordAudit({ action: 'auth.sign_out', actor, ip, ua });
      } else if (urlPath.includes('/callback/') && status < 400) {
        // OAuth callback completes the sign-in; also record sign_up for new users.
        // We can't distinguish new vs returning here without a DB lookup — omit
        // duplicate sign_in.success (the /sign-in route already recorded it).
        // Record sign_up via a session check post-callback if user createdAt is recent.
        try {
          getAuthForHost(req.headers.host).api.getSession({ headers: fromNodeHeaders(req.headers) })
            .then((session: any) => {
              if (session?.user) {
                const createdTs = session.user.createdAt
                  ? new Date(session.user.createdAt).getTime()
                  : 0;
                if (Date.now() - createdTs < 30_000) {
                  // Created within the last 30 s — this is a sign_up
                  recordAudit({
                    action: 'auth.sign_up',
                    actor: { id: session.user.id, email: session.user.email },
                    ip,
                    ua,
                  });
                }
              }
            })
            .catch(() => { /* best-effort */ });
        } catch { /* best-effort */ }
      }
    });
    return toNodeHandler(inst)(req, res);
  });
} else {
  // Desktop/dev: the API has no user sessions, so the origin and host decide
  // which pages may use it. One rule (services/localOrigins.ts) serves CORS,
  // this guard stack and the /api guard below: Michi's own UI (same origin),
  // the dev renderers (MICHI_DEV_RENDERER, MICHI_RENDERER_URL) and configured
  // origins (MICHI_CORS_ORIGINS, MICHI_LOCAL_CONTROL_ORIGINS). Other sites get
  // no CORS headers, and any request they send is refused before a route runs
  // (CORS alone would still run a simple POST's handler). A wildcard here
  // would let any web page read this API while Michi is running — and with
  // the background service, Michi is always running. Without remote access's
  // token, a DNS name that is not loopback or listed is DNS rebinding.
  installLocalAccessGuards(app, { remoteAccess: remoteAccessEnabled() });
  log.info('auth', 'MICHI_REQUIRE_AUTH not set — auth middleware disabled');
}

app.use(express.json({ limit: JSON_BODY_LIMIT_BYTES }));

// A server explicitly launched for remote control is protected by a shared
// bearer token. Desktop/dev remain unchanged unless MICHI_REMOTE_ACCESS=1.
// Page preview links (loopback, one page, reads only) come first: they open
// with their own ticket and mark the reads the token check lets through.
if (!REQUIRE_AUTH) app.use('/api', createPagePreviewMiddleware());
app.use('/api', createRemoteAccessMiddleware());

if (!REQUIRE_AUTH) {
  // Behind installLocalAccessGuards and with the same origin and host rules,
  // also reject cross-site browser requests that carry no Origin before any
  // /api route runs. Token-authenticated remote requests are exempt.
  app.use('/api', createLocalOriginGuard({ loopbackListener: isLoopbackListenHost(resolveListenHost()) }));
}

if (REQUIRE_AUTH) {
  // Every protected /api/* path needs a valid session. The shared gate attaches
  // req.authUser and req.session; only cloud mode also sets req.user as the data
  // owner. Authenticated desktop requests retain the local data identity.
  //
  // IMPORTANT: when this middleware is mounted under app.use('/api', ...),
  // Express strips the '/api' prefix from req.path inside the handler,
  // so match against the post-strip path: '/health' and '/auth/...'.
  app.use('/api', createSessionAccessMiddleware(accessPolicy,
    req => getAuthForHost(req.headers.host).api.getSession({ headers: fromNodeHeaders(req.headers) }),
    err => log.warn('auth', 'getSession failed', { err: (err as Error).message }),
  ));
}

// Single-line access log per request — first signal that the frontend
// actually reached the backend, and useful when chasing 4xx/5xx in the
// field. SSE routes log just the request kickoff (status fires after
// `res.end()` regardless).
// MCP slot and group ids in a path are capabilities: log only their first 4 hex chars.
const redactCapabilityIds = (path: string) =>
  path.replace(/(?<=\/)[0-9a-f]{32}(?=\/|$)/g, (id) => `${id.slice(0, 4)}…`);
app.use((req, res, next) => {
  const requestId = nextPerformanceContext();
  observeAccess(req, res, requestId, (line) => log[line.level]('http', `${req.method} ${redactCapabilityIds(req.path)}`, line.meta));
  withPerformanceContext(requestId, next);
});

app.get('/api/health', (req, res) => {
  res.status(200).json({
    status: 'healthy',
    service: 'michi-backend',
    connectionProtocol: 1,
    build: publicBuildInfo(runningBuild),
    serverId: remoteServerId(),
    // Lets the desktop app tell its background service apart from a forked
    // child and restart the service after an app update.
    serviceMode: SERVICE_MODE,
    serviceBuild: SERVICE_MODE ? process.env.MICHI_SERVICE_BUILD ?? null : null,
    ...auditLogHealth(),
  } satisfies MichiBackendHealth);
});

// Auth-config probe — frontend hits this on boot to decide whether to
// gate the UI behind a sign-in flow. Public (no session required) so the
// landing page can render before the user has a cookie.
app.get('/api/auth-config', (_req, res) => {
  res.json({ requireAuth: REQUIRE_AUTH });
});

// Diagnostics — exposes log paths so the user can find logs without
// guessing. Frontend's settings/help can show these and a "Open log
// folder" button (Electron preload bridges shell.showItemInFolder).
app.get('/api/diagnostics', (_req, res) => {
  res.json({
    unknownNativeEvents: unknownNativeEventCounts(),
    logDir: log.logDir(),
    backendLog: log.backendLogPath(),
    kiroCliLog: log.kiroCliLogPath(),
    pid: process.pid,
    nodeVersion: process.version,
  });
});

// Boot readiness probe — frontend polls this on cold-start instead of
// paying the exponential backoff on /agent/status. Public (no session
// required) so the landing page can render before sign-in. The handler
// MUST NOT call into AgentRuntime methods — it reads only the
// readyState module variable so it stays sub-millisecond regardless
// of how slow warm() is taking.
app.get('/api/ready', (_req, res) => {
  res.json(getWarmStatus());
});

const mcpRouter = express.Router();
const streamTransport = createStreamTransport();
app.use('/api', streamTransport.router);
mountMcp(mcpRouter, mcpRegistry);
app.use('/api', mcpRouter);

const customAgentsControl = {
  isEnabled: () => customAgentsFeature.isEnabled(),
};
app.use('/api', setupAgentRoutes({ catalogCache: runtimeModelCache, customAgents: customAgentsControl }));
app.use('/api', setupCustomAgentRoutes({
  service: agentRunAssembly.definitionService,
  isEnabled: customAgentsControl.isEnabled,
}));
app.use('/api', setupAgentRunRoutes({
  service: agentRunAssembly.routeService,
  sse: agentRunAssembly.sse,
  actions: agentRunAssembly.actions,
  isEnabled: customAgentsControl.isEnabled,
}));
app.use('/api', setupDelegationPolicyRoutes({ isEnabled: customAgentsControl.isEnabled, uiOnlyWrites: () => scriptWorkflowsFeature.isEnabled() }));
// Workflow templates and their trust (Settings › Experimental › Workflows); trust and saves only from the UI.
app.use('/api', setupWorkflowScriptRoutes({ isEnabled: () => scriptWorkflowsFeature.allowsRun({ source: null, usesAgentSteps: false }), runs: scriptWorkflows }));
// Workflow runs are independent of custom agents: any Claude/Kiro chat can
// launch one.
// Runs a previous process left open lost their runtime with it. Michi's own
// stay open until settleDeferred, which multiModel.start() calls with the
// runs it re-attaches.
workflowRunHub.recover();
// Script runs re-attach first, so no settleDeferred below closes them.
scriptWorkflows.resumeAtBoot();
// The kill switch keeps none: they close as before, and start() still
// re-attaches a proposed plan over its row.
if (!multiModelToolsEnabled()) workflowRunHub.settleDeferred(new Set());
// Multi-model runs re-attach (proposed) or settle (running); workflow plans a run left open end.
multiModel.start();
// The owner's running-work list (background feed): its open runs are the
// hub's live ones from here on, as recovery has closed the stored others.
connectRunningWorkIndex(runningWorkIndex, {
  registry: backgroundSubagentRegistry, tasks: backgroundTaskRegistry, hub: workflowRunHub, structure: structureEvents,
});
// Workflow presets become templates in the personal directory, once each, now that workflow plans are retired.
try {
  const presets = convertWorkflowPresets();
  if (presets.converted.length > 0 || presets.skipped.length > 0) log.info('boot', 'workflow presets converted to workflow templates', { ...presets });
} catch (error) {
  log.warn('boot', 'workflow presets not converted', { error: error instanceof Error ? error.message : String(error) });
}
app.use('/api', setupWorkflowRunRoutes({
  hub: workflowRunHub, backgroundSubagents: backgroundSubagentRegistry, backgroundTasks: backgroundTaskRegistry,
  waitAction: (ownerUserId, runId, action, nodeId) => scriptWorkflows.waitAction(ownerUserId, runId, action, nodeId),
}));
app.use('/api', setupBackgroundTaskRoutes({ registry: backgroundTaskRegistry }));
app.use('/api', setupMultiModelRunRoutes({ orchestrator: multiModel, hub: workflowRunHub }));
// The unified run headers of a workspace (read-only, services/runs/): GET /runs/subscribe.
app.use('/api', setupRunsFeedRoutes({ workspaces: workflowRunHub }));
app.use('/api', setupWorkflowScriptRunRoutes({ service: scriptWorkflows }));
const mobileAccessChoice = path.join(getMichiDataDir(), 'mobile-access.json');
const mobileAccess = createMobileAccess({
  target: () => {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Michi is not listening yet');
    const base = selfLoopbackBase(address.address, address.port);
    if (!base) throw new Error('Phone access needs Michi to listen on loopback or on every interface.');
    return base;
  },
  token: () => remoteAccessEnabled() ? remoteAccessToken() : null,
  unavailableReason: () => REQUIRE_AUTH || process.env.MICHI_CLOUD === '1'
    ? 'Mobile tunnels are available on personal Michi backends.'
    : !selfLoopbackBase(boundListenAddress ?? resolveListenHost(), Number(port))
      ? 'Phone access needs Michi to listen on loopback or on every interface.'
    : !servingFrontend
      ? 'Build the web UI with npm run build, then restart this backend before turning on phone access.' : null,
});
// Terminals for windows without Electron's PTY: phones, browsers and the
// desktop's remote workspaces. Electron's local terminals stay on IPC.
const ptyModule = loadNodePty();
if ('error' in ptyModule) log.info('boot', 'terminals unavailable: node-pty did not load', { error: ptyModule.error });
const terminalHost = new TerminalHost({
  spawn: 'spawn' in ptyModule ? ptyModule.spawn : null,
  unsupportedReason: `Terminals need node-pty, which did not build on this machine. Install Python 3.8 or newer, run npm run remote:install in ${path.resolve(__dirname, '../..')}, then restart Michi.`,
});
const commandRunHost = new CommandRunHost();
const phoneTerminalChoice = path.join(getMichiDataDir(), 'phone-terminal.json');
let phoneTerminalEnabled = readPhoneTerminalChoice(phoneTerminalChoice);
const phoneTerminal = {
  enabled: () => phoneTerminalEnabled,
  set(enabled: boolean) {
    savePhoneTerminalChoice(phoneTerminalChoice, enabled);
    phoneTerminalEnabled = enabled;
    if (!enabled) {
      terminalHost.disconnectPhones();
      commandRunHost.disconnectPhones();
    }
  },
};
app.use('/api', setupDictationRoutes());
app.use('/api', setupTerminalRoutes(terminalHost, {
  hosted: REQUIRE_AUTH || process.env.MICHI_CLOUD === '1',
  phoneAllowed: phoneTerminal.enabled,
}));
app.use('/api', setupCommandRunRoutes(commandRunHost, {
  hosted: REQUIRE_AUTH || process.env.MICHI_CLOUD === '1',
  phoneAllowed: phoneTerminal.enabled,
}));
// The choice belongs to this personal backend, including the desktop host.
app.use('/api', setupMobileAccessRoutes(mobileAccess, {
  remember: (enabled, provider) => {
    try { saveMobileAccessChoice(mobileAccessChoice, enabled, provider); }
    catch (error) { log.warn('http', 'could not save phone access choice', { error: (error as Error).message }); }
  },
  terminal: phoneTerminal,
}));
// Settings › Runtime & model › ACP Registry (routes/acpRegistry.ts).
app.use('/api', setupAcpRegistryRoutes(acpRegistry));
// Settings → Update: a remote backend replaces itself with the latest main branch.
// Elsewhere the status explains why it cannot, and nothing runs.
app.use('/api', setupSelfUpdateRoutes(new SelfUpdater({
  repoRoot: path.resolve(__dirname, '../..'),
  dataDir: getMichiDataDir(),
  current: publicBuildInfo(runningBuild),
  remoteAccess: remoteAccessEnabled() && !REQUIRE_AUTH && process.env.MICHI_CLOUD !== '1',
})));
// Settings › Machines › Sync settings: the backend that holds a connection carries the shared prefs (docs/features/settings-sync.md).
const settingsSyncer = !remoteAccessEnabled() && process.env.MICHI_CLOUD !== '1' ? new SettingsSyncer() : undefined;
// The desktop gateway holds the connections, so it alone reads and reminds for every machine; cloud has no Auth of the user's.
app.use('/api', setupSettingsSyncRoutes());
// Saved credentials belong to the desktop gateway, not execution backends.
if (!remoteAccessEnabled()) {
  app.use('/api', setupBackendConnectionRoutes({ settingsSyncer }));
} else if (process.env.MICHI_CLOUD !== '1') {
  // The desktop that connects to this remote browses its folders through the
  // tunnel. Requests reaching it already passed the bearer-token middleware.
  app.use('/api', setupHostDirectoryRoutes());
}
if (REQUIRE_AUTH) {
  // Admin routes — gated by MICHI_ADMIN_EMAILS env var (requireAdmin).
  // requireSession is already applied globally above for all /api/* paths
  // not in SESSION_PUBLIC_PATHS, so the login principal is populated here.
  app.use('/api/admin', setupAdminRoutes({ agentRunLifecycle }));
}
app.use('/api', setupUploadsRoutes());
app.use('/api', setupFilesRoutes());
app.use('/api', setupArtifactRoutes());
app.use('/api', setupDiffRoutes());
app.use('/api', setupReviewRoutes({ service: () => reviewService }));
app.use('/api', setupMichiRoutes(chatManager));
app.use('/api', setupDigestRoutes(chatManager));
const claudeSubagentDefaults = claudeSubagentDefaultsTracker();
const claudeCodeModeSetting = claudeCodeModeTracker();
// What the backend acts on itself after prefs change: after PUT /prefs, and after prefs merged from another machine (prefsApply.ts).
// Michi's reads of a change (services/review/read/); automatic reads only on this computer, off until Settings turns them on.
const reviewReads = bootReviewReads({ automatic: process.env.MICHI_CLOUD !== '1' });
reviewReads.applyPrefs(readPrefs());
const onPrefsWritten = async () => {
  const prefs = readPrefs();
  reviewReads.applyPrefs(prefs);
  if (customAgentsFeature.apply(prefs)) {
    await agentRunAssembly!.featureSwitched();
    // Agent Run wakes parked while Agent Runs were off are delivered now.
    if (customAgentsFeature.isEnabled()) {
      wakeDispatcher.resumeKind('run_end');
      wakeDispatcher.resumeKind('run_question');
    }
  }
  if (scriptWorkflowsFeature.apply(prefs)) scriptWorkflows.featureSwitched();
  // Bot wakes parked while Bots was off are delivered now.
  if (botModeFeature.apply(prefs) && botModeFeature.isEnabled()) { wakeDispatcher.resumeKind('bot'); sweepWork(); }
  reconcileRuntimeWithRegistered(listRuntimes().map((r) => r.id));
  // A process reads Settings › Claude subagent defaults and Code Mode when it starts, and its prompt has the steps rule or not:
  // new chats must not take a warm one started before.
  const claudeSpawnChanged = claudeSubagentDefaults.changed(prefs);
  const stepsChanged = stepsFeature.apply(prefs);
  if (claudeCodeModeSetting.changed(prefs) || claudeSpawnChanged || stepsChanged) for (const runtime of listRuntimes()) runtime.refreshWarmSessions?.();
};
setPrefsWrittenHandler(onPrefsWritten);
app.use('/api', setupPersistenceRoutes({ onPrefsWritten }));
app.use('/api', setupThreadTitleRoutes());
app.use('/api', setupProfileBundleRoutes({ onPrefsWritten }));
app.use('/api', setupAttentionRoutes(attentionService, {
  // The tray refreshes on the desktop feed (DESIGN-v2 §5.1): Electron main subscribes to nothing else.
  // The sleep blocker follows work_activity: the state now on connect, then each change.
  desktopFrames: (write) => {
    const stopCompanion = companionEvents.subscribe({ changed: (event) => write(encodeCompanionChangedEvent(event)) });
    write(encodeWorkActivityEvent(workActivity.busy()));
    const stopWork = workActivity.subscribe((busy) => write(encodeWorkActivityEvent(busy)));
    return () => { stopCompanion(); stopWork(); };
  },
}));
app.use('/api', setupInterruptedTurnRoutes());
// A failed turn's waiting continuation, for its failed line (Don't resume withdraws it).
app.use('/api', setupAutoContinueRoutes(autoContinue));
configurePaneInspectionEventBus(agentRunAssembly.enabled ? agentRunAssembly.coordinator.events : undefined);
app.use('/api', setupPaneInspectionRoutes());
app.use('/api', setupConversationUpdatesRoutes());
// Another machine's Michi reads threads here through its saved connection (docs/features/cross-machine-collaboration.md).
if (process.env.MICHI_CLOUD !== '1') app.use('/api', setupPeerRoutes());
app.use('/api', setupPagesRoutes());
app.use('/api', setupBotWorkRoutes(workSpeech));
watchWorkNow(chatHub);
app.use('/api', setupSpacesHomeRoutes({ liveWait: (nodeId) => chatHubLiveWait(chatHub, nodeId) }));
app.use('/api', setupHomeCardsRoutes());
app.use('/api', setupReviewReadRoutes({ service: () => reviewReads.service }));
app.use('/api', setupPageHelperRoutes());
app.use('/api', setupPageComponentRoutes());
app.use('/api', setupAnswerUiSandboxRoutes());
app.use('/api', setupBlockSubmissionRoutes());
configureProgressCardLiveTurns((nodeId) => chatHubLiveTurn(chatHub, nodeId));
configureHomeLiveWait((nodeId) => chatHubLiveWait(chatHub, nodeId));
// Opening Spaces no longer starts a first run that Get started's Start is to start (D17); cloud has no card.
app.use('/api', setupSpacesHomeRunRoutes({ scheduler: scheduledJobScheduler,
  ...(process.env.MICHI_CLOUD === '1' ? {} : { visitMayStart: spacesVisitMayStartFirstRun }) }));
// Before the local-only /meta-agent routes: a remote connection's Update reaches its own Meta agent.
app.use('/api', setupMetaAgentRunNowRoutes({ scheduler: scheduledJobScheduler }));
app.use('/api', setupPageMaintenanceRoutes({ scheduler: scheduledJobScheduler }));
app.use('/api', setupBackupRoutes());
app.use('/api', setupSearchRoutes());
app.use('/api', setupVersionRoutes());
// Assistant and Meta agent controls belong to this backend's owner,
// including authenticated remote access. Cloud owners remain isolated.
if (process.env.MICHI_CLOUD !== '1') {
  app.use('/api', setupAssistantRoutes());
  app.use('/api', setupMetaAgentRoutes());
  app.use('/api', setupMetaAgentOverviewRoutes({ scheduler: scheduledJobScheduler }));
  // The review tray and its Send, for its owner's window only.
  app.use('/api', setupReviewDraftRoutes({ send: () => reviewSend }));
  // The Companion's storage and streams. The running engine's service once it
  // started (startCompanionEngine, after the listener and the scheduler);
  // until then, or when it does not run here, the no-op one stands in. Only
  // the scheduler lease holder runs the Companion (DESIGN R2.14).
  const idleCompanionService = createNoopCompanionService({
    conversationBusy: (nodeId) => chatHub.isActive(nodeId) || chatHub.isOwnerTurnActive(nodeId) || chatHub.hasPendingSelfTurn(nodeId),
    holdsSchedulerLease: () => scheduledJobScheduler?.status().active === true,
  });
  // An applied conversation.start card starts its conversation as the Meta agent's start_conversation does.
  setCompanionCardDeps({ startConversation: startCompanionDelegation });
  setCompanionItemWorkDeps({ startConversation: startCompanionItemConversation });
  app.use('/api', createCompanionRouter({
    service: (): CompanionService => {
      const service = companion?.service ?? idleCompanionService;
      // Every beacon also tells automatic memory whether the panel still shows V (companionPanel); leaving it wakes extraction.
      return { ...service, onPresence: (input) => {
        const update = companionPanel.update(input, Date.now());
        if (update.leftPanel) wakeMemoryExtraction();
        // Michi's posts are seen once its panel has focus.
        if (update.enteredPanel) attentionService.presenceChanged(LOCAL_AGENT_OWNER_ID);
        return service.onPresence(input);
      } };
    },
    // The tray's "<name> is waiting for you": V's running turn asks for an approval or an answer.
    conversationWaiting: (nodeId) => chatHub.getPendingPermission(nodeId) !== null || chatHub.getPendingUserInput(nodeId) !== null,
    resumed: scheduledJobScheduler ? () => retryStoppedMaintenance({ scheduler: scheduledJobScheduler, ownerUserId: LOCAL_AGENT_OWNER_ID }) : undefined,
    // Local only, like this router: the session lookup checks no owner here.
    turnedOff: (nodeId) => stopConversationTurn(nodeId, null),
    // Get started's Start begins the Pages first run (D17), as opening Spaces did.
    ...(scheduledJobScheduler ? { startFirstRun: () => { startSpacesFirstRun(scheduledJobScheduler, LOCAL_AGENT_OWNER_ID); } } : {}),
    // Settings' sentence for a CR rule: the running Companion's tool pool and background model.
  }));
  // Michi's Needs you, posts and finished delegations are attention records in its own workspace (DESIGN P4).
  setCompanionAttention({
    propose: (proposal) => {
      const workspaceId = findAssistantWorkspace()?.id;
      if (workspaceId) attentionService.proposeAgent(proposal, workspaceId, LOCAL_AGENT_OWNER_ID);
      else proposal.onDecision?.(false);
    },
    active: (prefix) => attentionService.activeAgentRecords(prefix),
    resolve: (key) => attentionService.resolveAgent(key),
  });
  // A record decided while no desktop notifier has been connected for 30 s wakes the quit app (DESIGN-v2 §5.1).
  attentionService.configureDesktopWake({ launcher: appLauncher });
  stopConversationWaiting = watchConversationWaiting({ hub: chatHub, pollWaits: () => {
    if (scheduledJobScheduler && !scheduledJobScheduler.status().active) return; // Another Michi process runs the Companion.
    companion?.service.pollSoon?.(['michi']);
  } });
  stopScheduledJobItems = watchScheduledJobItems({ hub: chatHub, pollSoon: () => {
    if (scheduledJobScheduler && !scheduledJobScheduler.status().active) return; // Another Michi process runs the Companion.
    companion?.service.pollSoon?.(['michi']);
  } });
}
app.use('/api', setupScheduledJobRoutes({ scheduler: scheduledJobScheduler }));
app.use('/api', setupMemoryRoutes());
app.use('/api', setupSkillRoutes());
app.use('/api', setupMemoryExtractionRoutes({ scheduler: scheduledJobScheduler }));

const frontendBuild = path.join(__dirname, '../../frontend/build');
const indexHtml = path.join(frontendBuild, 'index.html');

const servingFrontend = fs.existsSync(indexHtml);
if (servingFrontend) {
  setupSpaFallback(app, frontendBuild);
}

app.use((err: Error, req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (res.headersSent) { next(err); return; }
  const configError = jsonConfigErrorResponse(err);
  if (configError) {
    log.error('http', 'configuration request failed', { path: req.path, code: configError.body.code, err: err.message });
    res.status(configError.status).json(configError.body);
    return;
  }
  log.error('http', 'unhandled error', { path: req.path, err: err.message, stack: err.stack });
  res.status(500).json({ error: 'Something broke!' });
});

const listenHost = resolveListenHost();
startupMark('express_listen_start', { port: Number(port), host: listenHost });
const server = app.listen(Number(port), listenHost, (error?: Error) => {
  if (error) {
    // Express 5 hands bind errors (e.g. EADDRINUSE) to this callback instead
    // of throwing. Without a listener the process would keep its runtimes
    // running while every request goes to whoever holds the port, so exit.
    const code = (error as NodeJS.ErrnoException).code;
    log.error('boot', 'listen failed; exiting', {
      port: Number(port),
      host: listenHost,
      code,
      err: code === 'EADDRINUSE' ? `port ${port} is already in use on ${listenHost}` : error.message,
    });
    void gracefulShutdown().finally(() => process.exit(1));
    setTimeout(() => process.exit(1), 5000).unref();
    return;
  }
  log.info('boot', 'listening', { port: Number(port), host: listenHost });
  markListening();
  // Runtimes are registered and sessions resume (Michi's tools need this port): carry on what the restart cut short.
  autoContinue.recoverRestartedTurns(bootAt);
  // And what waits for a usage limit's reset or a throttle's backoff keeps its time.
  autoContinue.recoverPlannedTurns(bootAt);
  const bound = server.address();
  if (bound && typeof bound !== 'string') boundListenAddress = bound.address;
  const selfBase = bound && typeof bound !== 'string' ? selfLoopbackBase(bound.address, bound.port) : null;
  if (!selfBase) {
    log.warn('boot', 'not listening on loopback: agents get no Michi tools, and phone access and page previews are off', { host: listenHost });
  }
  // Preview links point at this backend over loopback; the page view itself
  // is the built UI here, or the dev renderer under `npm run dev`.
  const devRenderer = process.env.MICHI_RENDERER_URL?.trim()
    || (process.env.MICHI_DEV_RENDERER === '1' ? 'http://localhost:3001' : '');
  configurePagePreview(REQUIRE_AUTH || process.env.MICHI_CLOUD === '1' || !selfBase
    || (!servingFrontend && !devRenderer)
    ? null
    : { apiBase: selfBase, renderer: servingFrontend ? '' : devRenderer });
  settingsSyncer?.start();
  if (process.env.MICHI_MOBILE_ACCESS === '1' || readMobileAccessChoice(mobileAccessChoice, defaultMobileAccessProvider())) void mobileAccess.start().catch(error => log.warn('boot', 'mobile access start failed', { error: (error as Error).message }));
  startupMark('express_listen_ready', { port: Number(port) });
  printEnvInfo(Number(port));
  if (selfBase) {
    assistantResidentReady = true;
    runIdleSessionPass();
  }

  // Auth schema migration — idempotent, runs only when MICHI_REQUIRE_AUTH
  // is set so dev/Electron mode never touches auth.sqlite. Fire-and-forget
  // because the very first /api/auth/* request will fail until tables
  // exist anyway, and we don't want migration errors to block listening.
  if (REQUIRE_AUTH) {
    const tMig = Date.now();
    runAuthMigrations().then(() => {
      log.info('auth', 'migrations applied', { durMs: Date.now() - tMig });
    }).catch((err) => {
      log.error('auth', 'migrations failed', { err: (err as Error).message });
    });
  }
});

streamTransport.attach(server);

let shuttingDown = false;
const gracefulShutdown = async (): Promise<void> => {
  if (shuttingDown) return;
  shuttingDown = true;
  stopEventLoopDiagnostics();
  log.info('boot', 'shutting down');
  // Before anything closes: a settings exchange must not apply prefs during shutdown.
  settingsSyncer?.stop();
  // First, so no poll or hidden turn starts any more; its MCP connections
  // close alongside the rest, and its last writes land before the DB closes.
  const companionStopped = companion?.stop().catch((error) => {
    log.warn('boot', 'companion stop failed', { err: error instanceof Error ? error.message : String(error) });
  });
  stopConversationWaiting?.();
  stopConversationWaiting = null;
  stopScheduledJobItems?.();
  stopScheduledJobItems = null;
  setCompanionAttention(null);
  stopWorkflowStarts();
  chatHub.prepareForShutdown();
  // Pending wakes stay pending for the next boot; no retry starts any more.
  botWork.close();
  wakeDispatcher.stop();
  // Decides pending notifications while the database is open; ignores teardown.
  attentionService.stop();
  streamTransport.close();
  clearInterval(agentRunCleanupTimer);
  clearInterval(nativeStorageSweepTimer);
  clearInterval(idleSessionTimer);
  clearInterval(worktreeCleanupTimer);
  await agentRunCleanupPass;
  // Stops after the worktree it is on (stopped: chatHub is shutting down).
  await worktreeCleanupPass;
  await idleSessionPass;
  // Record in-flight scheduled runs as interrupted while the DB is open. stop() marks the
  // scheduler stopped before it waits for its tick; closing the readers then ends a tick
  // waiting on a background read, and the scheduler starts nothing more.
  const schedulerStopped = scheduledJobScheduler?.stop().catch(() => {});
  await Promise.all([maintenanceReads.close(), companionReads.close()]);
  await schedulerStopped;
  scheduledJobExecutor?.dispose();
  await agentRunAssembly?.shutdown();
  sessionRegistry.clearAllSessions();
  // runtime.shutdown() disposes each session, which SIGTERM/SIGKILLs the
  // underlying claude/kiro child. Skipping this orphans those children: they
  // keep POSTing to /api/mcp/:slotId on the old port and the next backend
  // instance 404s them ("unknown mcp slot").
  await Promise.allSettled(listRuntimes().map((runtime) => runtime.shutdown()));
  await mobileAccess.stop();
  terminalHost.dispose();
  commandRunHost.dispose();
  sshTunnelManager.shutdown();
  closeAllArtifactWatchers();
  await scriptWorkflows.close();
  stopRunLedgerShadow();
  stopWorkActivity();
  await workflowWaits.close();
  reviewReads.stop();
  // Coalesced workflow snapshots would otherwise lose their last revisions.
  workflowRunHub.flush();
  await stopMetaAgentMetrics();
  stopSearchReader();
  await companionStopped;
  stopTurnMemory();
  stopTurnChanges();
  await Promise.allSettled(pendingTurnMemory);
  await Promise.allSettled(pendingTurnChanges);
  closeDb();
  closeAuditDb();
  await shutdownDbWorker();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    // server.close() only stops accepting new connections; it then WAITS for
    // every in-flight connection to drain. An ACP subprocess (kiro-cli) holds a
    // persistent keep-alive connection to /api/mcp/:slotId that never closes on
    // its own, so close() would hang indefinitely (its callback never fires) —
    // which is exactly what left orphaned backend + kiro-cli processes holding
    // the port on every dev restart. Force those sockets shut so close()
    // completes. runtime.shutdown() above has already signalled the children.
    server.closeAllConnections();
  });
};

// SIGINT/SIGTERM → terminate (Ctrl-C, container stop, Railway redeploy).
const shutdownAndExit = () => {
  void gracefulShutdown().finally(() => {
    log.info('boot', 'server closed; exiting');
    process.exit(0);
  });
  // Watchdog: never hang forever on a stuck server.close() or child.
  setTimeout(() => process.exit(1), 5000).unref();
};
process.on('SIGINT', shutdownAndExit);
process.on('SIGTERM', shutdownAndExit);
// The desktop app's crash closes the IPC channel it forked us with and sends no signal.
shutdownWhenParentDisconnects(shutdownAndExit, () => shuttingDown);
// After the listeners above, so a signal that arrived during startup reaches them.
releaseStartupSignals();

// SIGUSR2 → nodemon's dev-restart signal. Node's default action for an
// unhandled SIGUSR2 is to terminate immediately, which orphaned the claude
// children on every code save. Clean up first, then re-raise SIGUSR2 so
// nodemon performs the actual restart. `once` so the re-raised signal falls
// through to the default action instead of looping back into this handler.
if (process.platform !== 'win32') {
  process.once('SIGUSR2', () => {
    void gracefulShutdown().finally(() => {
      process.kill(process.pid, 'SIGUSR2');
    });
    setTimeout(() => process.exit(1), 5000).unref();
  });
}
