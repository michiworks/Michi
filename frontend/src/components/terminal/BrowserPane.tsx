import { useFirstAppearance } from './paneStatusMotion';
import { GlyphSwap } from './agentBlockMotion';
import { openExternalUrl } from '../../services/openUrl';
import { FormEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { BrowserPaneItem } from '../../state/paneItems';
import { normalizeBrowserUrl } from '../../state/paneItems';
import { useChatActions } from '../../state/chatStore';
import { usePaneShellStyle } from '../../hooks/usePaneShellStyle';
import { getElectron, replayShellChord, type BrowserSurfaceState } from '../../lib/electronBridge';
import { ChevronLeftIcon, ChevronRightIcon, RetryIcon, CloseIcon, ExternalLinkIcon, WarningIcon } from './icons';

const EMPTY_STATE: BrowserSurfaceState = {
  surfaceId: '', url: '', title: '', loading: false, canGoBack: false, canGoForward: false,
};

export default function BrowserPane({ item, active = true }: { item: BrowserPaneItem; active?: boolean }) {
  const { closePane, focusPane, updatePaneItem } = useChatActions();
  const closePaneRef = useRef(closePane);
  closePaneRef.current = closePane;
  // Never dimmed: the native page cannot share the unfocused dim.
  const { style: shellStyle } = usePaneShellStyle(item.id, { dim: false });
  const viewportRef = useRef<HTMLDivElement>(null);
  // Don't make the native surface visible until creation has completed.
  // Early set-bounds IPC messages (from the drift loop) that arrive while the
  // main process is still inside browserCreate can land on a view that hasn't
  // finished its about:blank + theme initialization.  That view may not honour
  // setBounds until it's properly ready.  By holding nativeVisibleRef false
  // until the creation promise resolves, early bounds are sent with
  // visible=false — the main process hides the view and doesn't try to show it
  // at coordinates that may not stick.
  const creationDoneRef = useRef(false);
  const nativeVisibleRef = useRef(false);      // start hidden; set true after creation
  const [address, setAddress] = useState(item.url);
  const [state, setState] = useState<BrowserSurfaceState>({ ...EMPTY_STATE, surfaceId: item.surfaceId, url: item.url });
  const errorFade = useFirstAppearance(!!state.error);
  const electron = getElectron();
  const activeRef = useRef(active);
  activeRef.current = active;

  const publishBounds = useCallback(() => {
    const element = viewportRef.current;
    if (!element || !electron?.browserSetBounds) return;
    const rect = element.getBoundingClientRect();
    const dock = element.closest('[data-browser-dock]')?.getBoundingClientRect();
    const contained = !dock || (rect.left >= dock.left && rect.right <= dock.right + 1 && rect.top >= dock.top && rect.bottom <= dock.bottom + 1);
    const visible = contained && activeRef.current && nativeVisibleRef.current
      && document.documentElement.dataset.nativeSurfacesVisible !== 'false'
      && document.visibilityState === 'visible'
      && rect.width > 1 && rect.height > 1
      && rect.bottom > 0 && rect.right > 0
      && rect.top < window.innerHeight && rect.left < window.innerWidth;
    electron.browserSetBounds(item.surfaceId, {
      x: rect.left,
      y: rect.top,
      width: rect.width,
      height: rect.height,
    }, visible);
  }, [electron, item.surfaceId]);

  useLayoutEffect(() => { publishBounds(); }, [active, publishBounds]);

  useEffect(() => {
    if (!electron?.browserCreate) return;
    let disposed = false;
    let creationBoundsRaf = 0;
    let creationBoundsTimer = 0;
    const offState = electron.onBrowserState?.((next) => {
      if (next.surfaceId !== item.surfaceId) return;
      setState(next);
      if (next.url) setAddress(next.url);
      updatePaneItem(item.id, {
        ...(next.url ? { url: next.url } : {}),
        ...(next.title ? { title: next.title } : {}),
      });
    });
    const offFocus = electron.onBrowserFocus?.((surfaceId) => {
      if (surfaceId !== item.surfaceId) return;
      focusPane(item.id);
    });
    const offCloseRequest = electron.onBrowserCloseRequest?.((surfaceId) => {
      if (surfaceId === item.surfaceId) closePaneRef.current(item.id);
    });
    // The page's keys never reach this document, so TerminalShell's own
    // keydown handler takes the chords Electron passes on from the view.
    const offShortcut = electron.onBrowserShortcut?.((surfaceId, chord) => {
      if (surfaceId === item.surfaceId) replayShellChord(chord);
    });
    electron.browserCreate(item.surfaceId, item.projectId, item.url)
      .then((next) => {
        if (disposed) return;
        setState(next);
        if (next.url) setAddress(next.url);
        // Mark surface as ready — only now do we allow visible=true in
        // publishBounds.  This prevents early drift-detection from showing
        // the view at coordinates that may come from an intermediate layout
        // (e.g. before the CSS grid resolves pane widths).
        creationDoneRef.current = true;
        nativeVisibleRef.current = true;
        // Publish bounds several times over the first ~200ms to ensure the
        // main process applies the position after the view is fully initialized.
        // A single rAF is often too early (the Chromium compositor may not have
        // committed the view's layer yet).
        const publish = () => publishBounds();
        publish();
        creationBoundsRaf = requestAnimationFrame(() => {
          publish();
          creationBoundsRaf = requestAnimationFrame(() => {
            publish();
            // Also publish after a 100ms and 200ms delay to catch any late
            // layout shifts (grid animation, pane entrance motion, etc.).
            creationBoundsTimer = window.setTimeout(() => {
              publish();
              creationBoundsTimer = window.setTimeout(publish, 100);
            }, 100);
          });
        });
      })
      .catch((error) => {
        if (disposed) return;
        setState((prev) => ({ ...prev, error: error instanceof Error ? error.message : 'Unable to open browser' }));
      });
    return () => {
      disposed = true;
      cancelAnimationFrame(creationBoundsRaf);
      clearTimeout(creationBoundsTimer);
      creationDoneRef.current = false;
      nativeVisibleRef.current = false;
      offState?.();
      offFocus?.();
      offCloseRequest?.();
      offShortcut?.();
      electron.browserSetBounds?.(item.surfaceId, { x: 0, y: 0, width: 1, height: 1 }, false);
    };
    // item.url changes as navigation events arrive; creation is keyed only by
    // the stable surface id so a redirect cannot recreate the WebContentsView.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [electron, focusPane, item.id, item.projectId, item.surfaceId, publishBounds, updatePaneItem]);

  useEffect(() => {
    const element = viewportRef.current;
    if (!element || !electron?.browserSetBounds) return;
    let raf = 0;
    const schedule = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(publishBounds);
    };
    // ResizeObserver runs after layout and before paint, so publish directly:
    // deferring to the next frame would make the native page trail a dock drag.
    const observer = new ResizeObserver(() => publishBounds());
    observer.observe(element);
    const events = ['resize', 'scroll', 'michi:dashboard-scroll', 'michi:caption-scroll'] as const;
    for (const event of events) window.addEventListener(event, schedule, { passive: true });
    document.addEventListener('visibilitychange', schedule);
    const onNativeVisibility = (event: Event) => {
      const wantVisible = (event as CustomEvent<{ visible: boolean }>).detail.visible;
      // Only allow visible=true after creation has completed.
      nativeVisibleRef.current = wantVisible && creationDoneRef.current;
      schedule();
    };
    window.addEventListener('michi:native-surfaces-visible', onNativeVisibility as EventListener);

    // Drift-detection fallback: poll the viewport rect every frame and
    // re-sync bounds when the position changes for any reason not covered by
    // the explicit events above (e.g. CSS animations, layout shifts).
    let lastRect = { x: 0, y: 0, w: 0, h: 0 };
    let driftRaf = 0;
    const checkDrift = () => {
      const rect = element.getBoundingClientRect();
      const x = Math.round(rect.x);
      const y = Math.round(rect.y);
      const w = Math.round(rect.width);
      const h = Math.round(rect.height);
      if (x !== lastRect.x || y !== lastRect.y || w !== lastRect.w || h !== lastRect.h) {
        lastRect = { x, y, w, h };
        publishBounds();
      }
      driftRaf = requestAnimationFrame(checkDrift);
    };
    driftRaf = requestAnimationFrame(checkDrift);

    schedule();
    return () => {
      cancelAnimationFrame(raf);
      cancelAnimationFrame(driftRaf);
      observer.disconnect();
      for (const event of events) window.removeEventListener(event, schedule);
      document.removeEventListener('visibilitychange', schedule);
      window.removeEventListener('michi:native-surfaces-visible', onNativeVisibility as EventListener);
    };
  }, [electron, publishBounds]);

  const navigate = (event: FormEvent) => {
    event.preventDefault();
    const url = normalizeBrowserUrl(address);
    if (!url) {
      setState((prev) => ({ ...prev, error: 'Enter a valid HTTP(S) address' }));
      return;
    }
    setAddress(url);
    void electron?.browserNavigate?.(item.surfaceId, url).catch((error) => {
      setState((prev) => ({ ...prev, error: error instanceof Error ? error.message : 'Navigation failed' }));
    });
  };

  const desktopAvailable = !!electron?.browserCreate;
  // Outside the desktop app this can only be a pane restored from a saved layout, with nothing to show.
  useEffect(() => { if (!desktopAvailable) closePaneRef.current(item.id); }, [desktopAvailable, item.id]);
  return (
    <div data-pane-id={item.id} data-pane-kind="browser" className="terminal-pane" onMouseDown={() => focusPane(item.id)} style={shellStyle}>
      <div style={{ height: 36, padding: '0 8px', display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
        <button type="button" className="t-icon-btn" disabled={!state.canGoBack} onClick={() => electron?.browserBack?.(item.surfaceId)} aria-label="Back"><ChevronLeftIcon /></button>
        <button type="button" className="t-icon-btn" disabled={!state.canGoForward} onClick={() => electron?.browserForward?.(item.surfaceId)} aria-label="Forward"><ChevronRightIcon /></button>
        <button type="button" className="t-icon-btn" onClick={() => state.loading ? electron?.browserStop?.(item.surfaceId) : electron?.browserReload?.(item.surfaceId)} aria-label={state.loading ? 'Stop' : 'Reload'}>
          <GlyphSwap key={creationDoneRef.current ? 'attached' : 'opening'} glyph={state.loading ? 'stop' : 'reload'} justify="center">{state.loading ? <CloseIcon /> : <RetryIcon />}</GlyphSwap>
        </button>
        <form onSubmit={navigate} style={{ flex: 1, minWidth: 0 }}>
          <input
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            onFocus={(event) => event.currentTarget.select()}
            aria-label="Browser address"
            spellCheck={false}
            className="ui-input"
            style={{ height: 25, padding: '0 9px', fontSize: 'var(--fs-sm)' }}
          />
        </form>
        <button type="button" className="t-icon-btn" onClick={() => { if (state.url) openExternalUrl(state.url); }} aria-label="Open in system browser"><ExternalLinkIcon /></button>
      </div>
      <div ref={viewportRef} style={{ marginLeft: desktopAvailable ? 8 : 0, flex: 1, minHeight: 0, position: 'relative', background: 'var(--term-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        {state.error ? <div role="alert" data-pane-notice-arrived={errorFade || undefined} style={{ position: 'absolute', inset: 0, padding: 20, background: 'var(--term-bg)', color: 'var(--term-danger-text)', fontSize: 'var(--fs-sm)', zIndex: 1 }}><WarningIcon size="sm" className="t-notice-icon" aria-hidden />{state.error}</div> : null}
      </div>
    </div>
  );
}
