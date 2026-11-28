import { useEffect, useRef } from 'react';
import { useChatActions, useChatProjects } from '../../state/chatStore';
import { usePrefs } from '../../state/prefs';
import { getElectron } from '../../lib/electronBridge';
import { webUrl, openExternalUrl, outlookMessageId } from '../../services/openUrl';
import { workspaceBackendApiBase } from '../../config/backendConnections';
import { backendFetch } from '../../services/api/backendRequest';
import { connectionIdFromApiUrl } from '../../config/backendIdentity';
import { remoteFirstPainted, whenRemoteFirstPaint } from '../../state/remoteFirstPaint';

export function useLinkOpening() {
  const { activeProject } = useChatProjects();
  const { openBrowserPane } = useChatActions();
  const { prefs } = usePrefs();
  const current = useRef({ activeProject, openBrowserPane, target: prefs.linkOpenTarget });
  current.current = { activeProject, openBrowserPane, target: prefs.linkOpenTarget };

  useEffect(() => {
    const open = async (value: unknown) => {
      const url = webUrl(value);
      if (!url) return;
      const state = current.current;
      const electron = getElectron();
      if (electron?.openOutlookMessage) {
        const itemId = outlookMessageId(url);
        if (itemId) {
          try {
            if (await electron.openOutlookMessage(itemId)) return;
          } catch { /* An unavailable desktop handler falls back to the original message link. */ }
          if (current.current.activeProject?.id !== state.activeProject?.id
            || current.current.activeProject?.activeTreeId !== state.activeProject?.activeTreeId) return;
        }
      }
      if (state.target !== 'external' && state.activeProject && electron?.browserCreate) state.openBrowserPane(url);
      else openExternalUrl(url);
    };
    const onRequest = (event: Event) => {
      event.preventDefault();
      open((event as CustomEvent<{ url: string }>).detail?.url);
    };
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || (event.type === 'click' ? event.button !== 0 : event.button !== 1)) return;
      const anchor = (event.target as Element)?.closest?.('a[href]') as HTMLAnchorElement | null;
      // A surface marked data-handles-links opens its own (the composer: Cmd/Ctrl+click only).
      if (!anchor || anchor.hasAttribute('download') || anchor.closest('[data-handles-links]')) return;
      const raw = anchor.getAttribute('href') ?? '';
      // Relative links, fragments and application navigation keep their existing handlers.
      if (!/^https?:\/\//i.test(raw)) return;
      const url = webUrl(anchor.href);
      if (!url) return;
      event.preventDefault();
      event.stopPropagation();
      if (anchor.dataset.openExternal === 'true') openExternalUrl(url); else open(url);
    };
    window.addEventListener('michi:open-url', onRequest);
    document.addEventListener('click', onClick, true);
    document.addEventListener('auxclick', onClick, true);
    const off = getElectron()?.onOpenUrl?.(value => { void open(value); });
    return () => {
      off?.();
      window.removeEventListener('michi:open-url', onRequest);
      document.removeEventListener('click', onClick, true);
      document.removeEventListener('auxclick', onClick, true);
    };
  }, []);

  const projectId = activeProject?.id;
  const treeId = activeProject?.activeTreeId;
  const connectionId = activeProject?.backendConnectionId;
  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const id = projectId;
    const poll = async () => {
      try {
        if (document.visibilityState === 'visible') {
          const res = await backendFetch(`${workspaceBackendApiBase(id)}/workspaces/${encodeURIComponent(id)}/open-url/claim`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ treeId: treeId ?? null }), signal: controller.signal,
          });
          if (res.ok) {
            const { request } = await res.json();
            const visibleProject = current.current.activeProject;
            if (!controller.signal.aborted && document.visibilityState === 'visible'
              && visibleProject?.id === id && (visibleProject.activeTreeId ?? null) === (treeId ?? null)
              && request?.url) window.dispatchEvent(new CustomEvent('michi:open-url', { detail: { url: request.url } }));
          }
        }
      } catch { /* A disconnected backend must not trigger an external launch or retry a consumed request. */ }
      if (!controller.signal.aborted) timer = setTimeout(poll, 2000);
    };
    // A remote's claim poll starts once its conversation has painted; the barrier is bounded.
    const claimConnection = connectionIdFromApiUrl(workspaceBackendApiBase(id));
    if (remoteFirstPainted(claimConnection)) void poll();
    else void whenRemoteFirstPaint(claimConnection).then(() => { if (!controller.signal.aborted) void poll(); });
    return () => { controller.abort(); clearTimeout(timer); };
  }, [projectId, treeId, connectionId]);
}
