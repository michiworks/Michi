/**
 * The effect log of a script run (workflow_effects, migration 0111) and how
 * a run replays it. Every agent, say, gate, wait, workflow, now and random a
 * script asked for is a row under its content key (runner/keys.ts).
 *
 * `seq` orders the rows the guest was handed: positive seq is delivery
 * order, 1 first, and a replay hands logged results back in that order. A
 * row not handed over yet has a negative seq (-1, -2, … by when it was
 * logged): an effect in flight, one that finished while the guest was busy,
 * or a result a replay left over (parked). Its key still answers when the
 * guest asks for it, and it gets the next positive seq when delivered. now()
 * and random() rows get theirs when recorded: the guest took the value then.
 *
 * Replay (EffectReplay): while logged deliveries remain, the guest may ask
 * only for logged keys, and the next one must be asked before it goes idle;
 * otherwise the run went another way (diverged), and the runner pauses
 * before it starts anything new. Edit-and-continue replays leniently: at the
 * first difference the logged rest is parked, so steps the new script asks
 * again still come from the log.
 */
import type { WorkflowUsage } from 'michi-shared';
import { getDb } from '../../db';
import type { EffectView } from './protocol';

export type EffectKind = 'agent' | 'say' | 'gate' | 'wait' | 'now' | 'random' | 'workflow';
export type EffectStatus = 'pending' | 'running' | 'waiting' | 'completed' | 'failed' | 'skipped' | 'cancelled';

export const SETTLED_EFFECT: ReadonlySet<EffectStatus> = new Set(['completed', 'failed', 'skipped', 'cancelled']);
const SYNC_KINDS: ReadonlySet<EffectKind> = new Set(['now', 'random']);

export interface EffectRow {
  runId: string;
  seq: number;
  key: string;
  kind: EffectKind;
  role: string | null;
  phase: string | null;
  nodeId: string;
  parentNodeId: string | null;
  status: EffectStatus;
  agentRunId: string | null;
  threadNodeId: string | null;
  turnId: string | null;
  /** What the key hashes (prompt, schema, options), as the guest asked it. */
  input: unknown;
  /** Where it shows on the card; null for now and random. */
  view: EffectView | null;
  /** What the guest was handed: completed rows only (now and random: the number). */
  result?: unknown;
  error: string | null;
  usage: WorkflowUsage | null;
  startedAt: number | null;
  endedAt: number | null;
}

export function isSettled(row: Pick<EffectRow, 'status'>): boolean {
  return SETTLED_EFFECT.has(row.status);
}

export function isSyncEffect(row: Pick<EffectRow, 'kind'>): boolean {
  return SYNC_KINDS.has(row.kind);
}

/**
 * What a settled row hands the guest: a result; null for a step that
 * failed or was skipped (agent() and say() return null then); a rejection
 * for a cancelled effect (its branch stops) and a workflow() that failed.
 */
export function deliveryOf(row: EffectRow): { ok: boolean; value: unknown; tokens: number } {
  const tokens = row.usage?.totalTokens ?? 0;
  if (row.status === 'completed') return { ok: true, value: row.result ?? null, tokens };
  if (row.status === 'cancelled') return { ok: false, value: 'cancelled', tokens };
  if (row.kind === 'workflow' || row.kind === 'gate') return { ok: false, value: row.error ?? `${row.kind} failed`, tokens };
  return { ok: true, value: null, tokens };
}

// ---- Storage -------------------------------------------------------------------

interface Row {
  run_id: string; seq: number; key: string; kind: string; role: string | null; phase: string | null; node_id: string;
  parent_node_id: string | null; status: string; agent_run_id: string | null; thread_node_id: string | null; turn_id: string | null;
  request_json: string; result_json: string | null; error: string | null; usage_json: string | null; started_at: number | null; ended_at: number | null;
}

function parse(json: string | null): unknown {
  if (json === null) return undefined;
  try { return JSON.parse(json); } catch { return undefined; }
}

function toRow(row: Row): EffectRow {
  const request = (parse(row.request_json) ?? {}) as { input?: unknown; view?: EffectView | null };
  return {
    runId: row.run_id, seq: row.seq, key: row.key, kind: row.kind as EffectKind, role: row.role, phase: row.phase,
    nodeId: row.node_id, parentNodeId: row.parent_node_id, status: row.status as EffectStatus,
    agentRunId: row.agent_run_id, threadNodeId: row.thread_node_id, turnId: row.turn_id,
    input: request.input ?? null, view: request.view ?? null,
    ...(row.result_json !== null ? { result: parse(row.result_json) } : {}),
    error: row.error, usage: (parse(row.usage_json) as WorkflowUsage | undefined) ?? null,
    startedAt: row.started_at, endedAt: row.ended_at,
  };
}

export type EffectPatch = Partial<Pick<EffectRow, 'status' | 'agentRunId' | 'threadNodeId' | 'turnId' | 'result' | 'error' | 'usage' | 'startedAt' | 'endedAt'>>;

export interface EffectLogStore {
  list(runId: string): EffectRow[];
  insert(row: EffectRow): void;
  update(runId: string, key: string, patch: EffectPatch): void;
  setSeq(runId: string, key: string, seq: number): void;
  remove(runId: string, key: string): void;
  clear(runId: string): void;
}

export class SqliteEffectLogStore implements EffectLogStore {
  list(runId: string): EffectRow[] {
    return (getDb().prepare('SELECT * FROM workflow_effects WHERE run_id = ? ORDER BY seq').all(runId) as unknown as Row[]).map(toRow);
  }

  insert(row: EffectRow): void {
    getDb().prepare(`INSERT INTO workflow_effects (run_id, seq, key, kind, role, phase, node_id, parent_node_id, status, agent_run_id,
        thread_node_id, turn_id, request_json, result_json, error, usage_json, started_at, ended_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      row.runId, row.seq, row.key, row.kind, row.role, row.phase, row.nodeId, row.parentNodeId, row.status, row.agentRunId,
      row.threadNodeId, row.turnId, JSON.stringify({ input: row.input ?? null, view: row.view }),
      row.result === undefined ? null : JSON.stringify(row.result), row.error, row.usage ? JSON.stringify(row.usage) : null,
      row.startedAt, row.endedAt,
    );
  }

  update(runId: string, key: string, patch: EffectPatch): void {
    const columns: string[] = [];
    const values: Array<string | number | null> = [];
    const set = (column: string, value: string | number | null) => { columns.push(`${column} = ?`); values.push(value); };
    if (patch.status !== undefined) set('status', patch.status);
    if (patch.agentRunId !== undefined) set('agent_run_id', patch.agentRunId);
    if (patch.threadNodeId !== undefined) set('thread_node_id', patch.threadNodeId);
    if (patch.turnId !== undefined) set('turn_id', patch.turnId);
    if ('result' in patch) set('result_json', patch.result === undefined ? null : JSON.stringify(patch.result));
    if (patch.error !== undefined) set('error', patch.error);
    if (patch.usage !== undefined) set('usage_json', patch.usage ? JSON.stringify(patch.usage) : null);
    if (patch.startedAt !== undefined) set('started_at', patch.startedAt);
    if (patch.endedAt !== undefined) set('ended_at', patch.endedAt);
    if (columns.length === 0) return;
    getDb().prepare(`UPDATE workflow_effects SET ${columns.join(', ')} WHERE run_id = ? AND key = ?`).run(...values, runId, key);
  }

  setSeq(runId: string, key: string, seq: number): void {
    getDb().prepare('UPDATE workflow_effects SET seq = ? WHERE run_id = ? AND key = ?').run(seq, runId, key);
  }

  remove(runId: string, key: string): void {
    getDb().prepare('DELETE FROM workflow_effects WHERE run_id = ? AND key = ?').run(runId, key);
  }

  clear(runId: string): void {
    getDb().prepare('DELETE FROM workflow_effects WHERE run_id = ?').run(runId);
  }
}

/**
 * A run's log in memory, written through to the store: rows by key, and
 * the next positive and negative seq.
 */
export class EffectLog {
  readonly rows = new Map<string, EffectRow>();
  private maxSeq = 0;
  private minSeq = 0;

  constructor(readonly runId: string, private readonly store: EffectLogStore) {
    this.reload();
  }

  /** Pick up a committed retry while keeping the rows held by live executors. */
  reload(): void {
    this.maxSeq = this.minSeq = 0;
    for (const row of this.store.list(this.runId)) {
      const existing = this.rows.get(row.key);
      if (existing) Object.assign(existing, { result: undefined }, row);
      else this.rows.set(row.key, row);
      this.maxSeq = Math.max(this.maxSeq, row.seq);
      this.minSeq = Math.min(this.minSeq, row.seq);
    }
  }

  get(key: string): EffectRow | undefined {
    return this.rows.get(key);
  }

  /** The seq of the last row delivered. */
  get deliveredSeq(): number {
    return this.maxSeq;
  }

  /** A new row, not delivered yet (now and random: delivered as it is logged). */
  add(row: Omit<EffectRow, 'seq' | 'runId'>): EffectRow {
    const full: EffectRow = { ...row, runId: this.runId, seq: isSyncEffect(row) ? ++this.maxSeq : --this.minSeq };
    this.store.insert(full);
    this.rows.set(full.key, full);
    return full;
  }

  update(row: EffectRow, patch: EffectPatch): void {
    Object.assign(row, patch);
    this.store.update(this.runId, row.key, patch);
  }

  /** The row was handed to the guest: it takes its place in delivery order. */
  delivered(row: EffectRow): void {
    if (row.seq > 0) return;
    row.seq = ++this.maxSeq;
    this.store.setSeq(this.runId, row.key, row.seq);
  }

  /** A logged delivery a replay did not reach in order: out of the order, still answering by key. */
  park(row: EffectRow): void {
    if (row.seq < 0) return;
    row.seq = --this.minSeq;
    this.store.setSeq(this.runId, row.key, row.seq);
  }

  remove(row: EffectRow): void {
    this.rows.delete(row.key);
    this.store.remove(this.runId, row.key);
  }

  /** Recomputes the positive end once rows were parked (park takes the highest first). */
  settleOrder(): void {
    this.maxSeq = Math.max(0, ...[...this.rows.values()].map((row) => row.seq));
  }

  /** Rows of kinds the guest asks for again on replay, settled, in delivery order after `through`. */
  deliveriesAfter(through: number): EffectRow[] {
    return [...this.rows.values()].filter((row) => row.seq > through && !isSyncEffect(row) && isSettled(row)).sort((a, b) => a.seq - b.seq);
  }

  /** now() and random() values a new VM preloads. */
  syncValues(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const row of this.rows.values()) if (isSyncEffect(row) && typeof row.result === 'number') out[row.key] = row.result;
    return out;
  }
}

export type AskOutcome =
  /** A logged delivery the replay hands back in its turn. */
  | 'queued'
  /** A settled row out of the order: handed back once the logged order is through. */
  | 'cached'
  /** Logged and still in flight (or never started): re-attach it. */
  | 'attach'
  | 'new'
  /** The guest asks for something the log lacks while logged deliveries remain. */
  | 'diverged';

export type NextDelivery = { type: 'deliver'; row: EffectRow } | { type: 'diverged'; expected: EffectRow } | { type: 'none' };

/**
 * What a replay hands back and when. `through` is the last seq the VM had
 * when it was snapshotted (0 for a new VM): later logged deliveries come
 * back in order, each once the guest asked for it.
 */
export class EffectReplay {
  private queue: EffectRow[];
  private readonly asked = new Set<string>();
  private readonly cached: EffectRow[] = [];

  constructor(private readonly log: EffectLog, through: number, private readonly lenient: boolean) {
    this.queue = log.deliveriesAfter(through);
  }

  /** Logged deliveries still to come. */
  get remaining(): number {
    return this.queue.length;
  }

  hasAsked(key: string): boolean {
    return this.asked.has(key);
  }

  ask(key: string): AskOutcome {
    this.asked.add(key);
    const row = this.log.get(key);
    if (!row) {
      if (this.queue.length === 0) return 'new';
      if (!this.lenient) return 'diverged';
      this.parkRest();
      return 'new';
    }
    if (!isSettled(row)) return 'attach';
    if (this.queue.includes(row)) return 'queued';
    if (!this.cached.includes(row)) this.cached.push(row);
    return 'cached';
  }

  /** What to hand the guest now that it is idle. */
  next(): NextDelivery {
    const head = this.queue[0];
    if (head) {
      if (this.asked.has(head.key)) {
        this.queue.shift();
        return { type: 'deliver', row: head };
      }
      if (!this.lenient) return { type: 'diverged', expected: head };
      this.parkRest();
    }
    const cached = this.cached.shift();
    return cached ? { type: 'deliver', row: cached } : { type: 'none' };
  }

  /**
   * The user let a diverged run go on (or an edited script differs): the
   * logged deliveries left leave the order. Those the guest asked for come
   * back first, in their old order; the rest answer if it asks for them later.
   */
  parkRest(): void {
    const rest = this.queue;
    this.queue = [];
    for (const row of [...rest].reverse()) this.log.park(row);
    this.log.settleOrder();
    for (const row of rest) if (this.asked.has(row.key) && !this.cached.includes(row)) this.cached.push(row);
  }
}
