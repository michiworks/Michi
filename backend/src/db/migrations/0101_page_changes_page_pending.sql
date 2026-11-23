-- A page's pending suggestions (services/pages/repository.ts pendingCount and pendingProposalCount, read for
-- every page and home a discovery or a page load shows): without this index each count looked up every past
-- change of the page through its row, 941 of them for one workspace home, most with large JSON columns.
CREATE INDEX IF NOT EXISTS idx_page_changes_page_pending ON page_changes(page_id, seq) WHERE proposal_state='pending';
