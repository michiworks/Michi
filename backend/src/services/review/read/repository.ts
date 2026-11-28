/**
 * Michi's reads in data.db (migration 0124): one row per read, never
 * rewritten, scoped to its owner and, for a source inside a workspace, that
 * workspace (deleting it deletes them). Each source keeps its KEEP_PER_SOURCE
 * newest reads. A row whose JSON no longer parses is skipped, never served.
 */

import { randomUUID } from 'node:crypto';
import type { ReviewReadOrigin } from 'michi-review';
import type { ReviewRead, ReviewSourceRef } from 'michi-shared';
import { getDb } from '../../db';

const KEEP_PER_SOURCE = 5;

export type { ReviewReadOrigin } from 'michi-review';

interface Row { read_json: string }

function workspaceOf(ref: ReviewSourceRef): string | null {
  return ref.kind === 'cr' ? null : ref.workspaceId;
}

function parse(row: Row | undefined): ReviewRead | null {
  if (!row) return null;
  try {
    const value: unknown = JSON.parse(row.read_json);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const read = value as ReviewRead;
    return typeof read.sourceKey === 'string' && Array.isArray(read.findings) && read.brief && typeof read.brief === 'object' ? read : null;
  } catch {
    return null;
  }
}

export function saveReviewRead(ownerUserId: string, ref: ReviewSourceRef, read: ReviewRead, origin: ReviewReadOrigin): void {
  const db = getDb();
  db.prepare(`INSERT INTO review_reads (id, owner_user_id, workspace_id, source_key, revision, mode, origin, read_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    randomUUID(), ownerUserId, workspaceOf(ref), read.sourceKey, read.revision ?? null, read.mode ?? 'full', origin, JSON.stringify(read), read.createdAt,
  );
  db.prepare(`DELETE FROM review_reads WHERE owner_user_id = ? AND source_key = ? AND id NOT IN (
    SELECT id FROM review_reads WHERE owner_user_id = ? AND source_key = ? ORDER BY created_at DESC, rowid DESC LIMIT ?)`)
    .run(ownerUserId, read.sourceKey, ownerUserId, read.sourceKey, KEEP_PER_SOURCE);
}

/** The owner's newest read of a source. */
export function latestReviewRead(ownerUserId: string, sourceKey: string): ReviewRead | null {
  const rows = getDb().prepare(`SELECT read_json FROM review_reads WHERE owner_user_id = ? AND source_key = ?
    ORDER BY created_at DESC, rowid DESC LIMIT ?`).all(ownerUserId, sourceKey, KEEP_PER_SOURCE) as unknown as Row[];
  for (const row of rows) {
    const read = parse(row);
    if (read) return read;
  }
  return null;
}

/** The owner's newest read of any pair of one CR, for an automatic read to start from. */
export function latestCrReviewRead(ownerUserId: string, crId: string): ReviewRead | null {
  const row = getDb().prepare(`SELECT read_json FROM review_reads WHERE owner_user_id = ? AND source_key LIKE ? ESCAPE '\\'
    ORDER BY revision DESC, created_at DESC LIMIT 1`).get(ownerUserId, `cr:${crId.replace(/[\\%_]/g, '\\$&')}:%`) as Row | undefined;
  return parse(row);
}

/** Automatic reads the owner's day has used (a rolling window from `since`). */
export function countAutoReviewReads(ownerUserId: string, since: number): number {
  const row = getDb().prepare(`SELECT COUNT(*) AS n FROM review_reads WHERE owner_user_id = ? AND origin = 'auto' AND created_at >= ?`)
    .get(ownerUserId, since) as { n: number } | undefined;
  return row?.n ?? 0;
}
