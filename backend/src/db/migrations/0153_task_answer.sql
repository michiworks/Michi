-- The whole answer of a finished task, in Markdown, for its page; `result`
-- stays the line its card shows (docs/features/bots.md).
ALTER TABLE tasks ADD COLUMN answer TEXT;
