/**
 * A script run's VM snapshot (workflow_snapshots, migration 0111): the
 * latest one only, gzipped, written when the guest is idle and deleted when
 * the run ends. A restart restores it when its runner version (the engine's
 * and the prelude's sha256, runner/vmPool.ts runnerVersion) is this build's;
 * otherwise, or when there is none, the run replays its log from the start.
 *
 * A snapshot is the VM's whole linear memory, which only grows: a run that
 * once held a lot of model output keeps a large snapshot. Over 8 MB gzipped
 * it is not kept (and an older one is deleted), and the run replays from
 * the start after a restart.
 */
import { getDb } from '../../db';

export const SNAPSHOT_MAX_BYTES = 8 * 1024 * 1024;

export interface StoredSnapshot {
  runnerVersion: string;
  /** The last effect seq the VM had been handed when it was taken. */
  effectSeq: number;
  bytes: Uint8Array;
  createdAt: number;
}

export interface SnapshotStore {
  /** False when it was too large and the run has none now. */
  save(runId: string, snapshot: StoredSnapshot): boolean;
  load(runId: string): StoredSnapshot | null;
  remove(runId: string): void;
}

export class SqliteSnapshotStore implements SnapshotStore {
  save(runId: string, snapshot: StoredSnapshot): boolean {
    if (snapshot.bytes.byteLength > SNAPSHOT_MAX_BYTES) {
      this.remove(runId);
      return false;
    }
    getDb().prepare(`INSERT INTO workflow_snapshots (run_id, runner_version, effect_seq, bytes, created_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (run_id) DO UPDATE SET runner_version = excluded.runner_version, effect_seq = excluded.effect_seq,
        bytes = excluded.bytes, created_at = excluded.created_at`)
      .run(runId, snapshot.runnerVersion, snapshot.effectSeq, snapshot.bytes, snapshot.createdAt);
    return true;
  }

  load(runId: string): StoredSnapshot | null {
    const row = getDb().prepare('SELECT runner_version, effect_seq, bytes, created_at FROM workflow_snapshots WHERE run_id = ?').get(runId) as
      { runner_version: string; effect_seq: number; bytes: Uint8Array; created_at: number } | undefined;
    if (!row) return null;
    return { runnerVersion: row.runner_version, effectSeq: row.effect_seq, bytes: new Uint8Array(row.bytes), createdAt: row.created_at };
  }

  remove(runId: string): void {
    getDb().prepare('DELETE FROM workflow_snapshots WHERE run_id = ?').run(runId);
  }
}

/** The snapshot a restart can restore: this build's runner version, else none (replay from the start). */
export function usableSnapshot(store: SnapshotStore, runId: string, version: string): StoredSnapshot | null {
  const snapshot = store.load(runId);
  return snapshot && snapshot.runnerVersion === version ? snapshot : null;
}

/** How often an idle guest is snapshotted: at most every `everyMs`, or sooner once `everyEffects` more were delivered. */
export class SnapshotThrottle {
  private lastAt = -Infinity;
  private lastSeq = 0;

  constructor(private readonly everyMs = 5_000, private readonly everyEffects = 5) {}

  due(now: number, seq: number): boolean {
    if (seq <= this.lastSeq) return false;
    return now - this.lastAt >= this.everyMs || seq - this.lastSeq >= this.everyEffects;
  }

  taken(now: number, seq: number): void {
    this.lastAt = now;
    this.lastSeq = seq;
  }

  /** The snapshot was deleted (edit and continue): the next idle point takes one. */
  reset(): void {
    this.lastAt = -Infinity;
    this.lastSeq = 0;
  }
}
