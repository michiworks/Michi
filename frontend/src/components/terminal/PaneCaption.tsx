import { usePaneChromeChange } from './usePaneChromeChange';
import { useWidthSettle } from '../../motion/useWidthSettle';
import { DUR, EASE } from '../../motion/tokens';
import { useReducedMotion } from '../../hooks/useReducedMotion';
import { GlyphSlot, LabelSwap } from './agentBlockMotion';
import React, { useRef, useState } from 'react';
import { AnimatePresence, motion, useIsPresent } from 'motion/react';
import { Dot } from './primitives';
import ContextMenu, { menuOpenKey } from '../ContextMenu';
import { useCommandKey } from '../../state/keymapDisplay';
import { runningWorkTotal, type BackgroundWorkIndicator } from '../../state/backgroundWork';
import { openBackgroundWork } from './backgroundWork/backgroundWorkEvents';
import { HoverTip } from '../ui/Popover';
import { backgroundWorkFace, WorkGlyph } from './backgroundWork/BackgroundWorkButton';
import { AgentFace } from './backgroundWork/WorkFace';
import { LoadAgentRunHistory } from './agentRuns/useConversationAgentRuns';
import { TOPBAR_TIP_DELAY_MS } from './TopbarIconButton';
import type { PaneItemKind } from '../../state/paneItems';
import { TemporaryChatGlyph } from './TemporaryChat';
import { CloseIcon, LockIcon, MaximizeIcon, WarningIcon } from './icons';

const PANE_DRAG_MIME = 'application/x-michi-pane-id';
// The caption's controls share one height (the icon buttons are square), so
// boxes shown side by side line up.
const CONTROL_SIZE = 22;

function dotColorFor(streaming: boolean, error: boolean, focused: boolean): string {
  if (streaming) return 'var(--term-run)';
  if (error) return 'var(--term-danger)';
  if (focused) return 'var(--term-accent)';
  return 'var(--term-faint)';
}

interface Props {
  nodeId: string;
  title: string;
  titlePhase?: string;
  focused: boolean;
  streaming: boolean;
  error: boolean;
  isNew?: boolean;
  /** This conversation's running background work (usePaneWorkIndicators); chat panes only. */
  backgroundWork?: BackgroundWorkIndicator | null;
  kind?: PaneItemKind | 'chat' | 'digest';
  /** A temporary chat (ChatNodeState.temporary): a ghost before its title. */
  temporary?: boolean;
  /** The Run this chat was opened from: its face stands for the dot. */
  agentRun?: string;
  onFocus: (id: string) => void;
  onClose: (id: string) => void;
  onCloseOthers: (keepId: string) => void;
  canCloseOthers: boolean;
  onReorder: (fromId: string, toId: string) => void;
  /** There is more than one pane, so zooming would hide something. */
  canZoom?: boolean;
  /** Zoom this pane. Absent where panes cannot zoom; a zoom shows tabs, not captions (PaneTabStrip). */
  onZoom?: (id: string) => void;
  /** Controls of the pane's own after its title (a chat's Review toggle). */
  extra?: React.ReactNode;
}

export default function PaneCaption({
  nodeId,
  title,
  titlePhase = 'titled',
  focused,
  streaming,
  error,
  isNew = false,
  backgroundWork,
  kind = 'chat',
  temporary = false,
  agentRun,
  onFocus,
  onClose,
  onCloseOthers,
  canCloseOthers,
  // onReorder is intentionally accepted but unused: drops are handled by
  // TPane's existing pane-level drop zone (paneDropSide). Keeping it in
  // the API lets TPane pass reorderPane unconditionally.
  onReorder: _onReorder,
  canZoom = false,
  onZoom,
  extra,
}: Props) {
  const commandKey = useCommandKey();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const caption = useRef<HTMLDivElement>(null);
  useWidthSettle(caption, titlePhase);
  const focusChange = usePaneChromeChange(focused ? 'focused' : 'background');
  const statusChange = usePaneChromeChange(streaming ? 'running' : error ? 'error' : 'idle');
  const hasWork = kind === 'chat' && !!backgroundWork && runningWorkTotal(backgroundWork.running) > 0;
  const workChange = usePaneChromeChange(hasWork ? 'visible' : 'hidden');
  const zoomable = !!onZoom && canZoom;
  const zoom = () => { if (zoomable) onZoom?.(nodeId); };

  const isDigest = kind === 'digest';
  const kindGlyph = kind === 'launcher' ? '+'
    : kind === 'files' ? '▱'
    : kind === 'review' ? '±'
    : kind === 'file' ? '▤'
    : kind === 'diff' ? '±'
    : kind === 'terminal' ? '>_'
    : kind === 'browser' ? '◎'
    : null;
  const dotColor = isDigest
    ? 'var(--term-digest)'
    : kind === 'file' || kind === 'files' || kind === 'browser' || kind === 'launcher'
      ? 'var(--term-accent)'
      : kind === 'diff' || kind === 'review' || kind === 'terminal'
        ? 'var(--term-digest)'
      : dotColorFor(streaming, error, focused);

  // Entrance animation for the Dot when the pane is newly opened in background.
  // isNew overrides to accent color with a one-shot spring scale animation.
  const dotStyle: React.CSSProperties = isNew && !isDigest
    && kind !== 'file' && kind !== 'files' && kind !== 'browser' && kind !== 'launcher'
    && kind !== 'diff' && kind !== 'review' && kind !== 'terminal'
    ? { animation: 'pane-entrance-dot var(--t-slow) cubic-bezier(.34, 1.56, .64, 1) forwards' }
    : {};

  return (
    <>
      <div
        aria-label={`${title} pane${temporary ? ', temporary chat' : ''}${focused ? ', focused' : ''}`}
        ref={caption}
        draggable
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData(PANE_DRAG_MIME, nodeId);
          e.dataTransfer.setData('text/plain', nodeId);
        }}
        onClick={() => onFocus(nodeId)}
        // Double-clicking a title bar maximizes, as on a desktop window.
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest('button')) return;
          zoom();
        }}
        data-context-target=""
        data-focused={focused || undefined}
        data-focus-instant={focusChange.instant || undefined}
        // Hover and keyboard focus show the ⤢ and × (.t-reveal) and light the
        // caption, all in CSS (index.css .pane-caption): no render on hover.
        className="pane-caption t-reveal-host"
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 8,
          height: 28,
          maxWidth: '100%',
          minWidth: 0,
          boxSizing: 'border-box',
          padding: '0 11px',
          borderRadius: 0,
          fontFamily: 'var(--ui-font)',
          fontSize: 'var(--fs-lg)',
          userSelect: 'none',
          cursor: 'pointer',
          WebkitAppRegion: 'no-drag',
        } as React.CSSProperties}
      >
        {agentRun ? <AgentFace seed={agentRun} size={18} mood={streaming ? 'working' : error ? 'failed' : 'idle'} /> : <Dot color={dotColor} size={6} pulse={streaming && !isDigest} extraStyle={{ ...dotStyle, transition: statusChange.instant ? 'none' : 'background-color var(--t-brief) var(--t-ease), box-shadow var(--t-brief) var(--t-ease)' }} />}
        {kindGlyph ? (
          <span aria-hidden style={{ color: dotColor, fontFamily: 'var(--font-mono)', fontSize: 'var(--fs-sm)', fontWeight: 700, flexShrink: 0 }}>{kindGlyph}</span>
        ) : null}
        {isDigest && (
          <span
            aria-hidden
            style={{
              color: 'var(--term-digest)',
              fontWeight: 700,
              fontSize: 'var(--fs-lg)',
              lineHeight: 1,
              flexShrink: 0,
            }}
          >
            §
          </span>
        )}
        {temporary && <TemporaryChatGlyph size={14} />}
        {/* 14px semibold (index.css .pane-caption__title); the marks beside it keep the caption's size. */}
        <span
          className="pane-caption__title"
          style={{
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
          title={title}
        >
          <LabelSwap k={titlePhase} layerStyle={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{title}</LabelSwap>
        </span>
        <AnimatePresence key={`work-${workChange.key}`} initial={false}>
          {hasWork && (
            <BackgroundWorkBadge key={nodeId} nodeId={nodeId} work={backgroundWork} titleSpins={streaming} />
          )}
        </AnimatePresence>
        {extra}
        {isDigest && (
          <span
            className="t-small-heading pane-caption__digest"
            style={{
              fontFamily: 'var(--ui-font)',
              fontSize: 'var(--fs-2xs)',
              padding: '1px 5px',
              border: '1px solid var(--term-digest)',
              color: 'var(--term-digest)',
              flexShrink: 0,
            }}
          >
            Digest
          </span>
        )}
        <AnimatePresence key={`warning-${statusChange.key}`} initial={false}>{error && (
          <GlyphSlot key="warning" size={12} gap={8}>
            <WarningIcon size="sm" data-testid="pane-caption-error" style={{ color: 'var(--term-danger)', flexShrink: 0 }} />
          </GlyphSlot>
        )}</AnimatePresence>
        {zoomable && (
          <HoverTip label="Zoom pane" kbd={commandKey('pane.zoom')}>
            <button
              type="button"
              data-testid="pane-zoom"
              aria-label={`Zoom ${title}`}
              onClick={(e) => { e.stopPropagation(); onZoom?.(nodeId); }}
              onMouseDown={(e) => e.stopPropagation()}
              className="pane-caption-icon t-reveal"
              style={{
                width: CONTROL_SIZE,
                height: CONTROL_SIZE,
                marginRight: -4,
                flexShrink: 0,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 0,
                borderRadius: 'var(--ui-radius-sm)',
                cursor: 'pointer',
              }}
            >
              <MaximizeIcon />
            </button>
          </HoverTip>
        )}
        <button
          type="button"
          aria-label={`Close ${title}`}
          onClick={(e) => {
            e.stopPropagation();
            onClose(nodeId);
          }}
          onMouseDown={(e) => e.stopPropagation()}
          className="pane-caption-icon t-reveal"
          style={{
            width: CONTROL_SIZE,
            height: CONTROL_SIZE,
            marginRight: -6,
            flexShrink: 0,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 0,
            borderRadius: 'var(--ui-radius-sm)',
            fontFamily: 'inherit',
            fontSize: 'var(--fs-xl)',
            lineHeight: 1,
            cursor: 'pointer',
          }}
        >
          <CloseIcon />
        </button>
      </div>
      <AnimatePresence>{menu && (
        <ContextMenu
          key={menuOpenKey(menu)}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          sections={[
            {
              items: [
                ...(onZoom ? [{
                  id: 'zoom',
                  label: 'Zoom pane',
                  keys: commandKey('pane.zoom'),
                  disabled: !zoomable,
                  run: zoom,
                }] : []),
                { id: 'close', label: 'Close', keys: commandKey('pane.close'), run: () => onClose(nodeId) },
                {
                  id: 'close-others',
                  label: 'Close others',
                  keys: 'O',
                  disabled: !canCloseOthers,
                  run: () => onCloseOthers(nodeId),
                },
              ],
            },
          ]}
        />
      )}</AnimatePresence>
    </>
  );
}

/**
 * "◆ 3" after the title while the conversation has background work running,
 * amber "⏸ 1 · Needs you" while some of it waits for the user, "· 🔒 1" when
 * a delegated Run was refused a permission. It is the only place the desktop
 * states a pane's background work, so it says what the top-bar button says on
 * a phone (backgroundWorkFace); the words it leaves out are in its tooltip.
 * A caption has one spinner: the title's while the conversation answers (the
 * badge then shows the still diamond), the badge's once only its work runs.
 * Opens the Background work drawer on this conversation; the click never
 * reaches the caption (no pane focus) and never starts a pane drag.
 */
function BackgroundWorkBadge({ nodeId, work, titleSpins }: { nodeId: string; work: BackgroundWorkIndicator; titleSpins: boolean }) {
  const { state, word, count, label } = backgroundWorkFace(work);
  const glyph = state === 'running' || state === 'active' ? (titleSpins ? 'active' : 'running') : state;
  const restricted = work.restrictedCount;
  const present = useIsPresent();
  const reduced = useReducedMotion();
  const button = useRef<HTMLButtonElement>(null);
  const waiting = work.waiting;
  const phase = waiting ? 'waiting' : 'running';
  const change = usePaneChromeChange(phase);
  useWidthSettle(button, phase);
  const closed = reduced ? { opacity: 0 } : { opacity: 0, width: 0, marginLeft: -8 };
  return (
    <motion.span inert={!present} aria-hidden={!present || undefined}
      initial={closed} animate={{ opacity: 1, width: 'auto', marginLeft: 0 }} exit={closed}
      transition={{ duration: DUR.move, ease: EASE.drawer, opacity: { duration: DUR.brief } }}
      style={{ display: 'inline-flex', flexShrink: 0, overflow: 'clip', pointerEvents: present ? undefined : 'none' }}>
      {work.historySessions?.map((id) => <LoadAgentRunHistory key={id} sessionId={id} />)}
      <HoverTip label={label} delayMs={TOPBAR_TIP_DELAY_MS}>
      <button ref={button}
        type="button"
        data-testid="pane-background-work-badge"
        data-instant={change.instant || undefined}
        data-state={waiting ? 'waiting' : 'running'}
        // As the top-bar button names itself: a Run state's label stands alone.
        aria-label={word ? label : `${label}. Show background work`}
        aria-haspopup="dialog"
        draggable={false}
        onClick={(e) => {
          e.stopPropagation();
          openBackgroundWork({ nodeId });
        }}
        onMouseDown={(e) => {
          // The caption is draggable (pane reorder): a cancelled mousedown
          // never starts that native drag, and leaves focus where it was.
          e.preventDefault();
          e.stopPropagation();
        }}
        className="pane-caption-badge"
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          height: CONTROL_SIZE,
          padding: '0 5px',
          flexShrink: 0,
          borderRadius: 'var(--ui-radius-sm)',
          fontFamily: 'var(--font-mono)',
          fontSize: 'var(--fs-xs)',
          lineHeight: 1,
          cursor: 'pointer',
          WebkitAppRegion: 'no-drag',
        } as React.CSSProperties}
      >
        <span aria-hidden="true" style={{ display: 'inline-flex', flexShrink: 0, color: waiting ? 'inherit' : 'var(--term-mauve)' }}>
          <WorkGlyph state={glyph} />
        </span>
        <span style={{ display: 'inline-flex', whiteSpace: 'pre' }}>
          {count}
          {/* Dropped in a narrow caption (index.css); the tooltip keeps it. */}
          <span className="pane-caption-badge__word"><LabelSwap key={change.key} k={phase}>{waiting ? ' · Needs you' : ''}</LabelSwap></span>
        </span>
        {restricted ? <>
          <span aria-hidden="true">·</span>
          <LockIcon size={12} aria-hidden="true" style={{ flexShrink: 0 }} />
          <span>{restricted}</span>
        </> : null}
      </button>
      </HoverTip>
    </motion.span>
  );
}
