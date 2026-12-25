import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { BrowserPaneItem } from '../../state/paneItems';
import { useChatActions } from '../../state/chatStore';
import ResizeHandle from '../ResizeHandle';
import BrowserPane from './BrowserPane';
import PaneCaption from './PaneCaption';
import PaneErrorBoundary from './PaneErrorBoundary';

/** A normal pane pinned outside the scrolling strip; its caption lives in the topbar. */
export default function BrowserDock({ items, focusedPane }: { items: BrowserPaneItem[]; focusedPane: string | null }) {
  const { focusPane, closePane, setPaneWidth, reorderPane } = useChatActions();
  const dockRef = useRef<HTMLDivElement>(null);
  const [captionHost, setCaptionHost] = useState<HTMLElement | null>(null);
  const [selection, setSelection] = useState(items.find(item => item.id === focusedPane)?.id ?? items[0]?.id);
  const previousFocus = useRef<string | null>(null);
  const focusedBrowser = items.find(item => item.id === focusedPane);
  const selected = items.find(item => item.id === selection) ?? items[0];
  // A drag holds its width here and saves it once on release, so the pane
  // store (and every pane, sidebar row and the shell reading it) does not
  // re-render on each frame of the drag.
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const dragWidthRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (focusedBrowser && previousFocus.current !== focusedPane) setSelection(focusedBrowser.id);
    previousFocus.current = focusedBrowser?.id ?? null;
  }, [focusedBrowser, focusedPane]);

  useLayoutEffect(() => {
    const dock = dockRef.current;
    const shell = dock?.closest<HTMLElement>('.terminal-shell');
    if (!dock || !shell) return;
    setCaptionHost(shell.querySelector<HTMLElement>('[data-browser-caption-host]'));
    const buttons = shell.querySelector<HTMLElement>('.terminal-topbar-right');
    // Only the topbar reads these. A custom property set on the shell would
    // restyle the whole app each time the dock resizes (a sidebar or dock
    // drag resizes it every frame); on the topbar it restyles the topbar.
    const topbar = shell.querySelector<HTMLElement>('.terminal-topbar');
    if (!topbar) return;
    const sync = () => {
      topbar.style.setProperty('--browser-dock-width', `${dock.getBoundingClientRect().width}px`);
      topbar.style.setProperty('--browser-caption-actions', `${buttons?.getBoundingClientRect().width ?? 0}px`);
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(dock);
    if (buttons) observer.observe(buttons);
    return () => {
      observer.disconnect();
      topbar.style.removeProperty('--browser-dock-width');
      topbar.style.removeProperty('--browser-caption-actions');
    };
  }, []);

  /** The dock's line from the panes: its left border. */
  const dockGap = () => (dockRef.current ? parseFloat(getComputedStyle(dockRef.current).borderLeftWidth) || 0 : 0);
  if (!selected) return null;
  const focused = focusedPane === selected.id || focusedPane === null;
  const width = dragWidth ?? selected.width;
  // The strip's line stands between the panes and the dock: its left border,
  // the gap wide and in the line's colour (index.css --term-pane-line), so
  // the dock's measured width (the topbar's --browser-dock-width) includes it.
  return <div ref={dockRef} data-browser-dock data-node-id={selected.id} style={{
    position: 'relative', display: 'flex', flexDirection: 'column', flexShrink: 0,
    // Half the row and half the gap: the dock's page is then as wide as the strip beside it.
    width: width === undefined ? 'calc(50% + var(--term-dashboard-gap, 0px) / 2)' : `calc(${width}px + 2 * var(--term-dashboard-padding, 0px) + var(--term-dashboard-gap, 0px))`,
    maxWidth: 'calc(50% + var(--term-dashboard-gap, 0px) / 2)', boxSizing: 'border-box', padding: 'var(--term-dashboard-padding, 0px)',
    minWidth: 0, minHeight: 0, background: 'var(--term-bg)', overflow: 'hidden',
    borderLeft: 'var(--term-dashboard-gap, 0px) solid var(--term-pane-line, transparent)',
  }}>
    {captionHost && createPortal(<div data-browser-caption style={{
      display: 'flex', alignItems: 'center', minWidth: 0, flex: 1,
      // Clears the topbar's icons, which lie over the Michi panel instead while it is docked.
      paddingLeft: 12, paddingRight: 'var(--browser-caption-actions, 0px)',
      // No focus dim: the native page cannot be dimmed, so dimming only its
      // caption and chrome would make them read as a darker frame.
      background: 'var(--term-pane-bg)', color: 'var(--term-fg)',
    }}>
      {items.length > 1 && <select aria-label="Browser pages" value={selected.id}
        onChange={event => { setSelection(event.target.value); focusPane(event.target.value); }}
        style={{ width: 30, flexShrink: 0, background: 'var(--term-pane-bg)', color: 'var(--term-mid)', border: 0, fontFamily: 'var(--ui-font)', fontSize: 'var(--fs-sm)', WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
        {items.map((item, index) => <option key={item.id} value={item.id}>{index + 1} · {item.title || 'Browser'}</option>)}
      </select>}
      <PaneCaption nodeId={selected.id} title={selected.title || 'Browser'} kind="browser"
        focused={focused} streaming={false} error={false} onFocus={focusPane} onClose={closePane}
        onCloseOthers={id => { for (const item of items) if (item.id !== id) closePane(item.id); }}
        canCloseOthers={items.length > 1} onReorder={reorderPane} />
    </div>, captionHost)}
    {items.map(item => <div key={item.id} hidden={item.id !== selected.id} style={{
      display: item.id === selected.id ? 'flex' : 'none', flexDirection: 'column',
      flex: 1, minHeight: 0, minWidth: 0,
    }}>
      <PaneErrorBoundary paneId={item.id}><BrowserPane item={item} active={item.id === selected.id} /></PaneErrorBoundary>
    </div>)}
    <ResizeHandle paneRef={dockRef} side="left" label="Resize browser"
      max={() => ((dockRef.current?.parentElement?.clientWidth ?? 0) + dockGap()) / 2}
      onResize={next => {
        const padding = parseFloat(getComputedStyle(dockRef.current!).paddingLeft) || 0;
        const gap = dockGap();
        const available = dockRef.current?.parentElement?.clientWidth ?? next * 2;
        dragWidthRef.current = Math.max(1, Math.min(next, (available + gap) / 2) - padding * 2 - gap);
        setDragWidth(dragWidthRef.current);
      }}
      onResizeEnd={() => {
        const committed = dragWidthRef.current;
        dragWidthRef.current = null;
        // One batch: the saved width replaces the drag width without a frame
        // at the old width in between.
        if (committed !== null) setPaneWidth(selected.id, committed);
        setDragWidth(null);
      }}
      onReset={() => setPaneWidth(selected.id, undefined)} />
  </div>;
}
