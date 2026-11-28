import { useEffect, useRef, useState } from 'react';
import type { ReviewAnchor, ReviewDraftKind, ReviewDraftRecord } from 'michi-shared';
import { crSourceOf } from 'michi-shared';
import { isImeComposing } from '../../../lib/ime';
import { useReviewDrafts, type ReviewDraftAdd } from '../../../state/reviewDrafts';
import { Button } from '../../ui/controls';
import { CheckIcon, CloseIcon } from '../icons';
import { REVIEW_KIND_LABEL, ReviewDraftGlyph, reviewDraftTone, reviewDraftTitle } from './reviewDraftMeta';

/**
 * A review card's actions (thread cards in the Review pane, Michi's cards in
 * the chat). Every one is a draft in the chat's tray until its one Send:
 * a toggle (aria-pressed) adds the draft and takes it back; Reply opens a
 * field whose Enter adds a reply. The card's text drafts (replies, questions
 * to Michi) show under the buttons, each removable. Nothing here writes to
 * review service or starts Michi.
 */

export interface ReviewCardThread {
  /** CR threads go by their first comment's review service ref (r2p6); other sources by their own id. */
  id: string;
  resolved: boolean;
  anchor: ReviewAnchor | null;
  /** Who started it: names the reply field. */
  author?: string;
  /** Michi's drafted reply, when it wrote one. */
  michiReply?: string;
  /** The code already changed for it: Let Michi fix is gone. */
  fixed?: boolean;
  /** A note of the person's own (no CR thread): only Let Michi fix. */
  note?: boolean;
}

export interface ReviewCardFinding {
  id: string;
  anchor: ReviewAnchor;
  title: string;
  suggestion?: { del: string[]; add: string[] };
  /** Michi's wording for the comment it would post. */
  draftComment?: string;
}

export interface ReviewCardActionsProps {
  chatNodeId: string;
  sourceKey: string;
  thread?: ReviewCardThread;
  finding?: ReviewCardFinding;
  /** The CR description card: Michi's proposed description. */
  description?: { proposed: string };
  /** A merged CR: no CR writes and no fixes, only dismissing Michi's finding; the ask field stays. */
  readOnly?: boolean;
}

interface ToggleSpec {
  label: string;
  input: ReviewDraftAdd;
  /** Find it as a Michi-drafted reply rather than a toggle of its kind. */
  fromMichiDraft?: boolean;
}

const suggestionText = (suggestion: NonNullable<ReviewCardFinding['suggestion']>): string =>
  [...suggestion.del.map((line) => `- ${line}`), ...suggestion.add.map((line) => `+ ${line}`)].join('\n');

function togglesFor({ sourceKey, thread, finding, description, readOnly }: ReviewCardActionsProps): ToggleSpec[] {
  const onCr = !!crSourceOf(sourceKey);
  const base = { sourceKey };
  if (readOnly) return finding ? [{ label: REVIEW_KIND_LABEL.dismiss, input: { ...base, findingId: finding.id, anchor: finding.anchor, kind: 'dismiss' } }] : [];
  if (description) return [{ label: REVIEW_KIND_LABEL.desc, input: { ...base, kind: 'desc', text: description.proposed, fromMichiDraft: true } }];
  if (finding) {
    const target = { ...base, findingId: finding.id, anchor: finding.anchor };
    return [
      ...(finding.suggestion ? [{ label: REVIEW_KIND_LABEL.apply, input: { ...target, kind: 'apply' as const, text: suggestionText(finding.suggestion) } }] : []),
      { label: REVIEW_KIND_LABEL.fix, input: { ...target, kind: 'fix' } },
      ...(onCr ? [{ label: REVIEW_KIND_LABEL.post, input: { ...target, kind: 'post' as const, text: finding.draftComment?.trim() || finding.title } }] : []),
      { label: REVIEW_KIND_LABEL.dismiss, input: { ...target, kind: 'dismiss' } },
    ];
  }
  if (!thread) return [];
  const target = { ...base, threadId: thread.id, ...(thread.anchor ? { anchor: thread.anchor } : {}) };
  const fix: ToggleSpec[] = thread.fixed ? [] : [{ label: REVIEW_KIND_LABEL.fix, input: { ...target, kind: 'fix' } }];
  if (thread.note) return fix;
  if (thread.resolved) return onCr ? [{ label: REVIEW_KIND_LABEL.reopen, input: { ...target, kind: 'reopen' } }] : [];
  return [
    ...(thread.michiReply?.trim() ? [{ label: "Use Michi's reply", input: { ...target, kind: 'reply' as const, text: thread.michiReply.trim(), fromMichiDraft: true }, fromMichiDraft: true }] : []),
    ...fix,
    ...(onCr ? [{ label: REVIEW_KIND_LABEL.resolve, input: { ...target, kind: 'resolve' as const } }] : []),
  ];
}

export function ReviewCardActions(props: ReviewCardActionsProps) {
  const { chatNodeId, sourceKey, thread } = props;
  const tray = useReviewDrafts(chatNodeId);
  const [replying, setReplying] = useState(false);
  const replyButton = useRef<HTMLButtonElement>(null);
  const toggles = togglesFor(props);
  const canReply = !props.readOnly && !!thread && !thread.note && !thread.resolved && !!crSourceOf(sourceKey);
  const target = { threadId: thread?.id, findingId: props.finding?.id };
  const rows = tray.drafts.filter((draft) => (draft.kind === 'ask' || (draft.kind === 'reply' && !draft.fromMichiDraft))
    && (draft.threadId ?? null) === (target.threadId ?? null) && (draft.findingId ?? null) === (target.findingId ?? null));

  if (!toggles.length && !canReply && !rows.length) return null;

  const pressed = (spec: ToggleSpec) => !!tray.find(spec.input.kind, spec.input, spec.input.kind === 'reply' ? !!spec.fromMichiDraft : undefined);
  const toggle = (spec: ToggleSpec) => (
    <ReviewToggle key={spec.label} spec={spec} pressed={pressed(spec)} disabled={!tray.available} onToggle={() => void tray.toggle(spec.input)} />
  );

  return (
    <div className="t-rv-card-drafts">
      {(toggles.length > 0 || canReply) && (
        <div className="t-rv-actions" role="group" aria-label="Review actions">
          {toggles.filter((spec) => spec.fromMichiDraft).map(toggle)}
          {canReply && (
            <Button
              ref={replyButton}
              size="sm"
              variant="ghost"
              className="t-rv-tog"
              aria-expanded={replying}
              disabled={!tray.available}
              onClick={() => setReplying((open) => !open)}
            >
              {REVIEW_KIND_LABEL.reply}
            </Button>
          )}
          {toggles.filter((spec) => !spec.fromMichiDraft).map(toggle)}
        </div>
      )}
      {rows.map((draft) => <ReviewDraftRow key={draft.id} draft={draft} onRemove={() => void tray.remove(draft.id)} />)}
      {replying && thread && (
        <ReplyField
          label={thread.author ? `Reply to ${thread.author}` : 'Reply'}
          onSubmit={(text) => {
            void tray.add({ kind: 'reply', sourceKey, threadId: thread.id, ...(thread.anchor ? { anchor: thread.anchor } : {}), text });
            setReplying(false);
            replyButton.current?.focus({ preventScroll: true });
          }}
          onCancel={() => {
            setReplying(false);
            replyButton.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </div>
  );
}

function ReviewToggle({ spec, pressed, disabled, onToggle }: { spec: ToggleSpec; pressed: boolean; disabled: boolean; onToggle: () => void }) {
  return (
    <Button
      size="sm"
      variant={pressed ? 'secondary' : 'ghost'}
      className="t-rv-tog"
      data-tone={reviewDraftTone(spec.input.kind)}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onToggle}
    >
      {pressed && <CheckIcon size="sm" aria-hidden />}
      {spec.label}
    </Button>
  );
}

/** One text draft on its card: a square row with its tone's bar, removable. */
function ReviewDraftRow({ draft, onRemove }: { draft: ReviewDraftRecord; onRemove: () => void }) {
  const busy = draft.state === 'sending' || draft.state === 'unknown';
  return (
    <div className="t-rv-drow" data-tone={reviewDraftTone(draft.kind)} data-state={draft.state} title={reviewDraftTitle(draft)}>
      <span className="t-rv-drow-mark" aria-hidden><ReviewDraftGlyph kind={draft.kind} /></span>
      <span className="t-rv-drow-text">{draft.text}</span>
      <button
        type="button"
        className="t-icon-btn t-rv-drow-x"
        aria-label={`Remove ${REVIEW_KIND_LABEL[draft.kind]}: ${draft.text ?? ''}`}
        aria-disabled={busy || undefined}
        onClick={busy ? undefined : onRemove}
      >
        <CloseIcon size="sm" />
      </button>
    </div>
  );
}

function ReplyField({ label, onSubmit, onCancel }: { label: string; onSubmit: (text: string) => void; onCancel: () => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { ref.current?.focus({ preventScroll: true }); }, []);
  return (
    <textarea
      ref={ref}
      className="ui-input t-rv-reply"
      aria-label={label}
      rows={2}
      onKeyDown={(event) => {
        if (isImeComposing(event)) return;
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onCancel(); return; }
        if (event.key !== 'Enter' || event.shiftKey) return;
        event.preventDefault();
        const text = event.currentTarget.value.trim();
        if (text) onSubmit(text);
      }}
    />
  );
}

export interface ReviewAskInputProps {
  chatNodeId: string;
  sourceKey: string;
  threadId?: string;
  findingId?: string;
  anchor?: ReviewAnchor;
  /** Names the field for assistive tech; the field shows no placeholder. */
  label?: string;
}

/**
 * A card's line to Michi: Enter adds the question as an `ask` draft (an IME
 * pick does not), and the field empties for the next one.
 */
export function ReviewAskInput({ chatNodeId, sourceKey, threadId, findingId, anchor, label = 'Ask Michi' }: ReviewAskInputProps) {
  const tray = useReviewDrafts(chatNodeId);
  const [value, setValue] = useState('');
  return (
    <input
      className="ui-input t-rv-ask"
      type="text"
      aria-label={label}
      value={value}
      disabled={!tray.available}
      onChange={(event) => setValue(event.target.value)}
      onKeyDown={(event) => {
        if (isImeComposing(event) || event.key !== 'Enter') return;
        event.preventDefault();
        const text = value.trim();
        if (!text) return;
        setValue('');
        const kind: ReviewDraftKind = 'ask';
        void tray.add({ kind, sourceKey, ...(threadId ? { threadId } : {}), ...(findingId ? { findingId } : {}), ...(anchor ? { anchor } : {}), text });
      }}
    />
  );
}

export interface ReviewLineDraftInputProps {
  chatNodeId: string;
  sourceKey: string;
  /** The picked lines, with their text and context. */
  anchor: ReviewAnchor;
  /** Closes the field: after Enter adds the draft, or on Escape. */
  onDone: () => void;
  /** A merged CR: the range only asks Michi. */
  readOnly?: boolean;
}

/**
 * The field a picked line range opens in the Review pane: on a CR, Enter adds a `comment` draft that
 * Send posts on those lines; on any other source, an `ask` draft, a question to Michi about them. An
 * IME's Enter adds nothing, and the field shows no placeholder.
 */
export function ReviewLineDraftInput({ chatNodeId, sourceKey, anchor, onDone, readOnly }: ReviewLineDraftInputProps) {
  const tray = useReviewDrafts(chatNodeId);
  const kind: ReviewDraftKind = crSourceOf(sourceKey) && !readOnly ? 'comment' : 'ask';
  const lines = anchor.startLine === anchor.endLine ? `line ${anchor.endLine}` : `lines ${anchor.startLine}–${anchor.endLine}`;
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { ref.current?.focus({ preventScroll: true }); }, []);
  return (
    <textarea
      ref={ref}
      className="ui-input t-rv-reply"
      aria-label={kind === 'comment' ? `Comment on ${lines}` : `Ask Michi about ${lines}`}
      rows={2}
      disabled={!tray.available}
      onKeyDown={(event) => {
        if (isImeComposing(event)) return;
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onDone(); return; }
        if (event.key !== 'Enter' || event.shiftKey) return;
        event.preventDefault();
        const text = event.currentTarget.value.trim();
        if (!text) return;
        void tray.add({ kind, sourceKey, anchor, text });
        onDone();
      }}
    />
  );
}
