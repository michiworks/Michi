import React, { useState } from 'react';
import type { ReviewThread } from 'michi-shared';
import MarkdownContent from '../../MarkdownContent';
import { UNTRUSTED_MARKDOWN } from '../../markdownProse';
import { resultProseVars } from '../resultProseVars';
import type { MarkdownFeatureProfile } from '../../MarkdownContent';
import { HoverTip } from '../../ui/Popover';
import { CheckIcon, ChevronDownIcon } from '../icons';
import { isBotThread } from './reviewModel';

/** Comment bodies come from review service or a repository: no media loads, raw HTML stays text, only https links stay links. */
const COMMENT_MARKDOWN: MarkdownFeatureProfile = { ...UNTRUSTED_MARKDOWN, literalHtml: true };

export function reviewThreadElementId(paneId: string, threadId: string): string {
  return `review-thread-${encodeURIComponent(paneId)}-${encodeURIComponent(threadId)}`;
}

/** A bot comment's first line of prose, for its folded row: markdown marks and table rows dropped. */
function firstLine(body: string): string {
  for (const raw of body.split('\n')) {
    const line = raw.replace(/^[#>*\-\s|]+/, '').replace(/[*_`[\]]/g, '').replace(/\(https?:[^)]*\)/g, '').trim();
    if (line && !/^[-:| ]+$/.test(line)) return line;
  }
  return '';
}

/**
 * One thread on its line: its comments as text, and `actions`, the slot the
 * draft tray fills (reply, resolve, ask Michi, the free-text line). A thread only bots
 * wrote folds to one row until opened.
 */
export function ReviewThreadCard({ paneId, thread, actions }: { paneId: string; thread: ReviewThread; actions?: React.ReactNode }) {
  const anchor = thread.anchor;
  const line = anchor ? (anchor.startLine === anchor.endLine ? `${anchor.endLine}` : `${anchor.startLine}–${anchor.endLine}`) : null;
  const bot = isBotThread(thread);
  const [open, setOpen] = useState(false);
  if (bot && !open) {
    const first = thread.comments[0]!;
    return (
      <article id={reviewThreadElementId(paneId, thread.id)} className="review-thread review-thread--bot" data-folded="" aria-label={`${first.author}${line ? ` on line ${line}` : ''}`}>
        <button type="button" className="review-thread__fold" aria-expanded={false} onClick={() => setOpen(true)}>
          <span className="review-thread__author">{first.author}</span>
          <span className="review-thread__fold-text">{firstLine(first.body)}</span>
          {thread.comments.length > 1 && <span className="review-thread__fold-count">{thread.comments.length}</span>}
          <ChevronDownIcon size="sm" aria-hidden />
        </button>
      </article>
    );
  }
  return (
    <article
      id={reviewThreadElementId(paneId, thread.id)}
      className={bot ? 'review-thread review-thread--bot' : 'review-thread'}
      data-resolved={thread.resolved || undefined}
      data-waiting={(!thread.resolved && !bot) || undefined}
      aria-label={`Thread${line ? ` on line ${line}` : ''}${thread.resolved ? ', resolved' : ''}`}
    >
      {thread.comments.map((comment) => (
        <div key={comment.id} className="review-thread__comment">
          <div className="review-thread__meta">
            <span className="review-thread__author">{comment.author}</span>
            {line && comment === thread.comments[0] ? <span className="review-thread__line">{anchor?.side === 'old' ? '−' : ''}{line}</span> : null}
            {!comment.published ? <span className="review-thread__draft">draft</span> : null}
            {thread.resolved && comment === thread.comments[0] ? (
              <HoverTip label="Resolved">
                <span className="review-thread__resolved" role="img" aria-label="Resolved" tabIndex={0}><CheckIcon size="sm" /></span>
              </HoverTip>
            ) : null}
          </div>
          <MarkdownContent text={comment.body} size="sm" features={COMMENT_MARKDOWN} className={comment.isBot ? 'review-thread__body review-thread__body--bot' : 'review-thread__body'} style={resultProseVars} />
        </div>
      ))}
      {bot && (
        <button type="button" className="review-thread__fold review-thread__fold--close" aria-expanded onClick={() => setOpen(false)} aria-label="Fold">
          <ChevronDownIcon size="sm" aria-hidden />
        </button>
      )}
      {actions ? <div className="review-thread__actions">{actions}</div> : null}
    </article>
  );
}
