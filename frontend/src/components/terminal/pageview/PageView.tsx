/**
 * The viewer of a saved page (docs/features/unified-pages.md): the Artifact's
 * file fills the pane as that file (HTML runs, Markdown reads, an image shows
 * whole, a link or any other file offers its action), under a slim bar with
 * its kind, where it lives, Markdown's Source switch, the Notes panel and full
 * screen. PagePane renders it for pages in the `saved` collection; every
 * other page keeps PagePane's document (plan D8).
 *
 * Full screen lays the same viewer over the whole window in one frame, as a
 * pane zoom swaps tracks (TR-41: a view switch), so a running HTML page keeps
 * its state. While it is up the viewer acts modal (TR-43): focus stays in it,
 * Esc or the bar's button ends it, and the window layer (--z-window) keeps
 * its tooltips, menus, dialogs and toasts above it. Phones have no full
 * screen: the viewer already fills theirs.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { pageKindOf, savedPageSource, type PageDto, type PageKind } from 'michi-shared';
import type { PagePaneItem } from '../../../state/paneItems';
import type { UsePageResult } from '../../../state/pages/usePage';
import { useChatNodesSnapshot } from '../../../state/chatStore';
import { leaveOverlaysEvent } from '../../../state/appEvents';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { getElectron } from '../../../lib/electronBridge';
import { isImeComposing } from '../../../lib/ime';
import { useOverlayFocus } from '../../ui/useOverlayFocus';
import { HoverTip } from '../../ui/Popover';
import { MENU_LAYER_SELECTOR } from '../escapeLayers';
import PanePath from '../PanePath';
import { MaximizeIcon, MinimizeIcon } from '../icons';
import { ResourceBody } from './ResourceBody';
import { PageNotes, savedPageNotes } from './PageNotes';
import './pageview.css';

const PAGE_KIND_LABEL: Record<PageKind, string> = {
  html: 'HTML', markdown: 'Markdown', image: 'Image', file: 'File', link: 'Link', page: 'Page',
};

export default function PageView({ item, page, state, readOnlyReason }: {
  item: PagePaneItem;
  /** The loaded saved page. */
  page: PageDto;
  /** The pane's usePage(), which PagePane read the page with. */
  state: Pick<UsePageResult, 'apply' | 'error'>;
  /** Why the page cannot be written here, worded as PagePane words it; null when it can. */
  readOnlyReason: string | null;
}) {
  const nodes = useChatNodesSnapshot();
  const phone = usePhoneLayout();
  const viewRef = useRef<HTMLElement>(null);
  const notesButtonRef = useRef<HTMLButtonElement>(null);
  const notesId = useId();
  const [notesOpen, setNotesOpen] = useState(false);
  const [markdownSource, setMarkdownSource] = useState(false);
  const [missing, setMissing] = useState(false);
  const [fullscreenOn, setFullscreen] = useState(false);
  const fullscreen = fullscreenOn && !phone;

  useOverlayFocus({ open: fullscreen, panelRef: viewRef });
  // A notification's click opens its target where this lies.
  useEffect(() => (fullscreen ? leaveOverlaysEvent.subscribe(() => setFullscreen(false)) : undefined), [fullscreen]);
  useEffect(() => {
    if (!fullscreen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isImeComposing(event)) return;
      const view = viewRef.current;
      const target = event.target instanceof Node ? event.target : null;
      if (!view || (target && target !== document.body && !view.contains(target))) return;
      // A menu, list or dialog open over the viewer takes its Esc first (escapeLayers.ts).
      if (Array.from(document.querySelectorAll(MENU_LAYER_SELECTOR)).some((layer) => layer !== view)) return;
      event.preventDefault();
      setFullscreen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullscreen]);

  const conversationTitle = useCallback((nodeId: string) => nodes[nodeId]?.title, [nodes]);
  // The panel's × goes with the panel; focus returns to what opened it (TR-03).
  const closeNotes = useCallback(() => {
    setNotesOpen(false);
    notesButtonRef.current?.focus({ preventScroll: true });
  }, []);
  const source = savedPageSource(page);
  const kind = pageKindOf(page);
  const notes = savedPageNotes(page);
  const title = page.title || 'Untitled page';
  const readOnly = readOnlyReason !== null;

  return (
    <section
      ref={viewRef}
      className="pv-view"
      aria-label={title}
      {...(fullscreen ? { role: 'dialog', 'aria-modal': true } : {})}
      data-kind={kind}
      data-fullscreen={fullscreen || undefined}
      data-window-inset={fullscreen && getElectron() !== null ? '' : undefined}
      data-native-page-pane=""
      data-saved-page=""
      data-page-id={item.pageId}
      data-workspace-id={item.workspaceId}
      data-backend-connection-id={item.backendConnectionId}
    >
      <header className="pv-bar">
        <span className="pv-kind" data-kind={kind}>{PAGE_KIND_LABEL[kind]}</span>
        {fullscreen && <strong className="pv-bar__title" title={title}>{title}</strong>}
        {source?.kind === 'file' ? <PanePath path={source.path} />
          : <span className="pv-bar__where" title={source?.url}>{source?.url}</span>}
        {kind === 'markdown' && !missing && (
          <button type="button" className={`t-text-btn${markdownSource ? ' is-active' : ''}`} aria-pressed={markdownSource}
            onClick={() => setMarkdownSource((on) => !on)}>Source</button>
        )}
        <button ref={notesButtonRef} type="button" className={`t-text-btn${notesOpen ? ' is-active' : ''}`} aria-expanded={notesOpen}
          aria-controls={notesOpen ? notesId : undefined} onClick={() => setNotesOpen((open) => !open)}>
          Notes{notes.length > 0 && <>{' '}<span className="pv-bar__count">{notes.length}</span></>}
        </button>
        {!phone && (
          <HoverTip label={fullscreen ? 'Exit full screen' : 'Full screen'} kbd={fullscreen ? 'Esc' : undefined}>
            <button type="button" className="t-icon-btn" aria-label={fullscreen ? 'Exit full screen' : 'Full screen'}
              onClick={() => setFullscreen((on) => !on)}>
              {fullscreen ? <MinimizeIcon /> : <MaximizeIcon />}
            </button>
          </HoverTip>
        )}
      </header>
      {readOnlyReason && <p className="pv-notice" role="status">{readOnlyReason}</p>}
      {state.error && <p className="pv-notice" role="alert">{state.error}</p>}
      <div className="pv-main">
        <div className="pv-split">
          <div className="pv-body" data-missing={missing || undefined}>
            {source
              ? <ResourceBody workspaceId={item.workspaceId} source={source} mode="full" markdownSource={markdownSource} onMissing={setMissing} />
              : (
                <div className="pv-state" role="status">
                  <strong>Nothing to show</strong>
                  <p>This saved page no longer names a file or a link. Its notes are kept.</p>
                </div>
              )}
          </div>
          {notesOpen && (
            <PageNotes id={notesId} page={page} apply={state.apply} readOnly={readOnly}
              conversationTitle={conversationTitle} onClose={closeNotes} />
          )}
        </div>
      </div>
    </section>
  );
}
