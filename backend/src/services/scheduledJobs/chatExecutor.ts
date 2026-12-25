import { getAssistantMessage } from '../repository/messages';
import { storedFinalAnswerText } from 'michi-shared';
import { randomUUID } from 'node:crypto';
import { bindConversationBatch } from './conversationBatch';
import { CHAT_STREAM_EVENTS, isSystemWorkspaceSettings } from 'michi-shared';
import type { BackgroundSubscriber, StartedRequestedSelfTurn, StartRequestedSelfTurnArgs } from '../../agents/chatHub';
import type { AgentReasoning, AgentRuntime, AgentSession } from '../../agents/types';
import { getRuntime } from '../../agents/registry';
import { startUnderRestoreLock } from '../../agents/requestedTurnStart';
import { getAgentConfig, resolveRuntimeProfile } from '../agentConfig';
import { LOCAL_AGENT_OWNER_ID } from '../agentOwner';
import { log } from '../logger';
import { writeNodePermissionMode } from '../chatPermissions';
import { joinBot } from '../bots/registry/settings';
import { answerSessionPermission, skipSessionUserInput, type ChatInteractionAnswers } from '../chatPermissionAnswers';
import { writeNodeServiceTier } from '../chatServiceTier';
import { chatNodeUnavailable } from '../chatTarget';
import { acquireSessionRestoreLock } from '../nativeResume';
import { getDb, runInTransaction } from '../db';
import { getNode, getWorkspace, markNodeMaintenanceJob, type WorkspaceRow } from '../dbRepository';
import { ensureDurableGraphNode } from '../graphCommands';
import { stripSentinelsStreamingSafe } from '../messageSerialization';
import { resolveNewThreadProfile } from '../threadProfile';
import { recordStructureChange } from '../structureEvents';
import type { ScheduledJobRecord, ScheduledJobRunRecord } from './repository';
import { carryOverPrompt, threadNeedsRotation } from './scheduledOnly';
import { runModeFields } from './validation';
import type {
  ScheduledJobExecutor,
  ScheduledRunHandle,
  ScheduledRunHooks,
  ScheduledRunOutcome,
} from './scheduler';

/** The slice of ChatHub the executor drives. */
export interface ScheduledChatHub extends ChatInteractionAnswers {
  startRequestedSelfTurn(args: StartRequestedSelfTurnArgs): Promise<StartedRequestedSelfTurn>;
  requestedTurnStatus(turnId: string): 'active' | 'completed' | 'cancelled' | 'error' | null;
  cancel(chatId: string, requestedTurnId?: string): boolean;
  subscribeBackground(sub: BackgroundSubscriber): () => void;
}

export interface ChatScheduledJobExecutorDeps {
  chatHub: ScheduledChatHub;
  ensureSession(input: { ownerUserId: string; workspaceId: string; nodeId: string; maintenance?: boolean; maintenancePlanId?: string | null }): Promise<AgentSession | null>;
  /**
   * Release a fresh maintenance node's session once its run has ended (see
   * ChatManager.releaseMaintenanceSession); false while a turn still owns it.
   * Absent: sessions stay open, as for ordinary scheduled threads.
   */
  releaseMaintenanceSession?(input: { ownerUserId: string; workspaceId: string; nodeId: string }): Promise<boolean>;
  /** Default nativeResume.acquireSessionRestoreLock. */
  acquireRestoreLock?(nodeId: string): Promise<() => void>;
  /** ThreadMessagingDeps.isLiveSession. */
  isLiveSession?(session: AgentSession): boolean;
  /** Runtime lookup; defaults to the registered runtimes. */
  getRuntime?: (runtimeId: string) => AgentRuntime | undefined;
  clock?: () => number;
}

const SUMMARY_MAX_CHARS = 280;
const UNATTENDED_RUN_NOTICE = '\n\nThis is an unattended scheduled run: nobody is watching. Questions and approval requests will be refused. Complete what you can without asking.';

/** Plain one-paragraph preview of an assistant reply for lists and notifications. */
export function summarizeReply(content: string): string | null {
  const visible = stripSentinelsStreamingSafe(content)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[*_`~]+/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (!visible) return null;
  return visible.length > SUMMARY_MAX_CHARS ? `${visible.slice(0, SUMMARY_MAX_CHARS - 1).trimEnd()}…` : visible;
}

function runTitle(job: ScheduledJobRecord, now: number): string {
  if (job.sessionMode === 'persistent') return job.name;
  const stamp = new Intl.DateTimeFormat('en-US', {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(now));
  return `${job.name} · ${stamp}`;
}

interface TurnWatcher {
  turnId: string;
  hooks: ScheduledRunHooks;
  unattended: boolean;
  routine?: boolean;
  session: AgentSession;
  refusalError?: string;
  errorCode?: string;
}

/**
 * Whether the scheduler may treat a workspace as a place to run jobs: it
 * exists, is not in Trash, and is not a hidden system workspace (every chat
 * in the Michi assistant's runs as the assistant, which is not a worker).
 */
export function isSchedulableWorkspace(workspace: Pick<WorkspaceRow, 'deleted_at' | 'settings'> | null | undefined): boolean {
  return !!workspace && !workspace.deleted_at && !isSystemWorkspaceSettings(workspace.settings);
}

export class ChatScheduledJobExecutor implements ScheduledJobExecutor {
  private readonly clock: () => number;
  private readonly watchers = new Map<string, TurnWatcher>();
  /** Threads whose current turn is a scheduled run (see isRunningOn). */
  private readonly runningNodes = new Map<string, number>();
  private detachWatcher: (() => void) | null = null;

  constructor(private readonly deps: ChatScheduledJobExecutorDeps) {
    this.clock = deps.clock ?? Date.now;
  }

  dispose(): void {
    this.detachWatcher?.();
    this.detachWatcher = null;
    this.watchers.clear();
    this.runningNodes.clear();
  }

  /**
   * True from just before a scheduled run's turn starts until it settles.
   * Nobody is watching such a turn, so tools that need a user's approval (or
   * that would let a job create jobs) refuse to run inside it.
   */
  isRunningOn(nodeId: string): boolean {
    return (this.runningNodes.get(nodeId) ?? 0) > 0;
  }

  private markRunning(nodeId: string): () => void {
    this.runningNodes.set(nodeId, (this.runningNodes.get(nodeId) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const count = (this.runningNodes.get(nodeId) ?? 1) - 1;
      if (count > 0) this.runningNodes.set(nodeId, count);
      else this.runningNodes.delete(nodeId);
    };
  }

  /**
   * Interactive runs ask for help; unattended runs refuse their own requests.
   */
  private ensureWatcher(): void {
    if (this.detachWatcher) return;
    this.detachWatcher = this.deps.chatHub.subscribeBackground({
      send: (chatId, event) => {
        const watcher = this.watchers.get(chatId);
        if (!watcher || event.data.turnId !== watcher.turnId) return;
        if (event.event === CHAT_STREAM_EVENTS.error) watcher.errorCode = event.data.code;
        if (watcher.unattended) {
          if (event.event !== CHAT_STREAM_EVENTS.permissionRequest && event.event !== CHAT_STREAM_EVENTS.userInputRequest) return;
          // Finish dispatching the request before appending its resolution.
          queueMicrotask(() => {
            if (this.watchers.get(chatId) !== watcher || watcher.hooks.signal?.aborted
              || watcher.hooks.isCurrent?.() === false) return;
            try {
              if (event.event === CHAT_STREAM_EVENTS.permissionRequest && !watcher.session.cancelPermission) {
                throw new Error('Session does not support denying permission requests');
              }
              const result = event.event === CHAT_STREAM_EVENTS.permissionRequest
                ? answerSessionPermission(watcher.session, { requestId: event.data.requestId, cancel: true }, this.deps.chatHub)
                : skipSessionUserInput(watcher.session, event.data.requestId, event.data.interactionId, this.deps.chatHub);
              if (watcher.routine) watcher.refusalError = 'The routine needs permission or input before it can read its source';
              if (!result.ok && result.status !== 409) throw new Error(result.error);
            } catch (error) {
              watcher.refusalError = `Could not refuse unattended request: ${error instanceof Error ? error.message : String(error)}`;
              log.warn('scheduler', watcher.refusalError, { turnId: watcher.turnId });
              this.deps.chatHub.cancel(chatId, watcher.turnId);
            }
          });
          return;
        }
        if (event.event === CHAT_STREAM_EVENTS.permissionRequest) watcher.hooks.onAttention('approval');
        else if (event.event === CHAT_STREAM_EVENTS.userInputRequest) watcher.hooks.onAttention('input');
      },
      close: () => {},
    });
  }

  async start(job: ScheduledJobRecord, _run: ScheduledJobRunRecord, hooks: ScheduledRunHooks): Promise<ScheduledRunHandle> {
    const assertCurrent = () => {
      if (hooks.signal?.aborted || hooks.isCurrent?.() === false) throw new Error('Scheduled execution was cancelled or lost scheduler ownership');
    };
    assertCurrent();
    runModeFields(job.runMode ?? 'interactive', { ...job, visibility: job.visibility ?? 'workspace' });
    const workspace = getWorkspace(job.workspaceId);
    if (!workspace || workspace.deleted_at || workspace.purged_at) {
      throw new Error('The workspace for this job is missing or in Trash');
    }
    // Never in a hidden system workspace: every chat in the Michi assistant's
    // runs as the assistant, which is not a worker.
    if (isSystemWorkspaceSettings(workspace.settings)) {
      throw new Error('Scheduled jobs cannot run in a Michi system workspace');
    }
    // An archived workspace is read-only (the scheduler skips its jobs first); maintenance has its own rules there.
    if (workspace.archived_at != null && job.executionKind !== 'maintenance') {
      throw new Error('The workspace for this job is archived');
    }
    const now = this.clock();
    // A profile the scheduler resolved at run start is final; otherwise the job's null fields follow global.
    const resolved = hooks.runtimeProfile;
    const runtimeId = resolved?.runtimeId ?? job.runtimeId ?? getAgentConfig().runtime;
    const runtime = (this.deps.getRuntime ?? getRuntime)(runtimeId);
    if (!runtime) throw new Error(`Agent runtime "${runtimeId}" is not available`);

    let nodeId: string | null = null;
    let treeId: string | null = null;
    let created = false;
    // A Scheduled-only job's threads show only on the Scheduled page.
    const scheduledOnlyJobId = job.visibility === 'scheduled' ? job.id : null;
    // Results of the ongoing thread a Scheduled-only job outgrew, for the new one.
    let carryOver = '';
    if (job.sessionMode === 'persistent' && job.persistentNodeId) {
      const node = getNode(job.persistentNodeId);
      const sameShape = node
        && node.workspace_id === job.workspaceId
        // Archived or in the Trash, the thread is closed and the job starts a new one (the workspace is checked above).
        && chatNodeUnavailable(node) === null
        && (!(resolved?.runtimeId ?? job.runtimeId) || !node.runtime_id || node.runtime_id === runtimeId)
        // It shows where this job's threads show (moved to the workspace, it is the user's now).
        && (node.scheduled_only_job_id ?? null) === scheduledOnlyJobId;
      const outgrown = !!node && !!sameShape && !!scheduledOnlyJobId && threadNeedsRotation(node.id);
      if (node && outgrown) carryOver = carryOverPrompt(job.id, node.id);
      const reusable = sameShape && !outgrown;
      if (reusable) {
        nodeId = node.id;
        treeId = node.tree_id ?? null;
        if (treeId) getDb().prepare('UPDATE trees SET last_active_at = ? WHERE id = ?').run(now, treeId);
      }
    }
    if (!nodeId) {
      // A profile the scheduler resolved is final; otherwise the job's fields
      // are filled the way a new conversation's are (resolveRuntimeProfile).
      // Then it opens the way ensure-session opens one, so a default
      // reasoning level the model cannot use is dropped instead of failing.
      const profile = resolved ?? resolveRuntimeProfile(runtimeId, runtime.capabilities.providerModels,
        { providerId: job.providerId, modelId: job.modelId, reasoning: job.reasoning as AgentReasoning | null });
      const { providerId, modelId, reasoning } = await resolveNewThreadProfile(runtime, {
        providerId: profile.providerId,
        modelId: profile.modelId,
        reasoning: profile.reasoning as AgentReasoning | null,
      });
      assertCurrent();
      nodeId = `n-${randomUUID()}`;
      treeId = `t-${now}-${randomUUID().slice(0, 8)}`;
      ensureDurableGraphNode({
        // Copy the stored workspace fields so this never rewrites the user's
        // name, folder or active thread.
        workspace: {
          id: workspace.id,
          name: workspace.name,
          cwd: workspace.cwd ?? null,
          createdAt: workspace.created_at,
          activeTreeId: workspace.active_tree_id ?? null,
        },
        tree: { id: treeId, rootNodeId: nodeId, name: null, lastActiveAt: now, createdAt: now },
        node: { id: nodeId, treeId, parentNodeId: null, kind: 'chat', title: runTitle(job, now), createdAt: now },
        edges: [],
        ownerUserId: workspace.owner_user_id ?? null,
      }, {
        ...(scheduledOnlyJobId ? { scheduledOnlyJobId } : {}),
        // The job's run, not the person, started it (Recent lists it under Scheduled); maintenance has its own mark.
        ...(job.executionKind === 'maintenance' || hooks.maintenanceContext ? {} : { origin: { kind: 'scheduled' as const, jobId: job.id } }),
      });
      created = true;
      // Seed the profile the session will be opened with; ensureParentSession
      // reads it from the node, exactly as for a thread the user created.
      getDb().prepare(`
        UPDATE nodes SET runtime_id = ?, provider_id = ?, model_id = ?, reasoning = ?
         WHERE id = ? AND acp_session_id IS NULL
      `).run(runtimeId, providerId, modelId, reasoning, nodeId);
    }
    assertCurrent();
    if (hooks.maintenanceContext) markNodeMaintenanceJob(nodeId, job.id);
    if (resolved) writeNodeServiceTier(nodeId, resolved.serviceTier ?? null, job.ownerUserId ?? LOCAL_AGENT_OWNER_ID);
    // A Bot's conversation takes its permissions from the Bot; writeNodePermissionMode refuses it.
    if (job.botId) joinBot(nodeId, job.botId);
    else writeNodePermissionMode(nodeId, job.permissionMode);

    let session: AgentSession | null;
    try {
      session = await this.deps.ensureSession({ ownerUserId: job.botId ? job.ownerUserId ?? LOCAL_AGENT_OWNER_ID : LOCAL_AGENT_OWNER_ID, workspaceId: job.workspaceId, nodeId,
        ...(hooks.maintenanceContext ? { maintenance: true, maintenancePlanId: hooks.maintenanceContext.planId } : {}) });
      assertCurrent();
    } catch (error) {
      // Cancelled after the session opened: it would never be used.
      await this.releaseMaintenanceSession(job, nodeId, hooks);
      if (created) this.rollback(nodeId, job.workspaceId, treeId);
      throw error;
    }
    if (!session) {
      if (created) this.rollback(nodeId, job.workspaceId, treeId);
      throw new Error(`Agent runtime "${runtimeId}" is not available`);
    }

    const turnId = randomUUID();
    const batch = hooks.conversationBatch || job.botId ? bindConversationBatch(nodeId, job.workspaceId, hooks.conversationBatch, hooks.maintenanceContext) : null;
    this.ensureWatcher();
    const chatId = session.id;
    const unattended = job.runMode === 'unattended' || !!job.botId;
    const watcher: TurnWatcher = { turnId, hooks, unattended, session, routine: !!job.botId };
    this.watchers.set(chatId, watcher);
    // Marked before the turn starts so its very first tool call already sees it.
    const releaseRunning = this.markRunning(nodeId);
    let cancellationAccepted = false;
    const cancel = () => {
      if (cancellationAccepted) return;
      batch?.release();
      try { cancellationAccepted = this.deps.chatHub.cancel(chatId, turnId); }
      catch (error) { log.warn('scheduler', 'scheduled native cancellation failed', { turnId, error: String(error) }); }
    };
    hooks.signal?.addEventListener('abort', cancel, { once: true });
    let started: StartedRequestedSelfTurn;
    const opened = session;
    try {
      assertCurrent();
      const release = await (this.deps.acquireRestoreLock ?? acquireSessionRestoreLock)(nodeId);
      started = await startUnderRestoreLock(release, opened, this.deps.isLiveSession, () => {
        assertCurrent();
        return this.deps.chatHub.startRequestedSelfTurn({
          chatId,
          nodeId,
          ownerUserId: job.botId ? job.ownerUserId ?? LOCAL_AGENT_OWNER_ID : LOCAL_AGENT_OWNER_ID,
          turnId,
          text: job.prompt + carryOver + (batch?.prompt ?? '') + (unattended ? UNATTENDED_RUN_NOTICE : ''),
          displayText: job.prompt,
          userMetadata: { scheduledJobId: job.id },
          maintenanceContext: hooks.maintenanceContext,
          session: opened,
        });
      });
    } catch (error) {
      hooks.signal?.removeEventListener('abort', cancel);
      this.watchers.delete(chatId);
      releaseRunning();
      batch?.release();
      await this.releaseMaintenanceSession(job, nodeId, hooks);
      throw error;
    }

    // Cancellation can arrive while ChatHub is committing/queuing the turn.
    // Reserve its exact id before setup, then cancel again once it is attached.
    if (hooks.signal?.aborted || hooks.isCurrent?.() === false) cancel();
    const targetNodeId = nodeId;
    const done: Promise<ScheduledRunOutcome> = started.done
      .catch(() => undefined)
      .then(() => ({ ...(watcher.refusalError
        ? { status: 'failed' as const, summary: null, error: watcher.refusalError }
        : this.outcome(turnId, started.assistantId, targetNodeId)),
        ...(batch ? { conversationHandledTurnIds: batch.handledTurnIds(), conversationNoChangeReasons: batch.noChangeReasons() } : {}),
        ...(batch?.report() ? { report: batch.report() } : {}),
        ...(job.botId && watcher.errorCode ? { errorCode: watcher.errorCode } : {}) }))
      .catch((error: unknown): ScheduledRunOutcome => ({
        status: 'failed', summary: null, error: error instanceof Error ? error.message : String(error),
      }))
      .finally(() => {
        hooks.signal?.removeEventListener('abort', cancel);
        releaseRunning();
        batch?.release();
        if (this.watchers.get(chatId)?.turnId === turnId) this.watchers.delete(chatId);
      })
      .then(async (outcome) => {
        await this.releaseMaintenanceSession(job, targetNodeId, hooks);
        return outcome;
      });

    return {
      nodeId,
      treeId,
      turnId,
      done,
      cancel,
    };
  }

  /**
   * A fresh maintenance run's thread is never opened again: release its
   * session as soon as the run ends. Never fails the run.
   */
  private async releaseMaintenanceSession(job: ScheduledJobRecord, nodeId: string, hooks: ScheduledRunHooks): Promise<void> {
    if (!hooks.maintenanceContext || job.sessionMode !== 'fresh' || !this.deps.releaseMaintenanceSession) return;
    try {
      const released = await this.deps.releaseMaintenanceSession({ ownerUserId: LOCAL_AGENT_OWNER_ID, workspaceId: job.workspaceId, nodeId });
      if (!released) log.warn('scheduler', 'maintenance session still owned by a turn; left open', { jobId: job.id, nodeId });
    } catch (error) {
      log.warn('scheduler', 'could not release maintenance session', { jobId: job.id, nodeId, error: String(error) });
    }
  }

  /** Remove a thread this run created if its session never started. */
  private rollback(nodeId: string, workspaceId: string, treeId: string | null): void {
    if (!treeId) return;
    try {
      runInTransaction(() => {
        const row = getDb().prepare(`
          SELECT n.acp_session_id, (SELECT COUNT(*) FROM messages m WHERE m.node_id = n.id) AS message_count
            FROM nodes n WHERE n.id = ? AND n.workspace_id = ? AND n.tree_id = ?
        `).get(nodeId, workspaceId, treeId) as { acp_session_id: string | null; message_count: number } | undefined;
        if (!row || row.acp_session_id || row.message_count > 0) return;
        // nodes.tree_id cascades, so this removes the root node too.
        const removed = getDb().prepare('DELETE FROM trees WHERE id = ? AND workspace_id = ? AND root_node_id = ?').run(treeId, workspaceId, nodeId);
        if (Number(removed.changes) > 0) recordStructureChange({ entity: 'tree', op: 'deleted', workspaceId, treeId });
      });
    } catch {
      // Leaving an empty thread behind is harmless; the run still reports the failure.
    }
  }

  private outcome(turnId: string, assistantId: string, nodeId: string): ScheduledRunOutcome {
    const status = this.deps.chatHub.requestedTurnStatus(turnId);
    const message = getAssistantMessage(nodeId, assistantId);
    const summary = message ? summarizeReply(storedFinalAnswerText(message.content, message.blocks ?? null, message.tool_calls ?? null)) : null;
    if (status === 'completed') return { status: 'succeeded', summary, error: null };
    if (status === 'cancelled') return { status: 'cancelled', summary, error: null };
    const row = getDb().prepare('SELECT error FROM turns WHERE turn_id = ?').get(turnId) as { error: string | null } | undefined;
    return { status: 'failed', summary, error: row?.error ?? 'The agent reported an error' };
  }
}
