import type { ReviewDraft, ReviewDraftKind, ReviewDraftOutcome, ReviewDraftRecord, ReviewDraftTarget } from 'michi-shared';
import { crSourceOf, reviewDraftTarget } from 'michi-shared';
import { CompanionGlyph } from '../companion/CompanionGlyph';
import { ChatIcon, CheckIcon, DiffIcon, EditIcon, EyeOffIcon, ReplyIcon, UndoIcon } from '../icons';

/**
 * How a review draft looks wherever it shows (the composer's tray, a card's
 * draft rows, the Send dialog): its kind's glyph, its tone by where it goes
 * (review service in the accent, Michi in the comment tone, local in the digest tone),
 * where it sits, and the words it carries.
 */

export const REVIEW_KIND_LABEL: Record<ReviewDraftKind, string> = {
  reply: 'Reply',
  resolve: 'Resolve',
  reopen: 'Reopen',
  comment: 'Comment',
  post: 'Post as comment',
  desc: 'Update description',
  fix: 'Let Michi fix',
  ask: 'Ask Michi',
  apply: 'Apply suggestion',
  dismiss: 'Dismiss',
};

/** Why a draft did not go, for its tooltip. */
export const REVIEW_OUTCOME_LABEL: Record<ReviewDraftOutcome, string> = {
  merged: 'The CR merged',
  closed: 'The CR is closed',
  newer_revision: 'A newer revision is out',
  already_made: 'Already said on the CR',
  unreadable: 'Couldn’t read the CR',
  old_side: 'Comments go on the new side',
  refused: 'review service refused it',
  unavailable: 'Couldn’t reach review service',
  remote_drafts_changed: 'New drafts appeared in review service',
};

export const reviewDraftTone = (kind: ReviewDraftKind): ReviewDraftTarget => reviewDraftTarget(kind);

export function ReviewDraftGlyph({ kind, size = 'sm' }: { kind: ReviewDraftKind; size?: 'sm' | 'md' }) {
  switch (kind) {
    case 'reply': return <ReplyIcon size={size} />;
    case 'comment': case 'post': return <ChatIcon size={size} />;
    case 'resolve': return <CheckIcon size={size} />;
    case 'reopen': return <UndoIcon size={size} />;
    case 'desc': return <EditIcon size={size} />;
    case 'fix': case 'ask': return <CompanionGlyph size={size} />;
    case 'apply': return <DiffIcon size={size} />;
    case 'dismiss': return <EyeOffIcon size={size} />;
  }
}

/** `file:line` where it sits, or the CR it is on. */
export function reviewDraftWhere(draft: Pick<ReviewDraft, 'anchor' | 'sourceKey'>): string {
  if (draft.anchor) {
    const name = draft.anchor.path.split('/').pop() || draft.anchor.path;
    return `${name}:${draft.anchor.startLine}`;
  }
  return crSourceOf(draft.sourceKey)?.crId ?? '';
}

/** The words a draft carries: the person's (or Michi's) text, else its action. */
export function reviewDraftText(draft: Pick<ReviewDraft, 'kind' | 'text'>): string {
  const text = draft.kind === 'apply' || draft.kind === 'post' || draft.kind === 'desc' ? '' : draft.text?.replace(/\s+/g, ' ').trim();
  return text || REVIEW_KIND_LABEL[draft.kind];
}

/** A draft's tooltip: what it is, where, its whole text, and why it did not go when it did not. */
export function reviewDraftTitle(draft: ReviewDraftRecord): string {
  const where = reviewDraftWhere(draft);
  const lines = [`${REVIEW_KIND_LABEL[draft.kind]}${where ? ` · ${where}` : ''}`];
  if (draft.text?.trim()) lines.push(draft.text.trim());
  if (draft.state === 'unknown') lines.push('Not confirmed in review service yet');
  else if (draft.state === 'sending') lines.push('Sending');
  else if (draft.outcome) lines.push(REVIEW_OUTCOME_LABEL[draft.outcome]);
  return lines.join('\n\n');
}
