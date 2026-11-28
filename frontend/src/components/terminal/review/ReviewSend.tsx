import { useRef, useState } from 'react';
import { toast } from 'sonner';
import type { ReviewDraftRecord, ReviewHandoff, ReviewSendPreview } from 'michi-shared';
import { crSourceOf, reviewDraftTarget, reviewForeignKey } from 'michi-shared';
import { ackReviewHandoff, prepareReviewSend, sendReviewDrafts } from '../../../services/api/reviewDrafts';
import { invalidateReviewData } from './reviewDataPort';
import { useOptionalChatActions } from '../../../state/chatStore';
import { loadReviewDrafts, settleReviewDrafts } from '../../../state/reviewDrafts';
import { Button } from '../../ui/controls';
import { ModalShell } from '../../ui/ModalShell';
import { ChatIcon, WarningIcon } from '../icons';
import {
  REVIEW_OUTCOME_LABEL, ReviewDraftGlyph, reviewDraftText, reviewDraftTone, reviewDraftWhere, reviewDraftTitle,
} from './reviewDraftMeta';

/**
 * The tray's one Send. It re-reads the CRs first (prepare): when anything
 * goes to a CR, the person approves the exact list in a dialog (each CR with
 * who will see it, the drafts already in review service that publishing takes along,
 * and Michi's items), and only then does Send write. Michi's items come back
 * as one hand-off, sent as the chat's next message through the chat's own
 * path (queued behind a running reply), and acknowledged once it took it.
 */

export interface ReviewSendButtonProps {
  chatNodeId: string;
  /** Live drafts in the tray. */
  count: number;
  /** The chat is answering: the hand-off waits in its queue. */
  streaming: boolean;
}

type Phase = 'idle' | 'checking' | 'open' | 'sending';

export function ReviewSendButton({ chatNodeId, count, streaming }: ReviewSendButtonProps) {
  const chat = useOptionalChatActions();
  const [phase, setPhase] = useState<Phase>('idle');
  const [preview, setPreview] = useState<ReviewSendPreview | null>(null);
  const streamingRef = useRef(streaming);
  streamingRef.current = streaming;

  const deliver = (handoff: ReviewHandoff) => {
    const release = () => void ackReviewHandoff({ chatNodeId, ids: handoff.ids, outcome: 'released' }).then(() => loadReviewDrafts(true), () => undefined);
    if (!chat) { release(); return; }
    if (streamingRef.current) {
      chat.queueMessage(chatNodeId, {
        id: `q-review-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        value: handoff.text, mentions: [], attachments: [], queuedAt: Date.now(),
      });
    } else {
      chat.sendMessage(chatNodeId, handoff.text, { displayText: handoff.display, keepDraft: true, onRejected: release });
    }
    void ackReviewHandoff({ chatNodeId, ids: handoff.ids, outcome: 'delivered' }).then(() => loadReviewDrafts(true), () => undefined);
  };

  const check = async (): Promise<ReviewSendPreview | null> => {
    try {
      return await prepareReviewSend(chatNodeId);
    } catch {
      toast.error('Couldn’t check the tray');
      return null;
    }
  };

  const send = async (approved: ReviewSendPreview) => {
    setPhase('sending');
    try {
      const answer = await sendReviewDrafts({
        chatNodeId, ids: approved.tray.map((d) => d.id), foreign: approved.foreign.map(reviewForeignKey), digest: approved.digest,
      });
      if (!answer.ok) {
        // The tray or review service moved since the approval: show the list as it is now.
        const fresh = await check();
        setPreview(fresh);
        setPhase(fresh ? 'open' : 'idle');
        return;
      }
      settleReviewDrafts(answer.result.results);
      // review service changed under these CRs: the next look reads them again.
      invalidateReviewData();
      if (answer.result.handoff) deliver(answer.result.handoff);
      if (answer.result.stopped) toast.error(answer.result.stopped === 'unknown_outcome' ? 'A write to review service was not confirmed' : answer.result.stopped === 'remote_drafts_changed' ? 'New drafts appeared in review service' : 'Couldn’t reach review service');
      void loadReviewDrafts(true);
      setPreview(null);
      setPhase('idle');
    } catch {
      toast.error('Send failed');
      void loadReviewDrafts(true);
      setPhase(preview ? 'open' : 'idle');
    }
  };

  const start = async () => {
    if (phase !== 'idle') return;
    setPhase('checking');
    const next = await check();
    if (!next) { setPhase('idle'); return; }
    const toCr = next.tray.some((d) => reviewDraftTarget(d.kind) === 'cr');
    // Nothing leaves for review service: Michi's and local items go without a dialog.
    if (!toCr && !next.foreign.length && !next.blocked) { await send(next); return; }
    setPreview(next);
    setPhase('open');
  };

  const busy = phase === 'checking' || phase === 'sending';
  return (
    <>
      <Button
        size="sm"
        variant="primary"
        className="t-rv-send"
        busy={busy}
        busyLabel="Sending…"
        aria-haspopup="dialog"
        onClick={() => void start()}
      >
        {`Send ${count}`}
      </Button>
      {preview && (
        <ReviewSendDialog
          preview={preview}
          sending={phase === 'sending'}
          onCancel={() => { setPreview(null); setPhase('idle'); }}
          onRetry={async () => { const fresh = await check(); if (fresh) setPreview(fresh); }}
          onSend={() => void send(preview)}
        />
      )}
    </>
  );
}

const initials = (login: string) => login.replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toUpperCase() || '?';

export interface ReviewSendDialogProps {
  preview: ReviewSendPreview;
  sending: boolean;
  onCancel: () => void;
  onRetry: () => void;
  onSend: () => void;
}

/** The approval: the exact list, grouped by where it goes. */
export function ReviewSendDialog({ preview, sending, onCancel, onRetry, onSend }: ReviewSendDialogProps) {
  const drops = new Map(preview.drops.map((drop) => [drop.id, drop.reason]));
  const going = preview.tray.filter((d) => !drops.has(d.id));
  const n = going.length;
  const title = `Send ${n}`;
  const crOrder: string[] = [];
  const byCr = new Map<string, ReviewDraftRecord[]>();
  const michi: ReviewDraftRecord[] = [];
  for (const draft of preview.tray) {
    const cr = reviewDraftTarget(draft.kind) === 'cr' ? crSourceOf(draft.sourceKey)?.crId : undefined;
    if (!cr) { michi.push(draft); continue; }
    if (!byCr.has(cr)) { byCr.set(cr, []); crOrder.push(cr); }
    byCr.get(cr)!.push(draft);
  }
  const crInfo = new Map(preview.crs.map((cr) => [cr.crId, cr]));
  const blocked = preview.blocked;

  return (
    <ModalShell open onClose={onCancel} title={title} width={460} aria-label={title}>
      <div className="t-rv-pub">
        {crOrder.map((crId) => {
          const info = crInfo.get(crId);
          return (
            <section key={crId} className="t-rv-pub-group" aria-label={crId}>
              <header className="t-rv-pub-head">
                <span className="t-rv-pub-cr">{crId}</span>
                {info && !info.readable && (
                  <>
                    <span className="t-rv-pub-failed" title="Couldn’t read the CR"><WarningIcon size="sm" /><span className="sr-only">Couldn’t read the CR</span></span>
                    <Button size="sm" variant="ghost" onClick={onRetry}>Retry</Button>
                  </>
                )}
                <span className="t-rv-pub-aud" title={`Everyone on ${crId} sees these`}>
                  {(info?.reviewers ?? []).slice(0, 6).map((login) => (
                    <span key={login} className="t-rv-av" aria-hidden>{initials(login)}</span>
                  ))}
                  <span className="sr-only">{`Seen by ${(info?.reviewers ?? []).join(', ')}`}</span>
                </span>
              </header>
              <ul className="t-rv-pub-list">
                {byCr.get(crId)!.map((draft) => <PublishRow key={draft.id} draft={draft} dropped={drops.get(draft.id)} />)}
              </ul>
            </section>
          );
        })}
        {preview.foreign.length > 0 && (
          <section className="t-rv-pub-group" data-tone="warn" aria-label="Also goes out: drafts already in review service">
            <header className="t-rv-pub-head is-warn">Also goes out: drafts already in review service</header>
            <ul className="t-rv-pub-list">
              {preview.foreign.map((draft) => (
                <li key={reviewForeignKey(draft)} className="t-rv-pub-item" data-tone="cr" title={`${draft.crId} r${draft.revision}`}>
                  <span className="t-rv-pub-mark" aria-hidden><ChatIcon size="sm" /></span>
                  {draft.where && <span className="t-rv-pub-where">{draft.where}</span>}
                  <span className="t-rv-pub-text">{draft.text}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
        {michi.length > 0 && (
          <section className="t-rv-pub-group" aria-label="Michi">
            <header className="t-rv-pub-head">Michi</header>
            <ul className="t-rv-pub-list">
              {michi.map((draft) => <PublishRow key={draft.id} draft={draft} />)}
            </ul>
          </section>
        )}
      </div>
      {blocked && (
        <div className="t-rv-pub-status" role="status">
          <WarningIcon size="sm" />
          <span>{blocked === 'unknown_outcome' ? 'An earlier write is unconfirmed' : 'Sending from another window'}</span>
          <Button size="sm" variant="ghost" onClick={onRetry}>Retry</Button>
        </div>
      )}
      <div className="t-rv-pub-foot">
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button
          variant="primary"
          busy={sending}
          busyLabel="Sending…"
          disabled={n === 0 || !!blocked}
          onClick={onSend}
        >
          Send
        </Button>
      </div>
    </ModalShell>
  );
}

function PublishRow({ draft, dropped }: { draft: ReviewDraftRecord; dropped?: keyof typeof REVIEW_OUTCOME_LABEL }) {
  const where = reviewDraftWhere(draft);
  return (
    <li className="t-rv-pub-item" data-tone={reviewDraftTone(draft.kind)} data-dropped={dropped ? true : undefined} title={reviewDraftTitle(draft)}>
      <span className="t-rv-pub-mark" aria-hidden><ReviewDraftGlyph kind={draft.kind} /></span>
      {where && <span className="t-rv-pub-where">{where}</span>}
      <span className="t-rv-pub-text">{reviewDraftText(draft)}</span>
      {dropped && (
        <span className="t-rv-pub-drop" title={REVIEW_OUTCOME_LABEL[dropped]}>
          <WarningIcon size="sm" />
          <span className="sr-only">{REVIEW_OUTCOME_LABEL[dropped]}</span>
        </span>
      )}
    </li>
  );
}
