import { getDb } from '../db';

// Keep bind counts bounded even when an owner has hundreds of homes.
const PAGE_BATCH_SIZE = 400;

/** Per-page counts for already-authorized pages, including their referenced databases. */
export function pendingProposalCounts(pageIds: readonly string[]): Map<string, number> {
  const ids = [...new Set(pageIds)];
  const counts = new Map(ids.map((id) => [id, 0]));
  for (let offset = 0; offset < ids.length; offset += PAGE_BATCH_SIZE) {
    const batch = ids.slice(offset, offset + PAGE_BATCH_SIZE);
    const rows = getDb().prepare(`WITH requested(page_id) AS (VALUES ${batch.map(() => '(?)').join(',')}),
      pending(page_id,change_id) AS (
        SELECT r.page_id,c.id FROM requested r JOIN page_changes c ON c.page_id=r.page_id
          WHERE c.proposal_state='pending'
        UNION
        SELECT r.page_id,c.id FROM requested r
          JOIN page_database_refs ref ON ref.page_id=r.page_id
          JOIN page_changes c ON c.database_id=ref.database_id
          WHERE c.proposal_state='pending'
      )
      SELECT page_id,COUNT(*) AS count FROM pending GROUP BY page_id`).all(...batch) as Array<{ page_id: string; count: number }>;
    for (const row of rows) counts.set(row.page_id, row.count);
  }
  return counts;
}
