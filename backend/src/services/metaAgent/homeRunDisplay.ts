const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** A block's name in the overview: its title, else a heading, never its first words. */
function blockName(value: unknown): string | null {
  const block = record(value);
  if (!block) return null;
  if (typeof block.title === 'string' && block.title.trim()) return block.title.trim();
  if (typeof block.text !== 'string') return null;
  const heading = /^#{1,6}\s+(.+)$/m.exec(block.text)?.[1] ?? (block.type === 'heading' ? block.text.split('\n')[0] : null);
  return heading?.trim() || null;
}

/** Keep all distinct names for the write count; the overview truncates only its display. */
export function homeRunWrittenBlocks(value: unknown): string[] {
  const result = record(value);
  if (!result) return [];
  const names = new Set<string>();
  for (const changes of [result.applied, result.proposed]) {
    if (!Array.isArray(changes)) continue;
    for (const value of changes) {
      const change = record(value);
      if (!change) continue;
      const after = record(change.after);
      const before = record(change.before);
      const snapshot = after?.kind === 'block' && after.exists ? after
        : before?.kind === 'block' && before.exists ? before : null;
      const name = snapshot ? blockName(snapshot.block) : null;
      if (name) names.add(name);
    }
  }
  return [...names];
}

export function homeRunWrittenBlocksFromJson(resultJson: string | null): string[] {
  try { return homeRunWrittenBlocks(resultJson ? JSON.parse(resultJson) : null); } catch { return []; }
}

/** null means an old or invalid projection needs one bounded compatibility read. */
export function parseHomeRunWrittenBlocks(projectionJson: string | null): string[] | null {
  if (projectionJson === null) return null;
  try {
    const names: unknown = JSON.parse(projectionJson);
    return Array.isArray(names) && names.every((name) => typeof name === 'string' && name.length > 0 && name === name.trim())
      ? [...new Set(names as string[])] : null;
  } catch { return null; }
}
