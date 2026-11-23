/**
 * Artifacts a page trash or restore changed on the backend (unified pages,
 * docs/features/unified-pages.md): trashing a saved page deletes its Artifact,
 * restoring it registers the Artifact again. The page API reports both
 * (services/api/pages.ts deletePage / restorePage) and the chat store applies
 * them to its workspaces, as it applies artifact events, so @ and the
 * Artifacts list follow without a reload. Rows arrive as the backend sent
 * them; the store maps their ids for the connection.
 */
export interface SavedArtifactChange {
  backendConnectionId: string;
  /** contexts rows the backend registered again. */
  rows: Array<Record<string, unknown>>;
  /** Artifact ids the backend deleted. */
  removedIds: string[];
}

const listeners = new Set<(change: SavedArtifactChange) => void>();

export function subscribeSavedArtifactChanges(listener: (change: SavedArtifactChange) => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function notifySavedArtifactChanges(change: SavedArtifactChange): void {
  if (!change.rows.length && !change.removedIds.length) return;
  for (const listener of listeners) listener(change);
}
