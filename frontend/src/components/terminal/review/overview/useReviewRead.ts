import { useCallback, useEffect, useRef, useState } from 'react';
import { isReviewReadStale, type ReviewReadStatusDto, type ReviewSourceRef } from 'michi-shared';
import { fetchReviewRead, startReviewRead } from '../../../../services/api/reviewReads';

/** How often a running read is asked about. */
export const REVIEW_READ_POLL_MS = 3_000;

export interface ReviewReadState {
  status: ReviewReadStatusDto | null;
  /** A request that failed (the backend unreachable, or it refused to start). */
  error: string | null;
  /** Start a full read now (Re-read, Retry). */
  reread(): void;
}

/**
 * Michi's read of `ref` for the Review pane: the stored one, and a full read started when the Review
 * opens on a source without a read, or with one written before the latest revision. A read that failed
 * is not started again by itself; reread() does. Asks every REVIEW_READ_POLL_MS while one runs.
 */
export function useReviewRead(ref: ReviewSourceRef | null, options: { latestRevision?: number; autoStart?: boolean } = {}): ReviewReadState {
  const { latestRevision, autoStart = true } = options;
  const [status, setStatus] = useState<ReviewReadStatusDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The ref by value, so a caller's new object for the same source asks nothing again.
  const refJson = ref ? JSON.stringify(ref) : null;
  const [generation, setGeneration] = useState(0);
  /** The source reread() asked for; the next run starts a read for it. */
  const rereadFor = useRef<string | null>(null);
  /** Sources a read was started for by opening; opening again only reads what is stored. */
  const openedFor = useRef(new Set<string>());

  useEffect(() => {
    if (!refJson) { setStatus(null); return; }
    const current = JSON.parse(refJson) as ReviewSourceRef;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const start = () => startReviewRead({ ref: current }, controller.signal);
    const poll = async (startNow: boolean) => {
      try {
        let next = startNow ? await start() : await fetchReviewRead(current, controller.signal);
        if (controller.signal.aborted) return;
        const stale = next.read ? isReviewReadStale(next.read, { latestRevision }) : false;
        if (!startNow && autoStart && !openedFor.current.has(refJson) && (next.state === 'none' || (next.state === 'ready' && stale))) {
          openedFor.current.add(refJson);
          next = await start();
          if (controller.signal.aborted) return;
        }
        setStatus(next);
        setError(null);
        if (next.state === 'reading') timer = setTimeout(() => { void poll(false); }, REVIEW_READ_POLL_MS);
      } catch (caught) {
        if (controller.signal.aborted) return;
        setError(caught instanceof Error ? caught.message : String(caught));
      }
    };
    const asked = rereadFor.current === refJson;
    rereadFor.current = null;
    void poll(asked);
    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
    };
  }, [refJson, latestRevision, autoStart, generation]);

  const reread = useCallback(() => {
    rereadFor.current = refJson;
    setGeneration((value) => value + 1);
  }, [refJson]);

  return { status, error, reread };
}
