-- Unified pages (docs/features/unified-pages.md): every Artifact is a page in
-- the `saved` collection (services/pages/savedPages.ts). contexts.page_id names
-- the Artifact's page, at most one row per page; pages.collection keeps saved
-- pages out of Spaces, sidebar trees, the per-turn page list and upkeep.
-- Additive only: a backend that predates them ignores both columns.
ALTER TABLE contexts ADD COLUMN page_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_contexts_page ON contexts(page_id) WHERE page_id IS NOT NULL;
ALTER TABLE pages ADD COLUMN collection TEXT CHECK(collection IS NULL OR collection = 'saved');
CREATE INDEX IF NOT EXISTS idx_pages_collection ON pages(workspace_id, collection, updated_at);
