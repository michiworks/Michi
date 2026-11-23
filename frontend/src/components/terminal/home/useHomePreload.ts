import { useEffect } from 'react';
import { useBackendScope } from '../../../hooks/useBackendScope';
import { preloadHomeCards } from '../../../state/homeCards/useHomeCards';
import { useHomeRecommendations } from '../../../state/prefs';

type ChatHomeDocumentModule = typeof import('./ChatHomeDocument');

let documentModule: ChatHomeDocumentModule | null = null;
let documentLoad: Promise<ChatHomeDocumentModule> | null = null;

/** The chunk of a Home that is a page (ChatHomeDocument), loaded once. */
export function loadChatHomeDocument(): Promise<ChatHomeDocumentModule> {
  documentLoad ??= import('./ChatHomeDocument').then(
    (module) => (documentModule = module),
    (error: unknown) => { documentLoad = null; throw error; },
  );
  return documentLoad;
}

/** That chunk if it is here already: Home then renders it without a loading fallback. */
export function loadedChatHomeDocument(): ChatHomeDocumentModule | null {
  return documentModule;
}

/** After the workspace is up: the visible thread and the boot's own reads go first. */
const HOME_PRELOAD_DELAY_MS = 1500;

/**
 * Get Home ready while it is not on screen (`enabled`): read its greeting and
 * cards once per backend, and load its page chunk when Home is a page, so its
 * first visit shows them at once instead of placeholders.
 */
export function useHomePreload(enabled: boolean): void {
  const { base, connectionId, key } = useBackendScope();
  const recommendations = useHomeRecommendations();
  useEffect(() => {
    // Without recommendations Home shows its plain hero: nothing to read.
    if (!enabled || !recommendations) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void preloadHomeCards(base, connectionId, key, controller.signal).then((cards) => {
        if (controller.signal.aborted || cards?.contentMode !== 'page' || !cards.contentPage) return;
        void loadChatHomeDocument().catch(() => {});
      });
    }, HOME_PRELOAD_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [enabled, recommendations, base, connectionId, key]);
}
