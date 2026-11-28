import React from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { usePhoneLayout } from '../../hooks/usePhoneLayout';
import { kbd } from '../../lib/platform';
import { DUR, EASE, SPRING } from '../../motion/tokens';
import { ContextRing, type ContextRingProps } from './ContextRing';
import { Button } from '../ui/controls';
import { BranchIcon, CornerDownRightIcon, PlayIcon, RetryIcon, SendIcon, StopIcon, iconPx } from './icons';
import { composerIconSize } from './PaneComposerToolbarLeft';

export type PaneComposerSendMode = 'send' | 'stop' | 'retry';

/** The glyph on the send plate; a change of glyph cross-scales. */
export type PaneComposerGlyph = 'send' | 'send-next' | 'stop' | 'retry' | 'resume';

export function composerGlyph(sendMode: PaneComposerSendMode, streaming: boolean, resumeTurn: boolean): PaneComposerGlyph {
  if (sendMode === 'stop') return 'stop';
  if (sendMode === 'retry') return resumeTurn ? 'resume' : 'retry';
  return streaming ? 'send-next' : 'send';
}

function PlateGlyph({ glyph, px }: { glyph: PaneComposerGlyph; px: number }) {
  switch (glyph) {
    case 'retry':
      return <RetryIcon size={px} />;
    case 'stop':
      return <StopIcon size={px} filled />;
    case 'resume':
      return <PlayIcon size={px} filled />;
    case 'send':
    case 'send-next':
      return <SendIcon size={px} queued={glyph === 'send-next'} />;
  }
}

// The outgoing glyph shrinks away fast while the next one settles in its
// place (popLayout lifts the outgoing one out of the plate's layout, so the
// two never sit side by side). Reduced motion keeps only the fade.
const GLYPH_INITIAL = { opacity: 0, scale: 0.5 };
const GLYPH_ANIMATE = { opacity: 1, scale: 1, transition: SPRING.snappy };
const GLYPH_EXIT = { opacity: 0, scale: 0.5, transition: { duration: DUR.soft, ease: EASE.out } };

interface PaneComposerActionsProps {
  draftHasText: boolean;
  sendMode: PaneComposerSendMode;
  streaming: boolean;
  sendDisabled: boolean;
  onBranch: () => void;
  onSend: () => void;
  onStop: () => void;
  onRetry: () => void;
  allowBranch?: boolean;
  /** An uncertain outcome checks the original task instead of resending it. */
  inspectOriginal?: boolean;
  checkingOriginal?: boolean;
  /** A restart cut the last turn short: the retry action carries it on instead of resending it. */
  resumeTurn?: boolean;
  /** Context window usage percentage (0–100). Shows ring indicator when present. */
  contextUsagePercentage?: number | null;
  /** Token breakdown for the ring tooltip. */
  usageSummary?: ContextRingProps['usageSummary'];
  /** What Stop also ends (e.g. a running workflow); shown as its tooltip. */
  stopHint?: string;
  steer?: { busy: boolean; count: number; onSteer: () => void };
}

export function PaneComposerActions({
  draftHasText,
  sendMode,
  streaming,
  sendDisabled,
  onBranch,
  onSend,
  onStop,
  onRetry,
  allowBranch = true,
  inspectOriginal = false,
  checkingOriginal = false,
  resumeTurn = false,
  contextUsagePercentage,
  usageSummary,
  stopHint,
  steer,
}: PaneComposerActionsProps) {
  const phone = usePhoneLayout();
  // Send/Stop/Retry glyphs sit on the inset plate (index.css): 14px on its 26px, 16px on a phone's 32px.
  const glyph = iconPx(phone ? 'lg' : 'md');
  const glyphKind = composerGlyph(sendMode, streaming, resumeTurn);
  return (
    <>
      <ContextRing percentage={contextUsagePercentage} usageSummary={usageSummary} />
      {draftHasText && allowBranch && (
        <button
          type="button"
          className="t-action-btn is-outline"
          onClick={onBranch}
          aria-label={`Branch (${kbd('mod', 'enter')})`}
        >
          <BranchIcon size={composerIconSize(phone)} />
          <span className="t-action-kbd">
            Branch <span className="t-action-kbd-key">{kbd('mod', 'enter')}</span>
          </span>
        </button>
      )}

      {steer && (
        <Button className="composer-steer" data-phone={phone || undefined} busy={steer.busy}
          busyLabel={phone ? undefined : 'Steering…'} aria-label={steer.busy ? 'Steering…' : 'Steer'}
          aria-keyshortcuts="Alt+Enter" onClick={steer.onSteer}>
          <CornerDownRightIcon size={composerIconSize(phone)} />
          {phone ? <span className="composer-steer-count" aria-hidden="true">{steer.count}</span>
            : <>Steer <span className="composer-steer-key" aria-hidden="true">{kbd('alt', 'enter')}</span></>}
        </Button>
      )}
      <button
        type="button"
        className={
          sendMode === 'stop' || sendMode === 'retry'
            ? 't-action-btn is-primary'
            : streaming && !sendDisabled
              ? 't-action-btn is-queue'
              : 't-action-btn is-primary'
        }
        onClick={
          sendMode === 'stop'
            ? onStop
            : sendMode === 'retry'
              ? onRetry
              : onSend
        }
        disabled={sendMode === 'send' ? sendDisabled : sendMode === 'retry' && checkingOriginal}
        title={sendMode === 'stop' ? stopHint : undefined}
        aria-label={
          sendMode === 'stop'
            ? stopHint ? `Stop stream. ${stopHint}` : 'Stop stream'
          : sendMode === 'retry'
              ? resumeTurn ? 'Resume the interrupted turn' : inspectOriginal ? 'Check original turn' : 'Retry last turn'
              : streaming
                ? 'Send next (Enter). Sends after the current response'
                : 'Send (Enter)'
        }
      >
        <AnimatePresence initial={false} mode="popLayout">
          <motion.span
            key={glyphKind}
            data-glyph={glyphKind}
            aria-hidden="true"
            style={{ display: 'inline-flex' }}
            initial={GLYPH_INITIAL}
            animate={GLYPH_ANIMATE}
            exit={GLYPH_EXIT}
          >
            <PlateGlyph glyph={glyphKind} px={glyph} />
          </motion.span>
        </AnimatePresence>
        <span className="t-action-kbd">
          {sendMode === 'stop'
            ? 'Stop'
            : sendMode === 'retry'
              ? resumeTurn ? 'Resume' : inspectOriginal ? checkingOriginal ? 'Checking…' : 'Check result' : 'Retry'
              : <>{streaming ? 'Send next' : 'Send'} <span className="t-action-kbd-key">{kbd('enter')}</span></>
          }
        </span>
      </button>
    </>
  );
}
