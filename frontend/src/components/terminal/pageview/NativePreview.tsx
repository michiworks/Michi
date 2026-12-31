import { useEffect, useMemo, useRef } from 'react';
import { pageBlockName, type PageDirectoryEntry, type PageDto } from 'michi-shared';
import { fetchPage } from '../../../services/api/pages';
import { loadResource, useResource } from '../../../state/pages/resourceCache';
import { pageResourceKey } from '../../../state/pages/usePage';
import { SkeletonList } from '../../ui/Loading';
import './pageEntries.css';

/** Lines of a native page the preview shows. */
const PREVIEW_LINES = 5;

/** A native page's first lines, read once into the page cache the viewer shares. */
export function NativePreview({ entry, backendConnectionId }: { entry: Pick<PageDirectoryEntry, 'id' | 'workspaceId'>; backendConnectionId: string }) {
  const key = pageResourceKey(backendConnectionId, entry.workspaceId, entry.id);
  const snapshot = useResource<PageDto>(key);
  // Once per page shown (this component is keyed by page): a failed read stays failed until it shows again.
  const asked = useRef(false);
  const held = snapshot.data !== null;
  useEffect(() => {
    if (asked.current || held) return;
    asked.current = true;
    void loadResource(key, () => fetchPage(entry.id, { backendConnectionId, workspaceId: entry.workspaceId }));
  }, [backendConnectionId, entry.id, entry.workspaceId, held, key]);
  const lines = useMemo(() => (snapshot.data?.blocks ?? []).flatMap((block) => {
    const name = pageBlockName(block, 120);
    return name ? [name] : [];
  }).slice(0, PREVIEW_LINES), [snapshot.data]);
  if (!snapshot.data) {
    if (snapshot.status === 'error') return <div className="pg-preview__lines" role="status">No preview</div>;
    return <SkeletonList rows={PREVIEW_LINES} label="Loading preview…" slowAfterMs={false} />;
  }
  return (
    <div className="pg-preview__lines">
      {lines.length ? lines.map((line, index) => <p key={index}>{line}</p>) : <p className="pg-preview__empty">This page is empty.</p>}
    </div>
  );
}
