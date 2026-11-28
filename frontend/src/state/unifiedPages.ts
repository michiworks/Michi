/**
 * Whether a backend keeps Artifacts as pages (docs/features/unified-pages.md):
 * its GET /persistence/capabilities says `unifiedPages: 'v1'`, which it does
 * only while Settings › Experimental › Unified pages is on. Every new surface
 * (page viewer for saved pages, page picker, result cards, @page) asks this per
 * connection, so a window connected to an older backend keeps today's UI there.
 * Unknown means no until the probe answers; an answer is kept for a minute.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { fetchPersistenceCapabilities, supportsPinnedNotes, supportsUnifiedPages } from '../services/api/persistence';

const TTL_MS = 60_000;
const answers = new Map<string, { supported: boolean; pinnedNotes: boolean; at: number }>();
const probing = new Map<string, Promise<boolean>>();
const listeners = new Set<() => void>();

function emit() { for (const listener of listeners) listener(); }

function probe(connectionId: string): Promise<boolean> {
  const inFlight = probing.get(connectionId);
  if (inFlight) return inFlight;
  const request = fetchPersistenceCapabilities(connectionId, { configureTransport: false })
    .then((capabilities) => ({ supported: supportsUnifiedPages(capabilities), pinnedNotes: supportsPinnedNotes(capabilities) }),
      () => ({ supported: false, pinnedNotes: false }))
    .then(({ supported, pinnedNotes }) => {
      answers.set(connectionId, { supported, pinnedNotes, at: Date.now() });
      emit();
      return supported;
    })
    .finally(() => { probing.delete(connectionId); });
  probing.set(connectionId, request);
  return request;
}

/** The last answer for a connection, false until one arrives. */
export function unifiedPagesSupported(connectionId: string): boolean {
  return answers.get(connectionId)?.supported ?? false;
}

/**
 * Ask again (after the Experimental switch changes, or a reconnect): the
 * connections asked before are probed now, so a window whose answer was no
 * learns of a yes without waiting for a reload.
 */
export function invalidateUnifiedPages(connectionId?: string): void {
  const asked = connectionId ? [connectionId] : [...answers.keys()];
  if (connectionId) answers.delete(connectionId);
  else answers.clear();
  emit();
  for (const id of asked) void probe(id);
}

export async function backendHasUnifiedPages(connectionId: string): Promise<boolean> {
  const known = answers.get(connectionId);
  if (known && Date.now() - known.at < TTL_MS) return known.supported;
  return probe(connectionId);
}

export function useUnifiedPages(connectionId: string | null | undefined): boolean {
  const supported = useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => (connectionId ? unifiedPagesSupported(connectionId) : false),
  );
  useEffect(() => {
    if (!connectionId) return;
    const known = answers.get(connectionId);
    if (!known || Date.now() - known.at >= TTL_MS) void probe(connectionId);
  }, [connectionId, supported]);
  return supported;
}

/**
 * Whether a saved page's notes on this connection may pin to a spot of the
 * file and be marked done (capability pageNoteAnchors 'v1'); asked with the
 * unified pages probe, false until it answers.
 */
export function usePinnedNotes(connectionId: string | null | undefined): boolean {
  const supported = useUnifiedPages(connectionId);
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => supported && !!connectionId && pinnedNotesSupported(connectionId),
  );
}

/** The last answer on pinned notes for a connection, false until one arrives. */
export function pinnedNotesSupported(connectionId: string): boolean {
  const known = answers.get(connectionId);
  return !!known?.supported && known.pinnedNotes;
}

/** @testonly */
export function resetUnifiedPagesForTests(): void {
  answers.clear();
  probing.clear();
  emit();
}
