/**
 * What a saved page's file calls itself: an HTML page's <title> or a Markdown
 * file's first level-one heading, from the first 4 KB of the file, as the
 * Artifacts drawer reads it (artifactTitleFromHead). One read per file and
 * change, kept for the session and shared by every card of that page.
 */
import { useEffect, useState } from 'react';
import { fetchArtifactHead } from '../../../services/api/artifacts';
import { artifactTitleFromHead, artifactTitleSource } from '../artifacts/artifactListModel';

type Answer = 'ok' | 'missing' | 'error';

/** Headings read this session, by workspace and path, with the change they were read at. */
const held = new Map<string, { stamp: number; title: string | null }>();
/** Reads under way, so two cards of one page share one. */
const reading = new Map<string, Promise<Answer>>();

function readHeading(workspaceId: string, path: string, stamp: number, source: 'html' | 'markdown'): Promise<Answer> {
  const key = `${workspaceId}\0${path}`;
  const flight = `${key}\0${stamp}`;
  let read = reading.get(flight);
  if (!read) {
    read = fetchArtifactHead(workspaceId, path)
      .then((head): Answer => {
        // A read of an older change that answers late leaves the newer heading alone.
        if (head.status === 'ok' && !((held.get(key)?.stamp ?? -Infinity) > stamp)) held.set(key, { stamp, title: artifactTitleFromHead(head.text, source) });
        return head.status;
      })
      .finally(() => { reading.delete(flight); });
    reading.set(flight, read);
  }
  return read;
}

/**
 * The heading of the file at `path`, read once `enabled` and again when
 * `stamp` (the page's last change) moves; the last one read shows meanwhile.
 * `title` is null for a file without one, a file that is not HTML or
 * Markdown, or before the read answers. `missing` says the file answered 404;
 * it is asked again the next time a card of it shows, since a file can come back.
 * A read that fails otherwise leaves the title to the caller's fallback until
 * the card shows again or the page changes.
 */
export function usePageHeading(workspaceId: string, path: string | null, stamp: number, enabled: boolean): { title: string | null; missing: boolean } {
  const source = path ? artifactTitleSource(path) : null;
  const key = path ? `${workspaceId}\0${path}` : '';
  // Set when a read answers: the card draws again and takes the held heading.
  const [answer, setAnswer] = useState<{ key: string; stamp: number; missing: boolean } | null>(null);
  useEffect(() => {
    if (!enabled || !path || !source || held.get(key)?.stamp === stamp) return undefined;
    let live = true;
    void readHeading(workspaceId, path, stamp, source).then((status) => {
      if (live && status !== 'error') setAnswer({ key, stamp, missing: status === 'missing' });
    });
    return () => { live = false; };
  }, [enabled, key, path, source, stamp, workspaceId]);
  const missing = !!answer && answer.key === key && answer.stamp === stamp && answer.missing;
  return { title: (key && held.get(key)?.title) || null, missing };
}
