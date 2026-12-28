/**
 * Turn Persistence Core
 *
 * The single source of truth for turn lifecycle business logic
 * (beginTurn / checkpointTurn / finalizeTurn). This module contains
 * ZERO database imports — all DB access goes through the injected
 * `DbPrimitives` interface, so the same logic runs identically on
 * the main Express thread and the database Worker thread.
 *
 * Design decisions (from the prior analysis):
 *  - DbPrimitives.run() returns `{ changes: number }` (not bigint).
 *    Each adapter does `Number(r.changes)` exactly once.
 *  - Each top-level function wraps itself in `db.runInTransaction()`.
 *    Neither adapter implements idempotent nesting — the Worker is
 *    single-threaded serial, and the main thread has no nesting today.
 *  - Pure helpers (SQL constants, assertTurnIdentity, etc.) stay in
 *    `turnPersistence.recipes.ts`. This file imports them.
 *
 * @module turnPersistence.core
 */

import {
  appendBranchOverviewEntry,
  BACKEND_RESTARTED_ERROR,
  clearSpawnPromptFromComposerDraft,
  checkpointTurnContent,
  endBackgroundSubagents,
  isBackgroundSubagentPending,
  CONTINUATION_LOOKBACK,
  continuedTurnId,
  isPersonChatMessage,
  isSilentCollaborationTurn,
  parseBranchOverviewEntries,
  serializeBranchOverviewEntries,
  type ChatStreamEvent,
  type DurableMessage,
  type DurableTurnSnapshot,
  type TurnInputOrigin,
} from 'michi-shared';

import {
  assertTurnIdentity,
  completedWithAnswer,
  durableMessageMetadata,
  MESSAGE_SQL,
  NODE_SQL,
  storedSubagentEnds,
  terminalNodeStatus,
  TURN_SQL,
} from './turnPersistence.recipes';
import { appendTurnStreamEvents, type TurnWriteSnapshot } from './turnStreamEvents';
import { AGENT_RUN_CHAT_RESTARTED, isAgentRunChatTurn } from './agentRunChatIdentity';

// ── DbPrimitives — the kitchen interface ───────────────────────────────────

/**
 * Minimal database operations needed by the turn lifecycle.
 *
 * Each execution environment (main thread / Worker) provides its own
 * implementation. The contract:
 *  - `run()` returns `{ changes: number }` — the adapter coerces bigint.
 *  - `runInTransaction()` uses simple BEGIN/COMMIT; no idempotent nesting.
 *  - Statement caching is the adapter's concern, invisible to core.
 */
export interface DbPrimitives {
  get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T | undefined;
  run(sql: string, ...params: unknown[]): { changes: number };
  all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[];
  runNamed(sql: string, params: Record<string, unknown>): void;
  runInTransaction<T>(fn: () => T): T;
}

// ── Turn row type (DB-agnostic) ────────────────────────────────────────────

/** A plain-object turn row as returned by `SELECT * FROM turns`. */
export type CoreTurnRow = Record<string, unknown>;

// ── Internal helpers ───────────────────────────────────────────────────────

function getTurnRow(db: DbPrimitives, turnId: string): CoreTurnRow | null {
  return db.get<CoreTurnRow>(TURN_SQL.get, turnId) ?? null;
}

function clearPendingSpawnPromptOutbox(db: DbPrimitives, nodeId: string): void {
  const row = db.get<{ composer_draft?: string | null }>(NODE_SQL.getComposerDraft, nodeId);
  const raw = row?.composer_draft;
  if (!raw) return;
  const cleared = clearSpawnPromptFromComposerDraft(raw);
  if (cleared !== undefined) db.run(NODE_SQL.clearComposerDraft, cleared, nodeId, raw);
}

function saveMessageRow(
  db: DbPrimitives,
  msg: {
    id: string;
    node_id: string;
    role: string;
    content: string;
    blocks: string | null;
    tool_calls: string | null;
    metadata: string | null;
    seq: number;
    created_at: number;
    rev?: string | null;
  },
): void {
  db.runNamed(MESSAGE_SQL.upsert, { rev: null, ...msg } as Record<string, unknown>);
}

/**
 * A user message just stored: when a person wrote it (isPersonChatMessage, so
 * a steer they typed counts), in the root or in any branch, it claims a
 * conversation a scheduled run or Michi started (its root's nodes.origin):
 * from then on it is the person's too. A node's first user message claims
 * only in a branch the person opened (NODE_SQL.claimByPersonMessage). Every
 * runtime's turn and steer reach the database here, on the main thread and in
 * the worker alike.
 */
function claimByPersonMessage(db: DbPrimitives, nodeId: string, message: DurableMessage): void {
  if (!isPersonChatMessage(message.metadata)) return;
  // A steer without a time reads 0 (shared steeredUserMessage): it was written now.
  db.run(NODE_SQL.claimByPersonMessage, message.createdAt > 0 ? message.createdAt : Date.now(), nodeId, nodeId, message.id);
}

/**
 * The assistant message to write, with the background-subagent ends its
 * row already holds applied. An end can be stored on the row of a turn
 * still open (endNodeBackgroundSubagents: Stop in the agent's launch turn,
 * a crash or dispose mid-turn), and that turn's projection never hears of
 * it. A stored copy with an outcome is final, so the snapshot's copy still
 * waiting for one takes it (shared endBackgroundSubagents) instead of
 * writing the row back to pending. The row is read only when the snapshot
 * holds such a copy, inside the caller's transaction, so no end can land
 * between this read and the write.
 */
function withStoredSubagentEnds(db: DbPrimitives, snapshot: DurableTurnSnapshot): DurableMessage {
  const message = snapshot.assistantMessage;
  const roster = message.subagents;
  if (!roster?.length) return message;
  const pending = new Set<string>();
  for (const entry of roster) {
    if (entry && typeof entry.sessionId === 'string' && isBackgroundSubagentPending(entry)) pending.add(entry.sessionId);
  }
  if (pending.size === 0) return message;
  const row = db.get<{ metadata: string | null }>(MESSAGE_SQL.getAssistantMetadata, message.id, snapshot.nodeId);
  const ends = storedSubagentEnds(row?.metadata ?? null).filter((end) => pending.has(end.sessionId));
  if (ends.length === 0) return message;
  const subagents = endBackgroundSubagents(roster, ends);
  return subagents === roster ? message : { ...message, subagents };
}

/** Writes the assistant row; returns the bytes of its content and JSON columns. */
function writeAssistantSnapshot(
  db: DbPrimitives,
  snapshot: DurableTurnSnapshot,
  content = snapshot.assistantMessage.content,
): number {
  const message = withStoredSubagentEnds(db, snapshot);
  const blocks = message.blocks.length > 0 ? JSON.stringify(message.blocks) : null;
  const toolCalls = message.toolCalls.length > 0 ? JSON.stringify(message.toolCalls) : null;
  const metadata = durableMessageMetadata(message);
  const result = db.run(
    MESSAGE_SQL.updateAssistant,
    content,
    blocks,
    toolCalls,
    metadata,
    message.id,
    snapshot.nodeId,
  );
  if (result.changes !== 1) {
    throw new Error(`assistant message ${message.id} is missing for turn ${snapshot.turnId}`);
  }
  return [content, blocks, toolCalls, metadata].reduce((bytes, column) => bytes + (column ? Buffer.byteLength(column) : 0), 0);
}

/** Group accepted steering inputs immediately before their existing reply. */
function writeSteeredMessages(db: DbPrimitives, snapshot: DurableTurnSnapshot): void {
  for (const message of snapshot.steeredMessages ?? []) {
    if (db.get('SELECT id FROM messages WHERE id = ?', message.id)) continue;
    const assistant = db.get<{ seq: number }>(
      'SELECT seq FROM messages WHERE id = ? AND node_id = ?', snapshot.assistantId, snapshot.nodeId,
    );
    if (!assistant) throw new Error(`assistant message ${snapshot.assistantId} is missing`);
    db.run('UPDATE messages SET seq = seq + 1 WHERE node_id = ? AND seq >= ?', snapshot.nodeId, assistant.seq);
    saveMessageRow(db, {
      id: message.id, node_id: snapshot.nodeId, role: 'user', content: message.content,
      blocks: null, tool_calls: null, metadata: durableMessageMetadata(message),
      seq: assistant.seq, created_at: message.createdAt,
    });
    claimByPersonMessage(db, snapshot.nodeId, message);
  }
}

export function appendBranchOverviewJournal(db: DbPrimitives, nodeId: string, text: string): void {
  const row = db.get<{ branch_overview?: string | null }>(NODE_SQL.getBranchOverview, nodeId);
  if (!row) return;
  const entries = parseBranchOverviewEntries(row.branch_overview ?? null);
  const next = appendBranchOverviewEntry(entries, text, Date.now());
  if (next === entries) return;
  db.run(NODE_SQL.setBranchOverview, serializeBranchOverviewEntries(next), nodeId);
}

function writeTurnNodeProjection(
  db: DbPrimitives,
  snapshot: DurableTurnSnapshot,
  terminal: boolean,
): void {
  const metadata = snapshot.nodeMetadata;
  if (metadata.title) {
    db.run(NODE_SQL.setTitleIfEmpty, metadata.title, snapshot.nodeId);
  }
  if (metadata.followUps !== undefined) {
    db.run(NODE_SQL.setFollowUps, JSON.stringify(metadata.followUps), snapshot.assistantId, snapshot.nodeId);
  }
  if (terminal && metadata.branchOverview) {
    appendBranchOverviewJournal(db, snapshot.nodeId, metadata.branchOverview);
  }
  db.run(
    NODE_SQL.setTurnProjection,
    terminal ? terminalNodeStatus(snapshot) : 'streaming',
    snapshot.turnId,
    snapshot.lastAppliedSeq,
    snapshot.nodeId,
  );
}

// ── Public core functions ──────────────────────────────────────────────────

/**
 * Insert deterministic provisional messages and the turn receipt atomically.
 * Idempotent: replaying the same turnId returns the existing row.
 */
export function coreBeginTurn(db: DbPrimitives, snapshot: DurableTurnSnapshot): CoreTurnRow {
  return db.runInTransaction(() => beginTurnRows(db, snapshot, { consumesComposerOutbox: true }));
}

/**
 * coreBeginTurn's writes, inside the caller's transaction. A turn that is
 * the user's (or an agent's) prompt consumes the node's pending spawn-prompt
 * outbox; a posted message (coreBeginAndFinalizeTurn) is nobody's prompt and
 * leaves the composer draft alone.
 */
function beginTurnRows(
  db: DbPrimitives,
  snapshot: DurableTurnSnapshot,
  opts: { consumesComposerOutbox: boolean },
): CoreTurnRow {
  const existing = getTurnRow(db, snapshot.turnId);
  if (existing) {
    assertTurnIdentity(
      existing as { node_id: unknown; assistant_message_id: unknown; user_message_id: unknown },
      snapshot,
    );
    if (opts.consumesComposerOutbox) clearPendingSpawnPromptOutbox(db, snapshot.nodeId);
    return existing;
  }

  const node = db.get<{ id: string; workspace_id: string; purged_at: number | null }>(
    'SELECT id, workspace_id, purged_at FROM nodes WHERE id = ? AND purged_at IS NULL',
    snapshot.nodeId,
  );
  if (!node) throw new Error(`node ${snapshot.nodeId} does not exist`);
  if (node.workspace_id !== snapshot.workspaceId) {
    throw new Error(`node ${snapshot.nodeId} does not belong to workspace ${snapshot.workspaceId}`);
  }

  if (opts.consumesComposerOutbox) clearPendingSpawnPromptOutbox(db, snapshot.nodeId);
  // The previous reply's follow-ups end with it. A turn that ends without
  // its own (an error, a cancel) must not bring them back on hydration; a
  // post's own chips are written by its finalize, in the same transaction.
  db.run(NODE_SQL.setFollowUps, null, null, snapshot.nodeId);

  const max = db.get<{ seq: number }>(MESSAGE_SQL.maxSeq, snapshot.nodeId);
  let seq = (max?.seq ?? -1) + 1;

  if (snapshot.userMessage) {
    const binding = db.get<{ runtime: string | null; provider: string | null; model: string | null }>(
      'SELECT runtime_id AS runtime, provider_id AS provider, model_id AS model FROM nodes WHERE id = ?', snapshot.nodeId);
    const message = binding?.runtime && binding.model ? {
      ...snapshot.userMessage, metadata: { ...snapshot.userMessage.metadata,
        modelSelection: { runtime: binding.runtime, provider: binding.provider ?? undefined, model: binding.model } },
    } : snapshot.userMessage;
    saveMessageRow(db, {
      id: snapshot.userMessage.id,
      node_id: snapshot.nodeId,
      role: 'user',
      content: snapshot.userMessage.content,
      blocks: null,
      tool_calls: null,
      metadata: durableMessageMetadata(message),
      seq: seq++,
      created_at: snapshot.userMessage.createdAt,
    });
    claimByPersonMessage(db, snapshot.nodeId, snapshot.userMessage);
  }

  saveMessageRow(db, {
    id: snapshot.assistantMessage.id,
    node_id: snapshot.nodeId,
    role: 'assistant',
    content: snapshot.assistantMessage.content,
    blocks: null,
    tool_calls: null,
    metadata: durableMessageMetadata(snapshot.assistantMessage),
    seq,
    created_at: snapshot.assistantMessage.createdAt,
  });

  const now = Date.now();
  db.run(
    TURN_SQL.insert,
    snapshot.turnId,
    snapshot.nodeId,
    snapshot.userMessage?.id ?? null,
    snapshot.assistantId,
    snapshot.lastAppliedSeq,
    snapshot.startedAt,
    now,
  );

  writeTurnNodeProjection(db, snapshot, false);
  db.run(`UPDATE trees SET last_active_at = MAX(last_active_at, ?)
    WHERE id = (SELECT tree_id FROM nodes WHERE id = ?)`, snapshot.startedAt, snapshot.nodeId);
  return getTurnRow(db, snapshot.turnId)!;
}

/** What coreCheckpointTurn did. */
export interface CoreCheckpointResult {
  turn: CoreTurnRow;
  /**
   * Bytes of the assistant row it rewrote (content, blocks, tool calls,
   * metadata) and of the stream events it added (turnStreamEvents.ts), which
   * pace the turn's next checkpoint; null when it wrote nothing.
   */
  payloadBytes: number | null;
}

/**
 * Persist a bounded partial snapshot without marking the turn terminal.
 * No-op if the snapshot's seq is not ahead of the stored watermark.
 */
export function coreCheckpointTurn(db: DbPrimitives, snapshot: TurnWriteSnapshot): CoreCheckpointResult {
  return db.runInTransaction(() => {
    const row = getTurnRow(db, snapshot.turnId);
    if (!row) throw new Error(`turn ${snapshot.turnId} has not begun`);
    assertTurnIdentity(
      row as { node_id: unknown; assistant_message_id: unknown; user_message_id: unknown },
      snapshot,
    );
    if (row.status !== 'active' || snapshot.lastAppliedSeq < (row.last_seq as number)) return { turn: row, payloadBytes: null };

    writeSteeredMessages(db, snapshot);
    const payloadBytes = writeAssistantSnapshot(db, snapshot, checkpointTurnContent(snapshot))
      + appendTurnStreamEvents(db, snapshot);
    writeTurnNodeProjection(db, snapshot, false);

    const now = Date.now();
    db.run(TURN_SQL.updateCheckpoint, snapshot.lastAppliedSeq, now, now, snapshot.turnId);
    return { turn: getTurnRow(db, snapshot.turnId)!, payloadBytes };
  });
}

/**
 * Atomically materialize the canonical terminal snapshot.
 * Throws if the snapshot is still 'active' (caller must set a terminal status).
 */
export function coreFinalizeTurn(db: DbPrimitives, snapshot: TurnWriteSnapshot): CoreTurnRow {
  if (snapshot.status === 'active') {
    throw new Error(`turn ${snapshot.turnId} cannot finalize while active`);
  }
  return db.runInTransaction(() => finalizeTurnRows(db, snapshot, { recordsCompletion: true }));
}

/**
 * coreFinalizeTurn's writes, inside the caller's transaction. A turn that
 * ran records the node's completion facts; a posted message
 * (coreBeginAndFinalizeTurn) does not: the Companion's own unread badge and
 * notices (companion/notices.ts, an `agent:chat` update) report a post
 * (DESIGN-v2 §3.3, §3.8), so no completion record is made for it.
 */
function finalizeTurnRows(
  db: DbPrimitives,
  snapshot: TurnWriteSnapshot,
  opts: { recordsCompletion: boolean },
): CoreTurnRow {
  const row = getTurnRow(db, snapshot.turnId);
  if (!row) throw new Error(`turn ${snapshot.turnId} has not begun`);
  assertTurnIdentity(
    row as { node_id: unknown; assistant_message_id: unknown; user_message_id: unknown },
    snapshot,
  );
  if (row.status !== 'active') {
    if (row.status !== snapshot.status) {
      throw new Error(`turn ${snapshot.turnId} is already finalized as ${row.status}`);
    }
    return row;
  }

  writeSteeredMessages(db, snapshot);
  writeAssistantSnapshot(db, snapshot);
  writeTurnNodeProjection(db, snapshot, true);

  const now = Date.now();
  const completedAt = snapshot.completedAt ?? now;
  // Startup recovery writes receipts directly; shutdown may finalize here with the same marker.
  if (snapshot.error !== BACKEND_RESTARTED_ERROR && snapshot.error !== AGENT_RUN_CHAT_RESTARTED) {
    db.run(`UPDATE trees SET last_active_at = MAX(last_active_at, ?)
      WHERE id = (SELECT tree_id FROM nodes WHERE id = ?)`, completedAt, snapshot.nodeId);
  }
  const input = turnInputOrigin(db, row.user_message_id, snapshot);
  // The node's completion facts (unread, attention) commit with the receipt,
  // so a completion no window saw still counts after a reload. A silent
  // collaboration turn (shared collaborationTurn.ts) is none: agents handed
  // work to each other, and none of it was shown to the user.
  if (opts.recordsCompletion && completedWithAnswer(snapshot) && !silentCollaborationTurn(db, snapshot, input)) {
    db.run(NODE_SQL.recordCompletion, completedAt, snapshot.turnId, snapshot.nodeId);
  }
  let completionSeq: number | null = null;
  const scheduledInput = input?.scheduledJobId;
  if (snapshot.status === 'completed' && row.user_message_id !== null && !scheduledInput && !isAgentRunChatTurn(snapshot.turnId)) {
    // Resolve the CURRENT workspace: a node may have moved since this turn began.
    const node = db.get<{ workspace_id: string }>('SELECT workspace_id FROM nodes WHERE id = ?', snapshot.nodeId);
    if (!node) throw new Error(`node ${snapshot.nodeId} does not exist`);
    const key = `conversation_completion_seq:${node.workspace_id}`;
    const counter = db.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', key);
    const previous = counter ? Number(counter.value) : 0;
    if (!Number.isSafeInteger(previous) || previous < 0 || previous === Number.MAX_SAFE_INTEGER) {
      throw new Error('Invalid conversation completion counter');
    }
    completionSeq = previous + 1;
    db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, String(completionSeq));
  }
  db.run(
    TURN_SQL.finalize,
    snapshot.status,
    snapshot.lastAppliedSeq,
    snapshot.stopReason ?? null,
    snapshot.error ?? null,
    now,
    completedAt,
    now,
    completionSeq,
    snapshot.turnId,
  );
  // The stored `done` carries the completion facts this transaction committed,
  // as ChatHub's live `done` does (withCompletionFacts), so a replay counts the same.
  if (snapshot.streamEvents?.length) {
    const node = db.get<{ completion_seq: unknown; seen_completion_seq: unknown }>(
      'SELECT completion_seq, seen_completion_seq FROM nodes WHERE id = ?', snapshot.nodeId,
    );
    const facts = typeof node?.completion_seq === 'number' && typeof node.seen_completion_seq === 'number'
      ? { nodeCompletionSeq: node.completion_seq, nodeSeenCompletionSeq: node.seen_completion_seq }
      : null;
    appendTurnStreamEvents(db, {
      ...snapshot,
      streamEvents: snapshot.streamEvents.map(event => event.event === 'done' && facts
        ? { ...event, data: { ...event.data, ...facts } } as ChatStreamEvent
        : event),
    });
  }
  return getTurnRow(db, snapshot.turnId)!;
}

const hasText = (value: unknown): value is string => typeof value === 'string' && value !== '';

/**
 * isSilentCollaborationTurn for this turn. A continuation Michi sent is
 * classified as the turn it continued, read from the stored rows.
 */
function silentCollaborationTurn(db: DbPrimitives, snapshot: DurableTurnSnapshot, input: TurnInputOrigin | null): boolean {
  let origin = input;
  for (let hops = 0; hops < CONTINUATION_LOOKBACK; hops += 1) {
    const from = continuedTurnId(origin);
    if (!from) break;
    origin = continuedInput(db, from, snapshot.nodeId);
  }
  return isSilentCollaborationTurn({
    input: origin,
    steered: snapshot.steeredMessages?.map((message) => message.metadata),
    toolCalls: snapshot.assistantMessage.toolCalls,
  });
}

/**
 * The fields of the turn's user message that say who started it
 * (collaborationTurn.ts): the snapshot's, else the stored row's. Null for a
 * turn without one (the runtime began it).
 */
function turnInputOrigin(db: DbPrimitives, userMessageId: unknown, snapshot: DurableTurnSnapshot): TurnInputOrigin | null {
  if (userMessageId === null || userMessageId === undefined) return null;
  const stored = storedInput(db, userMessageId, snapshot.nodeId);
  const live = snapshot.userMessage?.metadata;
  return {
    threadMessage: live?.threadMessage ?? stored.threadMessage,
    scheduledJobId: live?.scheduledJobId || stored.scheduledJobId,
    companionSend: live?.companionSend ?? stored.companionSend,
    autoContinue: live?.autoContinue ?? stored.autoContinue,
  };
}

/** The input of an earlier turn of the node, as stored; null when it is not there or had no user message. */
function continuedInput(db: DbPrimitives, turnId: string, nodeId: string): TurnInputOrigin | null {
  const turn = db.get<{ user_message_id: unknown }>('SELECT user_message_id FROM turns WHERE turn_id = ? AND node_id = ?', turnId, nodeId);
  return turn?.user_message_id === null || turn?.user_message_id === undefined ? null : storedInput(db, turn.user_message_id, nodeId);
}

/** The stored user message's fields that say who started its turn. */
function storedInput(db: DbPrimitives, userMessageId: unknown, nodeId: string): TurnInputOrigin {
  const stored = db.get<{ thread_message: unknown; scheduled_job_id: unknown; companion_send: unknown; auto_continue: unknown }>(
    `SELECT json_extract(j, '$.threadMessage') AS thread_message, json_extract(j, '$.scheduledJobId') AS scheduled_job_id,
       json_extract(j, '$.companionSend') AS companion_send, json_extract(j, '$.autoContinue') AS auto_continue
     FROM (SELECT CASE WHEN json_valid(metadata) THEN metadata ELSE '{}' END AS j FROM messages WHERE id = ? AND node_id = ?)`,
    userMessageId, nodeId,
  );
  return {
    threadMessage: storedObject(stored?.thread_message),
    scheduledJobId: hasText(stored?.scheduled_job_id) ? stored.scheduled_job_id : undefined,
    companionSend: stored?.companion_send ?? undefined,
    autoContinue: storedObject(stored?.auto_continue),
  };
}

/** A JSON object json_extract returned as text; undefined for anything else. */
function storedObject(value: unknown): unknown {
  if (typeof value !== 'string') return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
}

/** What coreBeginAndFinalizeTurn did: `posted` wrote the turn; otherwise it was already there. */
export type CoreBeginAndFinalizeResult =
  | { posted: true; turn: CoreTurnRow }
  /** `turn` is null when the message exists without a turn of its own (posted before posts had turns). */
  | { posted: false; turn: CoreTurnRow | null };

/**
 * Begin and finalize a turn that is complete before anyone sees it, in ONE
 * transaction: a message Michi posts into a conversation (chatHub
 * .postSelfMessage, DESIGN-v2 §3.3). The rows a begin writes (the assistant
 * message at MAX(seq)+1, the turn receipt, the node projection) and the
 * terminal ones a finalize writes (content, follow_ups, the node's status
 * and applied watermark) commit together or not at all, so a crash never
 * leaves the conversation with an active turn that boot recovery would turn
 * into an error with Retry/Resume. The composer draft is left alone: a post
 * is nobody's prompt.
 *
 * Idempotent, writing nothing: a turn already finalized with the same
 * identity and status, or a message of that id already in this node (one
 * written directly, as first-run narration was before it moved onto posts).
 * Throws for an active snapshot, for an id a turn or message of another
 * identity or node holds, and for a turn of that id still active (which only
 * a begin of its own could have left).
 */
export function coreBeginAndFinalizeTurn(db: DbPrimitives, snapshot: TurnWriteSnapshot): CoreBeginAndFinalizeResult {
  if (snapshot.status === 'active') {
    throw new Error(`turn ${snapshot.turnId} cannot be posted while active`);
  }
  return db.runInTransaction((): CoreBeginAndFinalizeResult => {
    const existing = getTurnRow(db, snapshot.turnId);
    if (existing) {
      assertTurnIdentity(
        existing as { node_id: unknown; assistant_message_id: unknown; user_message_id: unknown },
        snapshot,
      );
      if (existing.status !== snapshot.status) {
        throw new Error(`turn ${snapshot.turnId} already exists as ${existing.status}`);
      }
      return { posted: false, turn: existing };
    }
    const message = db.get<{ node_id: string; role: string }>(
      'SELECT node_id, role FROM messages WHERE id = ?', snapshot.assistantId,
    );
    if (message) {
      if (message.node_id !== snapshot.nodeId || message.role !== 'assistant') {
        throw new Error(`message ${snapshot.assistantId} belongs to another conversation`);
      }
      return { posted: false, turn: null };
    }
    beginTurnRows(db, snapshot, { consumesComposerOutbox: false });
    return { posted: true, turn: finalizeTurnRows(db, snapshot, { recordsCompletion: false }) };
  });
}
