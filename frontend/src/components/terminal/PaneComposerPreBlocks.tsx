import { useState, useRef, useEffect } from 'react';
import { AnimatePresence, motion, useIsPresent, useReducedMotionConfig, type TargetAndTransition } from 'motion/react';
import type { ChatNodeState, PendingComment, PendingQueuedMessage } from '../../state/chatTypes';
import { nextQueuedBatch } from '../../state/chatCommands';
import { buildSlashEntries, resolveSlashRun, type SlashEntry } from '../../state/slashEntries';
import { artifactHasImagePreview } from 'michi-shared';
import { attachmentImageUrl } from '../../services/api/artifacts';
import { DUR, EASE } from '../../motion/tokens';
import { useFresh } from '../../motion/useFresh';
import { Button } from '../ui/controls';
import { AssistantAttachmentsPreBlock } from './assistant/AssistantAttachments';
import { CloseIcon, EditIcon, FileIcon } from './icons';
import { oneLine, sourceMeta } from './ContextItem';
import { ContextTray } from './ContextTray';
import { useReviewDrafts } from '../../state/reviewDrafts';
import { ReviewSendButton } from './review/ReviewSend';

const QUEUED_FADE_OUT = { duration: DUR.dismiss, ease: 'linear' } as const;
const QUEUED_FOLD = { duration: 0.2, ease: EASE.drawer, opacity: QUEUED_FADE_OUT } as const;

/** A queued line leaving folds away, and the lines under it close up; its bubble fades in in the transcript. */
const QUEUED_LINE_EXIT: TargetAndTransition = { opacity: 0, height: 0, overflow: 'hidden', transition: QUEUED_FOLD };

/** The queue leaves with its last line. */
const QUEUE_EXIT: TargetAndTransition = { ...QUEUED_LINE_EXIT, paddingTop: 0 };

/** Reduced motion snaps the height, which would cut the fade short, so a line and the queue only fade. */
const QUEUED_EXIT_REDUCED: TargetAndTransition = { opacity: 0, transition: QUEUED_FADE_OUT };

const NO_QUEUE: readonly PendingQueuedMessage[] = [];
const NO_COMMENTS: readonly PendingComment[] = [];
const LOCAL_SLASH_ENTRIES = buildSlashEntries({});

export function queueSteer(
  queued: readonly PendingQueuedMessage[], slashEntries: readonly SlashEntry[] | undefined,
  canSteer: boolean, paused: boolean, steering: boolean,
): { ids: string[]; busy: boolean } | null {
  if (!canSteer || paused || !queued.length) return null;
  if (steering || queued.some((entry) => entry.steering)) return { ids: [], busy: true };
  const entries = slashEntries ?? LOCAL_SLASH_ENTRIES;
  const next = nextQueuedBatch(queued, entries);
  if (!next.length || resolveSlashRun(next[0].value, entries, next[0].slash?.entry)?.kind === 'skill') return null;
  return { ids: next.map((entry) => entry.id), busy: false };
}

export interface PanePendingAttachment {
  id: string;
  name: string;
  absPath: string;
  /** Workspace-relative path (e.g. ".attachments/img.png"). Present for uploaded files. */
  relPath?: string;
  /** Workspace whose folder holds the file; absent means the composer's own.
   *  The Home composer keeps its attachments across a workspace switch, so
   *  this can differ from the workspace the message goes to. */
  workspaceId?: string;
}

interface PaneComposerPreBlocksProps {
  node: ChatNodeState;
  quoteMaxLines: number;
  quotedText: string | null;
  pendingAttachments: readonly PanePendingAttachment[];
  /** The workspace the pending attachments were uploaded to: the pane's own, not the shell's. */
  workspaceId?: string;
  /** The chat's / entries: a queued message that runs a skill is a turn of its own, never steered. */
  slashEntries?: readonly SlashEntry[];
  /** A steer request is on its way. */
  steeringQueued: boolean;
  /** Take an entry back into the composer. */
  onRestoreQueued: (queueId: string) => void;
  /** Send a paused queue now. */
  onSendQueuedNow: () => void;
  onEditPendingComment: (commentId: string, body: string) => void;
  onRemovePendingComment: (commentId: string) => void;
  onDismissQuote: () => void;
  onRemovePendingAttachment: (attachmentId: string) => void;
}

export function PaneComposerPreBlocks({
  node,
  quoteMaxLines,
  quotedText,
  pendingAttachments,
  workspaceId,
  slashEntries,
  steeringQueued,
  onRestoreQueued,
  onSendQueuedNow,
  onEditPendingComment,
  onRemovePendingComment,
  onDismissQuote,
  onRemovePendingAttachment,
}: PaneComposerPreBlocksProps) {
  const queued = node.pendingQueued ?? NO_QUEUE;
  // A quote has no timestamp: it is new when it appears after the composer mounted.
  const mountedRef = useRef(false);
  useEffect(() => { mountedRef.current = true; }, []);
  const quoteMeta = sourceMeta(node.composerDraft?.quoteSource, false);
  // The review tray of this chat: what its review cards queued for one Send.
  const review = useReviewDrafts(node.nodeId);

  return (
    <>
      <AssistantAttachmentsPreBlock nodeId={node.nodeId} />

      <AnimatePresence initial={false}>
        {queued.length > 0 && (
          <QueueBlock
            key="queue"
            queued={queued}
            slashEntries={slashEntries ?? LOCAL_SLASH_ENTRIES}
            paused={!!node.queueErrored}
            stopped={!!node.queueStopped}
            steering={steeringQueued}
            onSendNow={node.status !== 'streaming' ? onSendQueuedNow : undefined}
            onRestore={onRestoreQueued}
          />
        )}
      </AnimatePresence>

      <ContextTray
        comments={node.pendingComments ?? NO_COMMENTS}
        quotedText={quotedText}
        quoteMeta={quoteMeta}
        quoteMaxLines={quoteMaxLines}
        afterMount={mountedRef}
        onEditComment={onEditPendingComment}
        onRemoveComment={onRemovePendingComment}
        onDismissQuote={onDismissQuote}
        reviewDrafts={review.drafts}
        onRemoveReviewDraft={review.remove}
        reviewSend={review.drafts.length > 0
          ? <ReviewSendButton chatNodeId={node.nodeId} count={review.drafts.length} streaming={node.status === 'streaming'} />
          : undefined}
      />

      <PendingAttachmentRow items={pendingAttachments} workspaceId={workspaceId} onRemove={onRemovePendingAttachment} />
    </>
  );
}

/** The composer's pending attachments: image thumbnails, other files as chips. */
export function PendingAttachmentRow({ items, workspaceId, onRemove }: {
  items: readonly PanePendingAttachment[];
  workspaceId?: string;
  onRemove: (attachmentId: string) => void;
}) {
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
  if (items.length === 0) return null;
  return (
    <div className="t-att-pending-row">
      {items.map((p) => {
        const thumbSrc = artifactHasImagePreview(p.name) ? attachmentImageUrl(p.workspaceId ?? workspaceId, p) : null;

        if (thumbSrc && !broken.has(thumbSrc)) {
          return (
            <span key={p.id} title={p.name} className="t-att-pending-item t-reveal-host" style={{ display: 'inline-block' }}>
              <img
                src={thumbSrc}
                alt={p.name}
                onError={() => setBroken((prev) => new Set(prev).add(thumbSrc))}
                style={{ width: 64, height: 64, objectFit: 'cover', display: 'block' }}
              />
              <button
                type="button"
                className="t-att-pending-x t-reveal"
                aria-label={`Remove ${p.name}`}
                onClick={() => onRemove(p.id)}
              >
                <CloseIcon size="sm" />
              </button>
            </span>
          );
        }

        return (
          <span key={p.id} className="t-att-pending-item t-att-pending-file t-reveal-host" title={p.absPath}>
            <FileIcon size="sm" style={{ opacity: 0.7, flexShrink: 0 }} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 120 }}>
              {p.name}
            </span>
            <button
              type="button"
              className="t-att-pending-x t-reveal"
              aria-label={`Remove ${p.name}`}
              onClick={() => onRemove(p.id)}
            >
              <CloseIcon size="sm" />
            </button>
          </span>
        );
      })}
    </div>
  );
}

/** What the queue's caption says: its first words carry the state, the rest when it goes. */
function queueStatus(count: number, paused: boolean, stopped: boolean, together: boolean, steering: boolean): [lead: string, rest: string] {
  if (paused) return [stopped ? 'Paused after Stop' : 'Paused · the reply failed', count > 1 ? ` · ${count} queued` : ''];
  const lead = count === 1 ? 'Queued' : `${count} queued`;
  // A steer request is taking part of the queue now: when what is left goes is said again once it settles.
  if (steering) return [lead, ''];
  if (count === 1) return [lead, ' · sends when the reply ends'];
  // A command, a skill and a block's answer each go alone (nextQueuedBatch), so such a queue takes several turns.
  return [lead, together ? ' · sent as one message when the reply ends' : ' · sent in order as replies end'];
}

/**
 * The queue above the prompt (.t-queue in index.css): each message is a line
 * already entered there, which a click takes back to edit. One caption says
 * when the queue goes and holds the one action that changes that. While the
 * queue leaves it is out of the a11y tree and inert.
 */
function QueueBlock({ queued, slashEntries, paused, stopped, steering, onSendNow, onRestore }: {
  queued: readonly PendingQueuedMessage[];
  slashEntries: readonly SlashEntry[];
  /** The queue waits for the user: its turn errored, or was stopped (stopped). */
  paused: boolean;
  stopped: boolean;
  steering: boolean;
  /** Absent while a turn runs. */
  onSendNow?: () => void;
  onRestore: (queueId: string) => void;
}) {
  const present = useIsPresent();
  const fresh = useFresh(queued[0].queuedAt);
  const reduced = useReducedMotionConfig() === true;
  const busy = steering || queued.some((entry) => entry.steering);
  const [lead, rest] = queueStatus(queued.length, paused, stopped, nextQueuedBatch(queued, slashEntries).length === queued.length, busy);
  return (
    <motion.div
      exit={reduced ? QUEUED_EXIT_REDUCED : QUEUE_EXIT}
      className="t-queue"
      data-tone={paused ? (stopped ? 'stopped' : 'failed') : undefined}
      aria-hidden={present ? undefined : true}
      inert={!present}
    >
      <div className="t-queue-cap" data-fresh={fresh || undefined}>
        <span><span className="t-queue-lead">{lead}</span>{rest}</span>
        {paused && onSendNow && <Button size="sm" onClick={onSendNow}>Send now</Button>}
      </div>
      <ol className="t-queue-lines" aria-label="Queued messages">
        <AnimatePresence initial={false}>
          {queued.map((entry) => (
            <QueuedLine key={entry.id} entry={entry} reduced={reduced} disabled={busy} onRestore={onRestore} />
          ))}
        </AnimatePresence>
      </ol>
    </motion.div>
  );
}

/** One queued message. While it leaves it is out of the a11y tree and inert. */
function QueuedLine({ entry, reduced, disabled, onRestore }: {
  entry: PendingQueuedMessage;
  reduced: boolean;
  /** A steer request is taking the queue. */
  disabled: boolean;
  onRestore: (queueId: string) => void;
}) {
  const present = useIsPresent();
  const fresh = useFresh(entry.queuedAt);
  const text = oneLine(entry.value);
  const files = entry.attachments;
  const filesLabel = files.length === 1 ? files[0].name : `${files.length} files`;
  // A message can be comments alone, or files alone: its line still says what it carries.
  const comments = entry.comments?.length ?? 0;
  const standIn = !text && comments > 0 ? `${comments} comment${comments === 1 ? '' : 's'}` : '';
  const name = text || [standIn, files.length > 0 ? filesLabel : ''].filter(Boolean).join(', ');
  return (
    <motion.li
      exit={reduced ? QUEUED_EXIT_REDUCED : QUEUED_LINE_EXIT}
      aria-hidden={present ? undefined : true}
      inert={!present}
    >
      <button
        type="button"
        className="t-queue-line t-reveal-host"
        data-fresh={fresh || undefined}
        aria-label={name ? `Edit queued message: ${name}` : 'Edit queued message'}
        aria-disabled={disabled || undefined}
        onClick={disabled ? undefined : () => onRestore(entry.id)}
      >
        {/* The prompt under it is "›_": the same two glyphs keep the text in its column at any size. */}
        <span className="t-queue-mark" aria-hidden="true">›<span>_</span></span>
        <span className="t-queue-text" data-stand-in={standIn ? true : undefined}>{text || standIn}</span>
        {files.length > 0 && (
          <span className="t-queue-att" title={files.map((file) => file.name).join('\n')}>
            <FileIcon size="sm" />
            <span>{filesLabel}</span>
          </span>
        )}
        <EditIcon size="sm" className="t-queue-edit t-reveal" />
      </button>
    </motion.li>
  );
}
