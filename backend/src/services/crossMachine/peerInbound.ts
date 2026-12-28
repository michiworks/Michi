/**
 * The target side of cross-machine writes (docs/features/cross-machine-collaboration.md, P1/P2):
 * another Michi backend, through its saved connection to this one, sends a message to one of
 * this machine's threads or asks to start a thread in one of its workspaces
 * (routes/peer.ts: POST /api/peer/v1/write, /request, /replies).
 *
 * The rules are the reads' (peerReads.ts), plus a write's own:
 *  - only workspaces that are live, not a system one and let AI navigate them; no temporary
 *    chat; an archived thread or workspace is read-only, so it takes no message;
 *  - a message goes to a thread that already has a conversation, at once;
 *  - new work starts immediately unless this machine enables approval (a card in the
 *    Needs you queue and Today); Allow once checks the workspace again before it starts.
 *
 * Every write is a row (peer_inbound_requests), keyed by the caller's machine id and the
 * request id the caller made and saved before sending. The row is written before anything is
 * done, with the thread, tree and turn ids fixed, so:
 *  - the same request again (a retry after a lost answer) is answered from the row, after its
 *    op and arguments are compared (a different write under that id is a conflict);
 *  - a restart that left a row approved resumes it (resumePeerWrites, at boot): it makes the
 *    thread only when it is not there, and starts the turn only when no turn has its id, so the
 *    caller always gets the same thread back.
 *
 * Replies. When the turn for a message the caller wants answered ends, its answer goes into the
 * caller's reply queue (peer_reply_events), with the row marked in the same transaction; a
 * declined thread goes there too. The caller pulls the queue (/replies) and confirms what it
 * recorded by pulling after it; until then an event stays. The turn's end is watched in this
 * process, and every pull first queues what a restart left owed.
 */

import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  AGENT_RUN_LIMITS, isAgentRunTerminal, applyTurnEvent, createDurableTurn, formatPeerRunRequest, userTurnAssistantId,
  THREAD_MESSAGE_MAX_CHARS, backendEntityId, chatPermissionChoice, formatThreadMessage, isPeerWriteOperation,
  runtimeShortLabel, sanitizeThreadTitle, delegationAccessOf,
  type DelegationAccessInput,
  type ChatPermissionChoice, type DurableMessageMetadata, type ParentInvocationAnchorV1, type PeerApprovalDto, type PeerReplyEventV1,
  type PeerReplyOutcome, type PeerThreadRefV1, type PeerWriteOperation, type PeerWriteResponseV1, type PeerWriteState,
} from 'michi-shared';
import { getDb, runInTransaction } from '../db';
import { getNode, getWorkspace, type WorkspaceRow } from '../dbRepository';
import { coreBeginAndFinalizeTurn } from '../turnPersistence.core';
import { mainThreadDb } from '../turnPersistence.mainAdapter';
import { log } from '../logger';
import { LOCAL_AGENT_OWNER_ID } from '../agentOwner';
import { chatTargetUnavailable } from '../chatTarget';
import { ensureDurableGraphNode } from '../graphCommands';
import { getAgentConfig, resolveRuntimeProfile } from '../agentConfig';
import { readChatPermissionSettings } from '../chatPermissions';
import { resolveNewThreadProfile } from '../threadProfile';
import { workConversationWorktrees, type WorkConversationWorktreePort } from '../workConversationWorktree';
import { threadTurnReceipt } from '../threadMessageWakeStore';
import { BACKEND_RESTARTED_ERROR } from '../turnPersistence.recipes';
import { readOutput } from '../paneInspectionOutput';
import { PaneInspectionError } from 'michi-shared';
import { recordUntrustedSource } from '../turnTrust';
import { noteMichiStartedTurn, recordPassedOutsideContent } from '../turnGuard';
import { getRuntime } from '../../agents/registry';
import { startUnderRestoreLock } from '../../agents/requestedTurnStart';
import { threadMessagingDeps, type ThreadMessagingDeps } from '../../agents/threadMessageTool';
import { THREAD_REPLY_MAX_BYTES } from '../../agents/threadMessageWakes';
import { buildPaneInspectionCaller } from '../../agents/paneInspectionTools';
import { isAnswer, readableNodeWorkspace, readableWorkspace } from './peerReads';
import { peerRuns, resolvePeerRun } from './peerWork';
import { scheduledJobScheduler, describeJobSchedule, pickJobFields } from '../../agents/scheduledJobTools';
import { systemTimeZone } from '../scheduledJobs/schedule';
import { localMachineName } from './machineIdentity';
import { crossMachineRequestsNeedApproval } from './settings';

type Deps = Pick<ThreadMessagingDeps, 'ensureSession' | 'startTurn' | 'acquireRestoreLock' | 'isLiveSession' | 'startWaitMs'>;

/** A new thread's model profile for a runtime, as resolveNewThreadProfile gives it; a string says why there is none. */
type ThreadProfile = (runtimeId: string) => Promise<{ providerId: string | null; modelId: string | null; reasoning: string | null } | string>;

interface Wiring {
  /** Absent: the boot wiring (threadMessagingDeps). */
  messaging?: Deps | null;
  worktrees: WorkConversationWorktreePort;
  threadProfile: ThreadProfile;
}

async function registeredProfile(runtimeId: string): ReturnType<ThreadProfile> {
  const runtime = getRuntime(runtimeId);
  if (!runtime) return `The ${runtimeId} runtime is not available on this machine.`;
  const profile = await resolveNewThreadProfile(runtime, resolveRuntimeProfile(runtimeId, runtime.capabilities.providerModels, {}));
  return { providerId: profile.providerId ?? null, modelId: profile.modelId ?? null, reasoning: profile.reasoning ?? null };
}

const defaults: Wiring = { worktrees: workConversationWorktrees, threadProfile: registeredProfile };
let wiring: Wiring = defaults;

/**
 * Tests swap how a thread opens and starts; undefined restores the defaults. Also forgets the
 * deliveries this process runs, as a restart does.
 * @testonly
 */
export function configurePeerInbound(next?: Partial<Wiring>): void {
  wiring = next ? { ...defaults, ...next } : defaults;
  delivering.clear();
  for (const stop of runReplyWatches.values()) stop();
  runReplyWatches.clear();
}

const messaging = (): Deps | null => (wiring.messaging === undefined ? threadMessagingDeps() : wiring.messaging);

// ── The record ───────────────────────────────────────────────────────────

type RowState = PeerWriteState | 'approved';

interface InboundRow {
  source_machine_id: string;
  request_id: string;
  source_machine_name: string;
  caller_connection_id: string;
  op: PeerWriteOperation;
  args_hash: string;
  payload: string | null;
  entity_id: string | null;
  workspace_id: string;
  node_id: string;
  tree_id: string | null;
  turn_id: string;
  title: string | null;
  text: string;
  from_node_id: string;
  from_title: string;
  hop: number;
  reply_returns: number;
  runtime_id: string | null;
  permission_choice: string | null;
  state: RowState;
  detail: string | null;
  reply_queued: number;
  created_at: number;
  updated_at: number;
  decided_at: number | null;
}

function getRow(sourceMachineId: string, requestId: string): InboundRow | null {
  return (getDb().prepare('SELECT * FROM peer_inbound_requests WHERE source_machine_id = ? AND request_id = ?')
    .get(sourceMachineId, requestId) as InboundRow | undefined) ?? null;
}

function setState(row: InboundRow, state: RowState, detail: string | null, now = Date.now(), from?: RowState[]): boolean {
  const guard = from ? ` AND state IN (${from.map(() => '?').join(',')})` : '';
  return getDb().prepare(`UPDATE peer_inbound_requests SET state = ?, detail = ?, updated_at = ?${state === 'declined' || state === 'approved' ? ', decided_at = ?' : ''}
    WHERE source_machine_id = ? AND request_id = ?${guard}`)
    .run(...[state, detail, now, ...(state === 'declined' || state === 'approved' ? [now] : []), row.source_machine_id, row.request_id, ...(from ?? [])])
    .changes === 1;
}

// ── The request ──────────────────────────────────────────────────────────

const id = z.string().trim().min(1).max(160);
const REQUEST_ID = /^[A-Za-z0-9-]{8,80}$/;
const writeSchema = z.object({
  op: z.string().refine(isPeerWriteOperation),
  requestId: z.string().regex(REQUEST_ID),
  callerConnectionId: z.string(),
  from: z.object({
    machineId: z.string().regex(/^[0-9a-f-]{36}$/),
    machineName: z.string().trim().min(1).max(80),
    nodeId: id,
    title: z.string().max(400),
    hop: z.number().int().min(0).max(100),
  }),
  args: z.object({
    nodeId: id.optional(),
    workspaceId: id.optional(),
    text: z.string().trim().min(1).max(Math.max(THREAD_MESSAGE_MAX_CHARS, AGENT_RUN_LIMITS.task)),
    run: z.object({
      taskClass: id.optional(), profile: id.optional(), agentId: id.optional(),
      access: z.custom<DelegationAccessInput>(value => delegationAccessOf(value) !== null, 'Unknown delegation access').optional(),
      writable: z.array(z.string()).optional(),
    }).strict().optional(),
    job: z.record(z.string(), z.unknown()).optional(),
    title: z.string().max(400).optional(),
    replyReturns: z.boolean(),
  }),
});
type WriteRequest = z.infer<typeof writeSchema> & { op: PeerWriteOperation };

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)]));
  return value;
}

/** What makes two requests under one id the same write. */
function argsHash(request: WriteRequest): string {
  const { args } = request;
  const key: unknown[] = [request.op, args.nodeId ?? '', args.workspaceId ?? '', args.text, args.title ?? '', args.replyReturns, request.from.nodeId];
  // Keep P1 hashes unchanged so receipts written before migration still compare equal.
  if (request.op === 'start_run' || request.op === 'create_scheduled_job') key.push(canonical(args.run ?? null), canonical(args.job ?? null));
  return createHash('sha256').update(JSON.stringify(key)).digest('hex');
}

const TITLE_MAX = 80;

function clipTitle(value: string): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  const glyphs = Array.from(flat);
  return glyphs.length <= TITLE_MAX ? flat : `${glyphs.slice(0, TITLE_MAX - 1).join('').trimEnd()}…`;
}

const refused = (text: string): PeerWriteResponseV1 => ({ status: 'refused', text });

/** The thread a message may go to: started, live, in a workspace another machine may reach. */
function messageTarget(nodeId: string, ref: string): { workspace: { id: string; name: string } } | PeerWriteResponseV1 {
  const readable = readableNodeWorkspace(nodeId, ref);
  if (isAnswer(readable)) return readable.status === 'not_found' ? { status: 'not_found', text: readable.text } : refused(readable.text ?? 'refused');
  const node = getNode(nodeId);
  const unavailable = chatTargetUnavailable(node);
  if (unavailable === 'archived' || unavailable === 'workspace_archived') return refused('That thread is archived on this machine, so it takes no messages.');
  if (unavailable || !node) return { status: 'not_found', text: `node not found: ${ref}` };
  if (!node.acp_session_id && !node.external_session_id) return refused('That thread has no conversation yet; its user must start it first.');
  return { workspace: readable };
}

/** A workspace a new thread may start in: live, reachable, not archived. */
function threadWorkspace(workspaceId: string, ref: string): WorkspaceRow | PeerWriteResponseV1 {
  const readable = readableWorkspace(workspaceId);
  if (isAnswer(readable)) return readable.status === 'not_found' ? { status: 'not_found', text: `workspace not found: ${ref}` } : refused(readable.text ?? 'refused');
  const workspace = getWorkspace(readable.id);
  if (!workspace) return { status: 'not_found', text: `workspace not found: ${ref}` };
  if (workspace.archived_at != null) return refused(`${workspace.name} is archived on this machine, so no thread starts there.`);
  return workspace;
}

const isResponse = (value: unknown): value is PeerWriteResponseV1 => !!value && typeof value === 'object' && 'status' in value;

/** The runtime and permission choice a thread started now would get: the user's global ones. */
function newThreadProfile(): { runtimeId: string; permission: ChatPermissionChoice } {
  const settings = readChatPermissionSettings();
  return { runtimeId: getAgentConfig().runtime, permission: chatPermissionChoice(settings.mode, settings.approveForMe) };
}

/**
 * Handles one write: answers an id it has from its row (after comparing the write), or records
 * the new one and acts on it. The target's settings decide whether new work waits for the user.
 */
export async function runPeerWrite(callerConnectionId: string, raw: unknown): Promise<PeerWriteResponseV1> {
  const parsed = writeSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { status: 'invalid', text: `${issue?.path.join('.') || 'request'}: ${issue?.message ?? 'invalid'}` };
  }
  const request = parsed.data as WriteRequest;
  if ((request.op === 'send_message' || request.op === 'start_thread') && request.args.text.length > THREAD_MESSAGE_MAX_CHARS) {
    return { status: 'invalid', text: `text exceeds ${THREAD_MESSAGE_MAX_CHARS} characters` };
  }
  if ((request.args.run && request.op !== 'start_run') || (request.args.job && request.op !== 'create_scheduled_job')) {
    return { status: 'invalid', text: 'run/job fields must match the write operation' };
  }
  if (request.op === 'create_scheduled_job') {
    const unsupported = Object.keys(request.args.job ?? {}).filter(key => !['name', 'schedule', 'sessionMode', 'visibility', 'permissionMode', 'notify', 'enabled', 'timeoutSeconds'].includes(key));
    if (unsupported.length) return { status: 'invalid', text: `Unsupported job fields: ${unsupported.join(', ')}` };
  }

  const hash = argsHash(request);
  const known = getRow(request.from.machineId, request.requestId);
  if (known) {
    if (known.op !== request.op || known.args_hash !== hash) {
      return { status: 'conflict', requestId: request.requestId, text: 'This request id names a different write on this machine.' };
    }
    if (known.state === 'approved') await deliver(known);
    return answer(getRow(known.source_machine_id, known.request_id) ?? known);
  }

  const ref = (value: string) => backendEntityId(callerConnectionId, value);
  const now = Date.now();
  let row: Omit<InboundRow, 'reply_queued'>;
  if (request.op === 'send_message') {
    if (!request.args.nodeId) return { status: 'invalid', text: 'args.nodeId is required' };
    const target = messageTarget(request.args.nodeId, ref(request.args.nodeId));
    if (isResponse(target)) return target;
    row = base(request, callerConnectionId, hash, now, {
      workspace_id: target.workspace.id, node_id: request.args.nodeId, tree_id: null, title: null,
      runtime_id: null, permission_choice: null, state: 'approved',
    });
  } else {
    if (!request.args.workspaceId) return { status: 'invalid', text: 'args.workspaceId is required' };
    const workspace = threadWorkspace(request.args.workspaceId, ref(request.args.workspaceId));
    if (isResponse(workspace)) return workspace;
    const profile = newThreadProfile();
    const title = clipTitle(request.args.title?.trim() || request.args.text.split('\n').find((line) => line.trim()) || request.args.text);
    row = base(request, callerConnectionId, hash, now, {
      workspace_id: workspace.id, node_id: `n-${randomUUID()}`, tree_id: `t-${now}-${randomUUID().slice(0, 8)}`, title,
      runtime_id: profile.runtimeId, permission_choice: profile.permission,
      state: crossMachineRequestsNeedApproval() ? 'awaiting_approval' : 'approved',
    });
    if (request.op === 'start_run' || request.op === 'create_scheduled_job') {
      row.entity_id = `${request.op === 'start_run' ? 'run' : 'job'}-${randomUUID()}`;
      // A Run keeps the thread and turn ids: the thread that holds it (holdRun). A job has no thread.
      if (request.op === 'create_scheduled_job') {
        row.node_id = '';
        row.tree_id = null;
      }
      try {
        if (request.op === 'start_run') {
          const resolved = await resolvePeerRun(workspace.id, request.args.text, title, request.args.run ?? {}, holderAnchor(row));
          row.runtime_id = resolved.runtimeId;
          row.permission_choice = 'ask';
          row.payload = JSON.stringify({ run: request.args.run ?? {}, input: resolved.input, traits: resolved.traits, definitionRevision: resolved.definitionRevision });
        } else {
          const scheduler = scheduledJobScheduler();
          if (!scheduler) return refused('Scheduled jobs are not available on this machine.');
          const input = { ...pickJobFields(request.args.job ?? {}), prompt: request.args.text, workspaceId: workspace.id };
          const fields = scheduler.validateCreate(input);
          row.title = fields.name;
          row.runtime_id = fields.runtimeId;
          row.permission_choice = fields.permissionMode;
          row.payload = JSON.stringify({ job: fields });
        }
      } catch (error) { return { status: 'invalid', text: errorText(error) }; }
    }
  }
  // Two copies of one request at once: the first writes the row, the second answers from it.
  const inserted = getDb().prepare(`INSERT OR IGNORE INTO peer_inbound_requests (source_machine_id, request_id, source_machine_name,
      caller_connection_id, op, args_hash, workspace_id, node_id, tree_id, turn_id, title, text, from_node_id, from_title, hop,
      reply_returns, runtime_id, permission_choice, state, detail, created_at, updated_at, decided_at, payload, entity_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, NULL, ?, ?)`).run(
    row.source_machine_id, row.request_id, row.source_machine_name, row.caller_connection_id, row.op, row.args_hash,
    row.workspace_id, row.node_id, row.tree_id, row.turn_id, row.title, row.text, row.from_node_id, row.from_title, row.hop,
    row.reply_returns, row.runtime_id, row.permission_choice, row.state, row.created_at, row.updated_at, row.payload, row.entity_id,
  ).changes === 1;
  const stored = getRow(row.source_machine_id, row.request_id)!;
  if (!inserted) return runPeerWrite(callerConnectionId, raw);
  log.info('http', 'peer write received', { op: row.op, from: row.source_machine_name, requestId: row.request_id, state: row.state });
  if (stored.state === 'approved') await deliver(stored);
  return answer(getRow(stored.source_machine_id, stored.request_id) ?? stored);
}

function base(request: WriteRequest, callerConnectionId: string, hash: string, now: number,
  rest: Pick<InboundRow, 'workspace_id' | 'node_id' | 'tree_id' | 'title' | 'runtime_id' | 'permission_choice' | 'state'>): Omit<InboundRow, 'reply_queued'> {
  return {
    source_machine_id: request.from.machineId, request_id: request.requestId, source_machine_name: request.from.machineName.trim(),
    caller_connection_id: callerConnectionId, op: request.op, args_hash: hash, turn_id: `peer-${randomUUID()}`,
    text: request.args.text, from_node_id: request.from.nodeId, from_title: sanitizeThreadTitle(request.from.title), hop: request.from.hop,
    payload: null, entity_id: null, reply_returns: request.args.replyReturns ? 1 : 0, detail: null, created_at: now, updated_at: now, decided_at: null, ...rest,
  };
}

/** A row as the caller reads it: its state, and the thread once there is one. */
function answer(row: InboundRow): PeerWriteResponseV1 {
  const state: PeerWriteState = row.state === 'approved' ? 'started' : row.state;
  const refs = entityRefs(row);
  return {
    status: 'ok', requestId: row.request_id, state,
    ...refs,
    ...(row.detail ? { text: row.detail } : {}),
  };
}

function entityRefs(row: InboundRow): Pick<PeerWriteResponseV1, 'thread' | 'run' | 'job'> {
  const workspaceName = getWorkspace(row.workspace_id)?.name ?? '';
  if (row.op === 'start_run') {
    const run = row.entity_id ? peerRuns()?.get(LOCAL_AGENT_OWNER_ID, row.entity_id) : null;
    return run ? {
      run: { runId: backendEntityId(row.caller_connection_id, run.id), title: run.title ?? row.title ?? '', workspaceName },
      ...(getNode(row.node_id) ? { thread: threadRef(row) } : {}),
    } : {};
  }
  if (row.op === 'create_scheduled_job') {
    try {
      const job = row.entity_id ? scheduledJobScheduler()?.getJob(row.entity_id) : null;
      return job ? { job: { jobId: backendEntityId(row.caller_connection_id, job.id), name: job.name, workspaceName,
        schedule: describeJobSchedule(job.schedule, systemTimeZone()), nextRunAt: job.nextRunAt } } : {};
    } catch { return {}; }
  }
  return getNode(row.node_id) ? { thread: threadRef(row) } : {};
}

async function validateWork(row: InboundRow): Promise<void> {
  const workspace = threadWorkspace(row.workspace_id, row.workspace_id);
  if (isResponse(workspace)) throw new Error(workspace.text);
  const payload = JSON.parse(row.payload ?? '{}');
  if (row.op === 'start_run') {
    const resolved = await resolvePeerRun(row.workspace_id, row.text, row.title ?? '', payload.run ?? {}, holderAnchor(row));
    if (JSON.stringify(canonical(resolved.input)) !== JSON.stringify(canonical(payload.input)) || resolved.definitionRevision !== payload.definitionRevision) {
      throw new Error('The target Run policy changed while approval was pending. Request it again for a new approval.');
    }
  } else if (row.op === 'create_scheduled_job') {
    const scheduler = scheduledJobScheduler();
    if (!scheduler) throw new Error('Scheduled jobs are not available on this machine.');
    scheduler.validateCreate(payload.job);
  }
}

async function deliverWork(row: InboundRow): Promise<void> {
  const refs = entityRefs(row);
  if (!refs.run && !refs.job) {
    await validateWork(row);
    const payload = JSON.parse(row.payload!);
    if (row.op === 'start_run') {
      await holdRun(row);
      await peerRuns()!.spawn({ ...payload.input, operationId: `peer-${row.entity_id}`, fixedRunId: row.entity_id! });
    } else {
      scheduledJobScheduler()!.createJob(payload.job, row.entity_id!);
    }
  }
  setState(row, 'started', null, Date.now(), ['approved']);
  if (row.op === 'start_run') {
    const port = peerRuns();
    if (port) {
      if (row.reply_returns && !runReplyWatches.has(row.entity_id!)) {
        const stop = port.subscribe(row.entity_id!, () => {
          queueReplyOf(row.source_machine_id, row.request_id);
          if (getRow(row.source_machine_id, row.request_id)?.reply_queued) {
            runReplyWatches.get(row.entity_id!)?.();
            runReplyWatches.delete(row.entity_id!);
          }
        });
        runReplyWatches.set(row.entity_id!, stop);
      }
      port.start(LOCAL_AGENT_OWNER_ID, row.entity_id!);
    }
  }
  queueReplyOf(row.source_machine_id, row.request_id);
}

/**
 * Where the Run sits: the reply of the turn Michi writes to hold it, in the row's thread. Fixed
 * with the row, so the request, the check at Allow and a resumed row resolve the same Run.
 */
function holderAnchor(row: Pick<InboundRow, 'node_id' | 'turn_id'>): ParentInvocationAnchorV1 {
  return {
    parentRunId: null, parentAttemptId: null, parentToolCallId: null,
    parentNodeId: row.node_id, parentTurnId: row.turn_id, parentMessageId: userTurnAssistantId(row.node_id, row.turn_id),
  };
}

/**
 * The thread that holds a Run another machine asked for, and its one turn, each made only when
 * it is not there. The thread is one Michi starts (createThread), without a worktree of its
 * own: it runs nothing, and the Run has its own environment. The turn is Michi's, written
 * ended in one transaction (coreBeginAndFinalizeTurn, as a post is): its user message is the
 * request as that machine's thread sent it, and no agent answers it. The Run is that turn's delegated subagent, so the thread shows it in its
 * Subagents row and in Background work, and the caller's result line opens it there.
 */
async function holdRun(row: InboundRow): Promise<void> {
  const runtimeId = getAgentConfig().runtime;
  if (!getNode(row.node_id)) {
    const created = await createThread(row, { runtimeId, worktree: false });
    if (created) throw new Error(created);
  }
  const unavailable = chatTargetUnavailable(getNode(row.node_id), row.workspace_id);
  if (unavailable) throw new Error(`The thread is ${unavailable.replace(/_/g, ' ')} on this machine.`);
  const now = Date.now();
  const snapshot = createDurableTurn({
    turnId: row.turn_id, assistantId: holderAnchor(row).parentMessageId!, nodeId: row.node_id, workspaceId: row.workspace_id,
    displayUserText: formatPeerRunRequest({ fromTitle: row.from_title, fromMachine: row.source_machine_name, text: row.text }),
    userMetadata: {
      threadMessage: {
        fromNodeId: `peer:${row.source_machine_id}:${row.from_node_id}`, fromTitle: row.from_title,
        fromMachine: row.source_machine_name, hop: row.hop, about: 'agent_run',
      },
    },
    startedAt: now,
  });
  // Its trust first, as for a turn an agent runs; then the turn, written whole or found there (a resumed row).
  markPeerTurn(row, runtimeId);
  coreBeginAndFinalizeTurn(mainThreadDb, applyTurnEvent(snapshot, { event: 'done', data: { seq: 0, stopReason: 'end_turn', completedAt: now } }));
}

function threadRef(row: InboundRow): PeerThreadRefV1 {
  const node = getNode(row.node_id);
  return {
    nodeId: backendEntityId(row.caller_connection_id, row.node_id),
    title: sanitizeThreadTitle(node?.title ?? row.title),
    workspaceName: getWorkspace(row.workspace_id)?.name ?? '',
    turnId: row.turn_id,
  };
}

/** POST /peer/v1/request: a write by its id, resumed first when a restart left it approved. */
export async function peerWriteStatus(sourceMachineId: string, requestId: string): Promise<PeerWriteResponseV1> {
  const row = getRow(sourceMachineId, requestId);
  if (!row) return { status: 'not_found', requestId, text: 'No write has this request id on this machine.' };
  if (row.state === 'approved') await deliver(row);
  return answer(getRow(sourceMachineId, requestId) ?? row);
}

// ── Doing it ─────────────────────────────────────────────────────────────

type StartOutcome = { kind: 'started' | 'queued' } | { kind: 'failed'; error: unknown };

function waitForStart(start: Promise<unknown>, waitMs: number): Promise<StartOutcome> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ kind: 'queued' }), waitMs);
    timer.unref?.();
    start.then(() => { clearTimeout(timer); resolve({ kind: 'started' }); }, (error) => { clearTimeout(timer); resolve({ kind: 'failed', error }); });
  });
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** One delivery at a time per row in this process: a retry that arrives meanwhile waits for it. */
const delivering = new Map<string, Promise<void>>();
const runReplyWatches = new Map<string, () => void>();

/**
 * Makes what an approved row still lacks: the thread (start_thread, only when it is not
 * there), then the turn for the message (only when no turn has its id). Ends started, or
 * failed with why; a failed start queues a "did not start" reply for a caller that wants one.
 */
function deliver(row: InboundRow): Promise<void> {
  const key = `${row.source_machine_id}:${row.request_id}`;
  const running = delivering.get(key);
  if (running) return running;
  const run = deliverOnce(row).catch((error) => {
    log.warn('http', 'peer write not delivered', { requestId: row.request_id, error: errorText(error) });
    fail(row, errorText(error));
  }).finally(() => delivering.delete(key));
  delivering.set(key, run);
  return run;
}

function fail(row: InboundRow, detail: string): void {
  runInTransaction(() => {
    if (!setState(row, 'failed', detail, Date.now(), ['approved'])) return;
    queueReply(getRow(row.source_machine_id, row.request_id)!, { outcome: row.op === 'start_run' || row.op === 'create_scheduled_job' ? 'failed' : 'not_started', text: detail });
  });
}

async function deliverOnce(row: InboundRow): Promise<void> {
  if (row.op === 'start_run' || row.op === 'create_scheduled_job') return deliverWork(row);
  const gate = threadWorkspace(row.workspace_id, row.workspace_id);
  if (isResponse(gate)) return fail(row, gate.text ?? 'Workspace unavailable.');
  const deps = messaging();
  if (!deps) return fail(row, 'This machine cannot start turns for other machines.');
  if (row.op === 'start_thread' && !getNode(row.node_id)) {
    const created = await createThread(row);
    if (typeof created === 'string') return fail(row, created);
  }
  // A thread retired meanwhile (archived, in the Trash) takes nothing.
  const unavailable = chatTargetUnavailable(getNode(row.node_id), row.workspace_id);
  if (unavailable) return fail(row, `The thread is ${unavailable.replace(/_/g, ' ')} on this machine.`);

  const existing = threadTurnReceipt(row.turn_id);
  if (!existing) {
    let session;
    try {
      session = await deps.ensureSession({ ownerUserId: LOCAL_AGENT_OWNER_ID, workspaceId: row.workspace_id, nodeId: row.node_id });
    } catch (error) {
      return fail(row, `Its session did not open: ${errorText(error)}`);
    }
    if (!session) return fail(row, 'Its session did not open.');
    const opened = session;
    const text = formatThreadMessage({
      fromNodeId: row.from_node_id, fromTitle: row.from_title, text: row.text,
      replyReturns: row.reply_returns === 1, fromMachine: row.source_machine_name,
    });
    const userMetadata: DurableMessageMetadata = {
      threadMessage: {
        fromNodeId: `peer:${row.source_machine_id}:${row.from_node_id}`, fromTitle: row.from_title,
        fromMachine: row.source_machine_name, hop: row.hop,
      },
    };
    const start = startUnderRestoreLock(await deps.acquireRestoreLock(row.node_id), opened, deps.isLiveSession, () => {
      markPeerTurn(row, opened.runtimeId);
      return deps.startTurn({
        chatId: opened.id, nodeId: row.node_id, ownerUserId: LOCAL_AGENT_OWNER_ID, turnId: row.turn_id,
        text, displayText: text, userMetadata, session: opened,
      });
    });
    start.then((started) => {
      void started.done.then(() => queueReplyOf(row.source_machine_id, row.request_id), () => queueReplyOf(row.source_machine_id, row.request_id));
    }, () => {});
    const outcome = await waitForStart(start, deps.startWaitMs);
    if (outcome.kind === 'failed') return fail(row, errorText(outcome.error));
  }
  setState(row, 'started', null, Date.now(), ['approved']);
  // A turn that already ended (a resumed row): its reply is owed now.
  queueReplyOf(row.source_machine_id, row.request_id);
}

/**
 * The approved thread, with the ids the row fixed: the user's global runtime profile, and in
 * a git workspace its own worktree (D18), as a thread Michi starts gets them. `runtimeId`:
 * another runtime than the row's; `worktree: false`: none (a thread that holds a Run).
 */
async function createThread(row: InboundRow, opts: { runtimeId?: string; worktree?: false } = {}): Promise<string | null> {
  const workspace = getWorkspace(row.workspace_id);
  if (!workspace) return 'The workspace is gone on this machine.';
  const runtimeId = opts.runtimeId ?? row.runtime_id ?? getAgentConfig().runtime;
  const profile = await wiring.threadProfile(runtimeId);
  if (typeof profile === 'string') return profile;
  const now = Date.now();
  const title = row.title ?? 'Untitled thread';
  const treeId = row.tree_id ?? `t-${row.request_id}`;
  ensureDurableGraphNode({
    workspace: { id: workspace.id, name: workspace.name, cwd: workspace.cwd ?? null, createdAt: workspace.created_at, activeTreeId: workspace.active_tree_id ?? null },
    tree: { id: treeId, rootNodeId: row.node_id, name: null, lastActiveAt: now, createdAt: now },
    node: { id: row.node_id, treeId, parentNodeId: null, kind: 'chat', title, createdAt: now },
    edges: [],
    ownerUserId: workspace.owner_user_id ?? null,
  }, { origin: { kind: 'michi' } });
  getDb().prepare('UPDATE nodes SET runtime_id = ?, provider_id = ?, model_id = ?, reasoning = ? WHERE id = ? AND acp_session_id IS NULL')
    .run(runtimeId, profile.providerId, profile.modelId, profile.reasoning, row.node_id);
  if (opts.worktree !== false) await wiring.worktrees.prepare({ nodeId: row.node_id, workspaceCwd: workspace.cwd, title });
  log.info('http', 'peer thread created', { requestId: row.request_id, nodeId: row.node_id, from: row.source_machine_name });
  return null;
}

/**
 * The turn is Michi's (turnGuard: no person sent it) and works from what another machine's
 * agent wrote, whatever that turn read: untrusted, and outside content (D19), as a thread
 * message from a sender whose turn cannot be read here. Throws only from the guard's own note.
 */
function markPeerTurn(row: InboundRow, runtimeId: string): void {
  const to = { nodeId: row.node_id, turnId: row.turn_id };
  noteMichiStartedTurn(row.node_id, row.turn_id);
  try {
    recordUntrustedSource(to, { tool: 'send_to_thread', runtimeId, detail: `peer:${row.source_machine_name}` });
    recordPassedOutsideContent(to, `peer:${row.source_machine_id}`, runtimeId);
  } catch (error) {
    log.warn('http', 'peer turn trust not recorded', { turnId: row.turn_id, error: errorText(error) });
  }
}

// ── The approval ─────────────────────────────────────────────────────────

const CHOICE_LABEL: Record<string, string> = { ask: 'Ask', approve: 'Ask', trust: 'Trust', yolo: 'YOLO' };

function approvalId(row: Pick<InboundRow, 'source_machine_id' | 'request_id'>): string {
  return `${row.source_machine_id}:${row.request_id}`;
}

function parseApprovalId(value: string): { sourceMachineId: string; requestId: string } | null {
  const at = value.indexOf(':');
  if (at <= 0) return null;
  const requestId = value.slice(at + 1);
  return REQUEST_ID.test(requestId) ? { sourceMachineId: value.slice(0, at), requestId } : null;
}

/** The new threads that wait for this machine's user, oldest first. */
export function listPeerApprovals(): PeerApprovalDto[] {
  const rows = getDb().prepare("SELECT * FROM peer_inbound_requests WHERE state = 'awaiting_approval' ORDER BY created_at, request_id LIMIT 50")
    .all() as unknown as InboundRow[];
  const machineName = localMachineName();
  return rows.map((row): PeerApprovalDto => {
    const payload = JSON.parse(row.payload ?? '{}');
    const runtimeLabel = runtimeShortLabel(row.runtime_id ?? '') ?? row.runtime_id ?? '';
    const permissionLabel = CHOICE_LABEL[row.permission_choice ?? ''] ?? 'Ask';
    const job = payload.job;
    return {
      id: approvalId(row),
      kind: row.op === 'start_run' ? 'agent_run' : row.op === 'create_scheduled_job' ? 'scheduled_job' : 'thread',
      machineName,
      fromMachine: row.source_machine_name,
      fromTitle: row.from_title,
      workspaceName: getWorkspace(row.workspace_id)?.name ?? 'a workspace',
      title: row.title ?? 'Untitled thread',
      text: row.text,
      runtimeLabel, permissionLabel,
      ...(job ? {
        lead: describeJobSchedule(job.schedule, systemTimeZone()),
        traits: [permissionLabel, job.notify ? 'Notify' : job.sessionMode === 'persistent' ? 'One thread' : 'New thread each run'],
      } : { traits: payload.traits ?? [runtimeLabel, permissionLabel] }),
      createdAt: row.created_at,
    };
  });
}

export type PeerApprovalDecision =
  | { status: 'decided'; state: PeerWriteState }
  | { status: 'not_found' }
  | { status: 'already'; state: PeerWriteState };

/**
 * The user's answer to a new thread. Deny: nothing starts, and the caller's thread is told.
 * Allow once: the workspace is checked again (the card may have waited for hours), then the
 * thread and its first turn start.
 */
export async function decidePeerApproval(approval: string, decision: 'allow' | 'deny'): Promise<PeerApprovalDecision> {
  const key = parseApprovalId(approval);
  const row = key ? getRow(key.sourceMachineId, key.requestId) : null;
  if (!row) return { status: 'not_found' };
  if (row.state !== 'awaiting_approval') return { status: 'already', state: row.state === 'approved' ? 'started' : row.state };
  const now = Date.now();
  if (decision === 'deny') {
    const changed = runInTransaction(() => {
      if (!setState(row, 'declined', 'declined', now, ['awaiting_approval'])) return false;
      queueReply(getRow(row.source_machine_id, row.request_id)!, { outcome: 'declined', text: '' });
      return true;
    });
    log.info('http', 'peer thread declined', { requestId: row.request_id, from: row.source_machine_name });
    return changed ? { status: 'decided', state: 'declined' } : { status: 'already', state: answer(getRow(row.source_machine_id, row.request_id)!).state! };
  }
  const workspace = threadWorkspace(row.workspace_id, row.workspace_id);
  if (isResponse(workspace)) {
    runInTransaction(() => {
      if (!setState(row, 'failed', workspace.text ?? 'The workspace no longer takes threads from other machines.', now, ['awaiting_approval'])) return;
      queueReply(getRow(row.source_machine_id, row.request_id)!, { outcome: row.op === 'start_run' || row.op === 'create_scheduled_job' ? 'failed' : 'not_started', text: workspace.text ?? '' });
    });
    return { status: 'decided', state: 'failed' };
  }
  try {
    if (row.op === 'start_run' || row.op === 'create_scheduled_job') await validateWork(row);
  } catch (error) {
    const changed = runInTransaction(() => {
      if (!setState(row, 'failed', errorText(error), now, ['awaiting_approval'])) return false;
      queueReply(row, { outcome: 'failed', text: errorText(error) });
      return true;
    });
    return changed ? { status: 'decided', state: 'failed' }
      : { status: 'already', state: answer(getRow(row.source_machine_id, row.request_id)!).state! };
  }
  if (!setState(row, 'approved', null, now, ['awaiting_approval'])) {
    return { status: 'already', state: answer(getRow(row.source_machine_id, row.request_id)!).state! };
  }
  await deliver(getRow(row.source_machine_id, row.request_id)!);
  return { status: 'decided', state: answer(getRow(row.source_machine_id, row.request_id)!).state! };
}

/** Boot: what a restart left approved goes on from the step it reached. Never throws. */
export async function resumePeerWrites(): Promise<void> {
  try {
    const rows = getDb().prepare("SELECT * FROM peer_inbound_requests WHERE state = 'approved' OR (op = 'start_run' AND state = 'started' AND entity_id IN (SELECT id FROM agent_runs WHERE status = 'queued')) ORDER BY created_at LIMIT 100").all() as unknown as InboundRow[];
    for (const row of rows) await deliver(row);
    sweepOwedReplies(null);
  } catch (error) {
    log.warn('boot', 'peer writes not resumed', { error: errorText(error) });
  }
}

// ── The reply queue ──────────────────────────────────────────────────────

function replyOutcome(turnId: string): PeerReplyOutcome | null {
  const receipt = threadTurnReceipt(turnId);
  if (!receipt) return 'not_started';
  if (receipt.status === 'completed') return 'completed';
  if (receipt.status === 'cancelled') return 'cancelled';
  if (receipt.status === 'error') return receipt.error === BACKEND_RESTARTED_ERROR ? 'interrupted' : 'failed';
  return null;
}

function readAnswer(row: InboundRow): { text: string; truncated: boolean } {
  try {
    const caller = buildPaneInspectionCaller({ ownerUserId: null, workspaceId: row.workspace_id, runOwnerRunId: null, backendConnectionId: 'local', callerNodeId: null });
    const output = readOutput(caller, {
      locator: { nodeId: row.node_id }, selection: 'execution',
      executionRef: { kind: 'chat_turn', nodeId: row.node_id, turnId: row.turn_id }, limitBytes: THREAD_REPLY_MAX_BYTES,
    });
    return { text: output.text, truncated: output.nextPageCursor !== null };
  } catch (error) {
    if (error instanceof PaneInspectionError) return { text: '', truncated: false };
    throw error;
  }
}

/** Puts a row's one event in the caller's queue and marks the row, in one transaction. False when it was there. */
function queueReply(row: InboundRow, reply: { outcome: PeerReplyOutcome; text: string; truncated?: boolean }, now = Date.now()): boolean {
  if (row.reply_returns !== 1 || row.reply_queued === 1) return false;
  return runInTransaction(() => {
    const body: Omit<PeerReplyEventV1, 'seq'> = {
      requestId: row.request_id, outcome: reply.outcome,
      thread: null, ...entityRefs(row),
      text: reply.text, truncated: reply.truncated === true, at: now,
    };
    const inserted = getDb().prepare(`INSERT OR IGNORE INTO peer_reply_events (source_machine_id, request_id, body, created_at)
      VALUES (?, ?, ?, ?)`).run(row.source_machine_id, row.request_id, JSON.stringify(body), now).changes === 1;
    getDb().prepare('UPDATE peer_inbound_requests SET reply_queued = 1, updated_at = ? WHERE source_machine_id = ? AND request_id = ?')
      .run(now, row.source_machine_id, row.request_id);
    return inserted;
  });
}

/** A started row's reply, once its turn has ended. */
function queueReplyOf(sourceMachineId: string, requestId: string): void {
  try {
    const row = getRow(sourceMachineId, requestId);
    if (!row || row.state !== 'started' || row.reply_returns !== 1 || row.reply_queued === 1) return;
    if (row.op === 'create_scheduled_job') {
      queueReply(row, { outcome: 'completed', text: `Created scheduled job “${row.title}”.` });
      return;
    }
    if (row.op === 'start_run') {
      const run = peerRuns()?.get(LOCAL_AGENT_OWNER_ID, row.entity_id!);
      if (!run || !isAgentRunTerminal(run.status)) return;
      const conclusion = run.resultBundle?.handoff.conclusion ?? peerRuns()?.stopReason(LOCAL_AGENT_OWNER_ID, run.id) ?? '';
      const bytes = Buffer.from(conclusion);
      // Decode only complete UTF-8 characters at the boundary.
      const text = new TextDecoder().decode(bytes.subarray(0, THREAD_REPLY_MAX_BYTES), { stream: true });
      queueReply(row, { outcome: run.status === 'completed' ? 'completed' : run.status === 'cancelled' ? 'cancelled'
        : run.stopReason?.code === 'backend_restart' ? 'interrupted' : 'failed', text, truncated: bytes.length > THREAD_REPLY_MAX_BYTES });
      return;
    }
    const outcome = replyOutcome(row.turn_id);
    if (outcome === null) return;
    const reply = outcome === 'not_started' ? { text: '', truncated: false } : readAnswer(row);
    queueReply(row, { outcome, ...reply });
  } catch (error) {
    log.warn('http', 'peer reply not queued', { requestId, error: errorText(error) });
  }
}

/** The replies owed for rows whose turn ended while nothing watched it (a restart). */
function sweepOwedReplies(sourceMachineId: string | null): void {
  const rows = getDb().prepare(`SELECT source_machine_id, request_id FROM peer_inbound_requests
    WHERE state = 'started' AND reply_returns = 1 AND reply_queued = 0${sourceMachineId ? ' AND source_machine_id = ?' : ''} LIMIT 200`)
    .all(...(sourceMachineId ? [sourceMachineId] : [])) as Array<{ source_machine_id: string; request_id: string }>;
  for (const row of rows) queueReplyOf(row.source_machine_id, row.request_id);
}

const PULL_LIMIT = 50;

/** POST /peer/v1/replies: drops what the caller confirmed (seq ≤ after), then the events after it. */
export function pullPeerReplies(sourceMachineId: string, after: number): PeerReplyEventV1[] {
  getDb().prepare('DELETE FROM peer_reply_events WHERE source_machine_id = ? AND seq <= ?').run(sourceMachineId, after);
  sweepOwedReplies(sourceMachineId);
  const rows = getDb().prepare('SELECT seq, body FROM peer_reply_events WHERE source_machine_id = ? AND seq > ? ORDER BY seq LIMIT ?')
    .all(sourceMachineId, after, PULL_LIMIT) as Array<{ seq: number; body: string }>;
  return rows.map((row) => ({ ...(JSON.parse(row.body) as Omit<PeerReplyEventV1, 'seq'>), seq: Number(row.seq) }));
}
