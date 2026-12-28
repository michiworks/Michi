import React, { useContext, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, PresenceContext, motion } from 'motion/react';
import type { ChatMessage } from '../../state/chatTypes';
import { deriveDiffReceipt, type DiffFileEntry } from '../../lib/turnDiffReceipt';
import { EASE } from '../../motion/tokens';
import { Reveal } from './agentBlockMotion';
import { TurningChevronRightIcon } from './icons';
import { DiffModal } from './DiffModal';
import { SeatMore } from './Seat';
import { ReviewChatContext, useBoundReviewOpener } from './review/reviewChat';
import { ToolPathRootsContext } from './AgentLineBlocks';
import { shortPath } from './toolCallGrouping/toolStep';
import './WorkRow.css';
import './DiffReceipt.css';

export interface DiffReceiptProps {
  /** The turn's final assistant message (tool calls live here). */
  message: ChatMessage;
  /** Workspace owning the pane — needed for the click-to-diff endpoint. */
  workspaceId: string;
  /** Grow in on mount: the turn just ended on screen (read on mount only).
   *  A receipt there when the transcript opens renders settled. */
  enter?: boolean;
}

/** A receipt arriving at the turn's end grows in under the reply (180ms). */
const RECEIPT_FROM = { height: 0, opacity: 0, overflow: 'hidden' } as const;
const RECEIPT_TO = {
  height: 'auto',
  opacity: 1,
  transition: { height: { duration: 0.18, ease: EASE.out }, opacity: { duration: 0.14, ease: 'linear' } },
  transitionEnd: { overflow: 'visible' },
} as const;
/** Keeps the receipt's margin inside the growing box, clipping or not. */
const RECEIPT_GROW_STYLE: React.CSSProperties = { display: 'flow-root' };

/** The files an opened receipt lists before "N more". */
const FILES_SHOWN = 6;
const SQUARES = 5;

/** Five squares, shared between the lines added and removed: whole squares only, at least one for either that has lines. */
function squares(added: number, removed: number): Array<'add' | 'del' | 'rest'> {
  const share = (lines: number) => (lines > 0 ? Math.max(1, Math.floor((lines / (added + removed)) * SQUARES)) : 0);
  const [add, del] = [share(added), share(removed)];
  return Array.from({ length: SQUARES }, (_, i) => (i < add ? 'add' : i < add + del ? 'del' : 'rest'));
}

function FileRow({ file, label, onOpen }: { file: DiffFileEntry; label: string; onOpen: () => void }) {
  return (
    <button type="button" data-testid="diff-receipt-file" className="diff-receipt__file" onClick={onOpen} title={`show diff for ${file.path}`}>
      <span className="diff-receipt__name">{label}</span>
      {file.countsKnown && (
        <>
          <span className="diff-receipt__counts">+{file.added} −{file.removed}</span>
          <span className="diff-receipt__bar" aria-hidden="true">
            {squares(file.added, file.removed).map((kind, i) => <i key={i} data-kind={kind} />)}
          </span>
        </>
      )}
    </button>
  );
}

/**
 * Turn diff receipt — a compact "N files changed (+X −Y)" line rendered
 * below the last assistant message of a completed turn. Opened, the line and
 * its files stand on one raised ground (`.chat-ground`); clicking a file opens
 * the chat's Review, or a read-only unified-diff modal.
 *
 * Renders nothing when the turn had no successful write/edit tool calls.
 * The caller gates on turn completion (status !== 'streaming').
 */
export function DiffReceipt({ message, workspaceId, enter = false }: DiffReceiptProps) {
  const receipt = useMemo(() => deriveDiffReceipt(message), [message]);
  const [expanded, setExpanded] = useState(false);
  const [all, setAll] = useState(false);
  const openedByClickRef = useRef(false);
  const restByClickRef = useRef(false);
  const restRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (all && restByClickRef.current) restRef.current?.querySelector('button')?.focus({ preventScroll: true });
    restByClickRef.current = false;
  }, [all]);
  const [diffPath, setDiffPath] = useState<string | null>(null);
  // Decided once, so the element tree never changes under the receipt.
  const [grows] = useState(enter);
  // In a chat on the strip a file opens in the chat's Review, on this turn; elsewhere in the diff dialog.
  const chatNodeId = useContext(ReviewChatContext);
  const openReview = useBoundReviewOpener();
  // A file is named as the tool lines name it, from its workspace folder; the whole path is in its tooltip.
  const pathRoots = useContext(ToolPathRootsContext);
  const openFile = (path: string) => {
    if (chatNodeId && openReview?.({ kind: 'turn', workspaceId, nodeId: chatNodeId, turnId: message.id }, { file: path })) return;
    setDiffPath(path);
  };

  if (!receipt) return null;

  const { files, totalAdded, totalRemoved } = receipt;
  const fileWord = files.length === 1 ? 'file' : 'files';
  // The same place in two roots (a project and its worktree) reads alike: those say their whole path.
  const short = files.map((f) => shortPath(f.path, pathRoots));
  const labelOf = (path: string) => {
    const label = shortPath(path, pathRoots);
    return short.indexOf(label) === short.lastIndexOf(label) ? label : path;
  };
  // Subagent-relayed / Codex edits recover the path but not the line deltas,
  // so their counts are 0 and would render a misleading "+0 −0". Only show
  // the totals when every file's counts are locally derivable; otherwise the
  // click-through diff (live `git diff`) is the source of truth.
  const showTotals = files.every((f) => f.countsKnown);

  const shown = files.slice(0, FILES_SHOWN);
  const rest = files.slice(FILES_SHOWN);
  const row = (f: DiffFileEntry) => <FileRow key={f.path} file={f} label={labelOf(f.path)} onOpen={() => openFile(f.path)} />;

  const card = (
    <div data-testid="diff-receipt" className={expanded ? 'diff-receipt chat-ground' : 'diff-receipt'}>
      {/* The ground's room over the title grows with the list, so the clicked line slides and never jumps. */}
      <Reveal show={expanded}><div className="diff-receipt__room" /></Reveal>
      <button
        type="button"
        data-testid="diff-receipt-header"
        onClick={() => { openedByClickRef.current = !expanded; setExpanded(!expanded); }}
        className="t-hover-fg diff-receipt__head"
        aria-expanded={expanded}
      >
        <span className="diff-receipt__sign">±</span>
        <span className="diff-receipt__words">
          <span className="diff-receipt__title">{files.length} {fileWord} changed</span>
          {showTotals && (
            <>
              {' '}
              <span className="diff-receipt__totals">
                <span className="diff-receipt__added">+{totalAdded}</span>{' '}
                <span className="diff-receipt__removed">−{totalRemoved}</span>
              </span>
            </>
          )}
        </span>
        {/* One › that turns 90° while open (UX-PD-02). */}
        <TurningChevronRightIcon size="sm" className="diff-receipt__turn" groupClassName="diff-receipt__chev" />
      </button>

      {/* The file list opens and closes as a height disclosure (260/160ms). */}
      <Reveal show={expanded} scrollOnOpen={openedByClickRef}
        find={{ probe: (query) => files.some((f) => query.text(labelOf(f.path))), reveal: () => setExpanded(true) }}>
        <div className="diff-receipt__files">
          {shown.map(row)}
          {rest.length > 0 && !all && (
            <SeatMore button={{ onClick: () => { restByClickRef.current = true; setAll(true); } }}>{rest.length} more</SeatMore>
          )}
          <Reveal show={all} find={{ probe: (query) => rest.some((f) => query.text(labelOf(f.path))), reveal: () => setAll(true) }}>
            <div ref={restRef}>{rest.map(row)}</div>
          </Reveal>
        </div>
      </Reveal>

      {/* ModalShell plays its exit (110ms) when it leaves this presence. */}
      <AnimatePresence>
        {diffPath && (
          <DiffModal
            key={diffPath}
            workspaceId={workspaceId}
            filePath={diffPath}
            onClose={() => setDiffPath(null)}
          />
        )}
      </AnimatePresence>
    </div>
  );
  if (!grows) return card;
  return (
    // Its own entrance: an enclosing AnimatePresence child must not settle it.
    <PresenceContext.Provider value={null}>
      <motion.div initial={RECEIPT_FROM} animate={RECEIPT_TO} style={RECEIPT_GROW_STYLE}>
        {card}
      </motion.div>
    </PresenceContext.Provider>
  );
}
