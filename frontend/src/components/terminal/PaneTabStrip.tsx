import { usePaneChromeChange } from './usePaneChromeChange';
import { GlyphSwap, LabelSwap } from './agentBlockMotion';
import React, { useEffect, useRef, useState } from 'react';
import { agentRunOfChat } from 'michi-shared';
import { AnimatePresence } from 'motion/react';
import {
  shallowArrayEqual,
  useChatActions,
  useChatPanes,
  useStructuralSelector,
} from '../../state/chatStore';
import type { PaneItemKind } from '../../state/paneItems';
import { paneTitle, paneTitlePhase } from '../../state/paneLabels';
import { useCloseOtherPanes } from '../../state/closeOtherPanes';
import ContextMenu, { menuOpenKey } from '../ContextMenu';
import { Dot } from './primitives';
import PaneLauncher from './PaneLauncher';
import { TemporaryChatGlyph } from './TemporaryChat';
import { AgentFace } from './backgroundWork/WorkFace';
import { ChatIcon, CloseIcon, MinimizeIcon, MoreIcon } from './icons';
import { isPaneItemKind, PaneKindIcon } from './paneKindIcon';
import { FileMenuFoot, FileNotice, FileSourceToggle, fileMenuSections } from './FileBarParts';
import { useFilePaneBar } from './filePaneBar';
import { tabStripKeyTarget } from './tabKeys';
import { HoverTip } from '../ui/Popover';
import { useCommandKey } from '../../state/keymapDisplay';

const TAB_DRAG_MIME = 'application/x-michi-tab-id';

/** A zoomed strip, whose panes the tabs show while one fills the strip. */
export interface PaneTabZoom {
  /** The pane the zoom fills the strip with: the selected tab. */
  pane: string;
  /** The strip's panes, in order. */
  panes: readonly string[];
  /** End the zoom: the strip lays its panes out again. */
  onExit: () => void;
}

type TabKind = PaneItemKind | 'chat';

function TabIcon({ kind, status, temporary, agentRun, fileName }: { kind: TabKind; status: string; temporary: boolean; agentRun?: string; fileName: string }) {
  if (status === 'streaming') return <Dot color="var(--term-run)" size={7} pulse />;
  if (status === 'error') return <Dot color="var(--term-danger)" size={7} />;
  if (isPaneItemKind(kind)) return <PaneKindIcon kind={kind} fileName={fileName} />;
  if (agentRun) return <AgentFace seed={agentRun} size={16} />;
  // A temporary chat's ghost, before its title, stands in for the chat glyph.
  return temporary ? null : <ChatIcon style={{ flexShrink: 0 }} />;
}

/**
 * A browser-style tab bar: one tab per pane in the active tree's slot, and
 * only the selected tab's pane shown below it. Single-page mode always shows
 * it; a zoom shows it in place of the captions, and picking a tab moves the
 * zoom there (zoom follows focus).
 */
export default function PaneTabStrip({ titleOverride, leftInset, zoom }: {
  /** Fixed title for every tab (the assistant's hidden workspace). */
  titleOverride?: string;
  /** Clearance for the floating Zone 1 cluster when the sidebar is collapsed. */
  leftInset: number;
  zoom?: PaneTabZoom;
}) {
  const commandKey = useCommandKey();
  const { tabPanes: pageTabs = [], focusedPane: focused, paneItems = {} } = useChatPanes();
  const tabPanes = zoom?.panes ?? pageTabs;
  // While a browser item has focus, a zoom keeps its pane: that tab stays selected.
  const focusedPane = zoom ? zoom.pane : focused;
  const { focusPane, closePane, reorderPane } = useChatActions();

  const titles = useStructuralSelector(
    (nodesMap) => tabPanes.map((id) => paneTitle(nodesMap[id], paneItems[id], { override: titleOverride })),
    shallowArrayEqual,
  );
  const titlePhases = useStructuralSelector(nodes => tabPanes.map(id => paneTitlePhase(nodes[id], paneItems[id], titleOverride)), shallowArrayEqual);
  const statuses = useStructuralSelector(
    (nodesMap) => tabPanes.map((id) => {
      const node = nodesMap[id];
      if (paneItems[id] || !node) return 'idle';
      return node.status === 'streaming' && node.visibleResponseComplete ? 'idle' : node.status ?? 'idle';
    }),
    shallowArrayEqual,
  );
  const kinds = useStructuralSelector(
    (nodesMap) => tabPanes.map((id) => (paneItems[id]?.kind ?? nodesMap[id]?.kind ?? 'chat') as string),
    shallowArrayEqual,
  );
  const temporaries = useStructuralSelector(
    (nodesMap) => tabPanes.map((id) => !paneItems[id] && nodesMap[id]?.temporary === true),
    shallowArrayEqual,
  );
  const agentRuns = useStructuralSelector(
    (nodesMap) => tabPanes.map((id) => (paneItems[id] ? undefined : agentRunOfChat(nodesMap[id]?.originJobId))),
    shallowArrayEqual,
  );

  const { closeOtherPanes, canCloseOtherPanes } = useCloseOtherPanes();

  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const menuFile = useFilePaneBar(menu?.id);
  const tabRefs = useRef<Record<string, HTMLDivElement | null>>({});

  // Keep the active tab in view when it changes (Ctrl+Tab, background opens).
  useEffect(() => {
    if (focusedPane) tabRefs.current[focusedPane]?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [focusedPane]);

  // One Tab stop: the active tab (ST-20). ← and → select the tab beside the
  // focused one and keep the focus on the strip; Home and End go to the ends.
  const tabStop = focusedPane && tabPanes.includes(focusedPane) ? focusedPane : tabPanes[0];
  const onTabKeyDown = (event: React.KeyboardEvent<HTMLDivElement>, id: string) => {
    // Keys on its ⋯ or × are theirs.
    if (event.target !== event.currentTarget) return;
    const next = tabStripKeyTarget(event, tabPanes.indexOf(id), tabPanes.length);
    if (next === null) return;
    event.preventDefault();
    focusPane(tabPanes[next]);
    tabRefs.current[tabPanes[next]]?.focus();
  };

  return (
    <>
    <div
      role="tablist"
      aria-label="Open panes"
      className="hide-sb"
      style={{
        flex: 1,
        minWidth: 0,
        display: 'flex',
        alignItems: 'center',
        gap: 2,
        marginLeft: leftInset,
        padding: '0 160px 0 8px',
        overflowX: 'auto',
        overflowY: 'hidden',
        // Gaps between tabs stay window-draggable; tabs opt out.
        WebkitAppRegion: 'drag',
      } as React.CSSProperties}
    >
      {tabPanes.map((id, i) => (
        <PaneTab
          key={id}
          id={id}
          title={titles[i] || 'Untitled'}
          titlePhase={titlePhases[i]}
          kind={(kinds[i] ?? 'chat') as TabKind}
          status={statuses[i] ?? 'idle'}
          temporary={temporaries[i] ?? false}
          agentRun={agentRuns[i]}
          active={id === focusedPane}
          tabStop={id === tabStop}
          menuOpen={menu?.id === id}
          tabRef={(el) => { tabRefs.current[id] = el; }}
          onKeyDown={(event) => onTabKeyDown(event, id)}
          onSelect={focusPane}
          onDoubleClick={zoom?.onExit}
          onClose={closePane}
          onMenu={(x, y, toggle) => setMenu((open) => (toggle && open?.id === id ? null : { id, x, y }))}
          onReorder={reorderPane}
        />
      ))}
      <span style={{ display: 'inline-flex', marginLeft: 4, flexShrink: 0 }}>
        <PaneLauncher />
      </span>
      {zoom && (
        <HoverTip label="Exit zoom" kbd={commandKey('pane.zoom')}>
          <button
            type="button"
            data-testid="pane-zoom-exit"
            aria-label="Exit zoom"
            className="pane-zoom-exit"
            onClick={zoom.onExit}
            style={{
              width: 24,
              height: 24,
              marginLeft: 4,
              flexShrink: 0,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 0,
              borderRadius: 'var(--ui-radius-sm)',
              cursor: 'pointer',
              WebkitAppRegion: 'no-drag',
            } as React.CSSProperties}
          >
            <MinimizeIcon />
          </button>
        </HoverTip>
      )}
    </div>
      {/* Outside the drag region so Electron doesn't swallow menu clicks. */}
      <AnimatePresence>{menu && (
        <ContextMenu
          key={menuOpenKey(menu)}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          foot={menuFile && <FileMenuFoot bar={menuFile} />}
          sections={[...fileMenuSections(menuFile), {
            items: [
              ...(zoom ? [{ id: 'zoom', label: 'Exit zoom', keys: commandKey('pane.zoom'), run: zoom.onExit }] : []),
              { id: 'close', label: 'Close', keys: commandKey('pane.close'), run: () => closePane(menu.id) },
              {
                id: 'close-others',
                label: 'Close others',
                disabled: !canCloseOtherPanes(menu.id),
                run: () => closeOtherPanes(menu.id),
              },
            ],
          }]}
        />
      )}</AnimatePresence>
    </>
  );
}

function PaneTab({ id, title, titlePhase, kind, status, temporary, agentRun, active, tabStop, menuOpen, tabRef, onKeyDown, onSelect, onDoubleClick, onClose, onMenu, onReorder }: {
  id: string;
  title: string;
  titlePhase: string;
  kind: TabKind;
  status: string;
  temporary: boolean;
  agentRun?: string;
  active: boolean;
  /** The strip's one Tab stop. */
  tabStop: boolean;
  menuOpen: boolean;
  tabRef: (el: HTMLDivElement | null) => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  onSelect: (id: string) => void;
  /** A zoom's: double-clicking a tab gives the layout back, as double-clicking a caption zoomed it. */
  onDoubleClick?: () => void;
  onClose: (id: string) => void;
  /** `toggle`: from the ⋯, whose second press closes the menu. */
  onMenu: (x: number, y: number, toggle?: boolean) => void;
  onReorder: (fromId: string, toId: string) => void;
}) {
  const glyph = status === 'streaming' || status === 'error' ? status : 'idle';
  const change = usePaneChromeChange(glyph);
  const [dropTarget, setDropTarget] = useState(false);
  const file = useFilePaneBar(kind === 'file' ? id : undefined);

  return (
    <div
      ref={tabRef}
      role="tab"
      aria-selected={active}
      tabIndex={tabStop ? 0 : -1}
      title={file?.path ?? title}
      data-removed={file?.notice === 'removed' || undefined}
      // Its look by state, hover included, and the × it reveals are CSS
      // (index.css .pane-tab): moving over the strip renders nothing.
      className="pane-tab t-reveal-host"
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData(TAB_DRAG_MIME, id);
      }}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes(TAB_DRAG_MIME)) return;
        e.preventDefault();
        setDropTarget(true);
      }}
      onDragLeave={() => setDropTarget(false)}
      onDrop={(e) => {
        setDropTarget(false);
        const from = e.dataTransfer.getData(TAB_DRAG_MIME);
        if (from) onReorder(from, id);
      }}
      onClick={() => onSelect(id)}
      onDoubleClick={onDoubleClick && ((e) => {
        if ((e.target as HTMLElement).closest('button')) return;
        onDoubleClick();
      })}
      onKeyDown={onKeyDown}
      onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); onClose(id); } }}
      onContextMenu={(e) => { e.preventDefault(); onMenu(e.clientX, e.clientY); }}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 8,
        height: 30,
        flex: '0 1 auto',
        minWidth: 72,
        // What happened to its file takes room of its own, not the name's.
        maxWidth: file?.notice ? 360 : 240,
        boxSizing: 'border-box',
        padding: '0 6px 0 10px',
        borderRadius: 'var(--ui-radius-lg)',
        boxShadow: dropTarget ? 'inset 2px 0 0 var(--term-accent)' : undefined,
        fontFamily: 'var(--ui-font)',
        fontSize: 'var(--fs-md)',
        userSelect: 'none',
        cursor: 'pointer',
        WebkitAppRegion: 'no-drag',
      } as React.CSSProperties}
    >
      {(!temporary || status === 'streaming' || status === 'error' || isPaneItemKind(kind)) && (
        <GlyphSwap key={change.key} glyph={glyph} justify="center">
          <TabIcon kind={kind} status={status} temporary={temporary} agentRun={agentRun} fileName={file?.name ?? title} />
        </GlyphSwap>
      )}
      {temporary && <TemporaryChatGlyph size={14} />}
      <span className="pane-tab__title" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        <LabelSwap k={titlePhase} layerStyle={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{title}</LabelSwap>
      </span>
      {file && <FileNotice bar={file} />}
      {active && file?.source && <FileSourceToggle on="tab" source={file.source} />}
      {/* Keyed apart, so selecting a tab swaps them at once instead of fading one button's × in or out. */}
      {active ? (
        <TabButton
          key="menu"
          label={`Actions for ${title}`}
          hasPopup="menu"
          expanded={menuOpen}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            onMenu(rect.left, rect.bottom + 4, true);
          }}
        >
          <MoreIcon />
        </TabButton>
      ) : (
        <TabButton key="close" label={`Close ${title}`} reveal onClick={() => onClose(id)}>
          <CloseIcon />
        </TabButton>
      )}
    </div>
  );
}

/** A tab's ⋯ or ×; `reveal` shows it only while its tab is hovered or focused (.t-reveal). */
function TabButton({ label, reveal = false, hasPopup, expanded = false, onClick, children }: {
  label: string;
  reveal?: boolean;
  /** A menu trigger, which stays pressed while its menu is open. */
  hasPopup?: 'menu';
  expanded?: boolean;
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      className={reveal ? 'pane-tab__btn t-reveal' : 'pane-tab__btn'}
      aria-haspopup={hasPopup}
      aria-expanded={hasPopup ? expanded : undefined}
      onClick={(e) => { e.stopPropagation(); onClick(e); }}
      onMouseDown={(e) => e.stopPropagation()}
      style={{
        width: 22,
        height: 22,
        flexShrink: 0,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 0,
        border: 'none',
        borderRadius: 'var(--ui-radius-sm)',
        fontFamily: 'inherit',
        fontSize: 'var(--fs-lg)',
        lineHeight: 1,
        cursor: 'pointer',
      }}
    >
      {children}
    </button>
  );
}
