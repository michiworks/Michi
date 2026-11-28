import { useId, useRef, useState } from 'react';
import type { AnyQuoteSource } from '../../lib/quoteFormat';
import { quoteSourceOf, sentContextChips } from '../../state/assistant/assistantContext';
import { useInAssistantScope } from './assistant/assistantScope';
import { SentAttachmentChips } from './assistant/AssistantAttachments';
import { CtxExpandButton, oneLine, sourceMeta, useClipped } from './ContextItem';
import { ReplyIcon } from './icons';

interface Props {
  text: string;
  /** Where the quote came from (ChatMessage.quoteSource). */
  source?: AnyQuoteSource;
  /** Names the row for the passage it marks (replyQuoteKey). */
  replyKey?: string;
}

/**
 * The passage a sent user message replied to, as the composer's quote row
 * showed it: the reply arrow, then the passage on one line. It can no
 * longer be dismissed, only unfolded, and offers that only when the line
 * cuts text. Attached context (the ⌘J assistant's page and chips) shows as
 * the chips the composer showed (`Today · <title>`), not as its wire lines;
 * a selection sent with it keeps its quote row.
 */
export function QuoteChip({ text, source, replyKey }: Props) {
  // The source isn't stored: after a reload the assistant's own messages read it from the quote's opening.
  const inAssistant = useInAssistantScope();
  const resolved = source ?? (inAssistant ? quoteSourceOf(text) : undefined);
  const attached = resolved?.type === 'attached' ? sentContextChips(text) : null;
  if (attached && attached.chips.length > 0) {
    return (
      <>
        <SentAttachmentChips chips={attached.chips} />
        {attached.selection && <QuoteRow text={attached.selection} replyKey={replyKey} />}
      </>
    );
  }
  return <QuoteRow text={text} source={resolved} replyKey={replyKey} />;
}

function QuoteRow({ text, source, replyKey }: Props) {
  const [expanded, setExpanded] = useState(false);
  const textId = useId();
  const excerptRef = useRef<HTMLSpanElement>(null);
  const clipped = useClipped(expanded, text, excerptRef);
  const meta = sourceMeta(source, false);

  return (
    <div
      className={['t-ctx is-quote is-msg', expanded ? 'is-expanded' : ''].filter(Boolean).join(' ')}
      data-reply-key={replyKey}
    >
      <span className="t-ctx-mark">
        <ReplyIcon size="md" />
        <span className="t-ctx-label sr-only">Replying to selection</span>
      </span>
      <div className="t-ctx-line" id={textId}>
        <span ref={excerptRef} data-testid="quote-preview" className="t-ctx-excerpt">
          {expanded ? text.trim() : oneLine(text)}
        </span>
        {meta && <span className="t-ctx-meta">{meta}</span>}
      </div>
      {(clipped || expanded) && (
        <CtxExpandButton
          label="Show full quote"
          expanded={expanded}
          controls={textId}
          onToggle={() => setExpanded((v) => !v)}
        />
      )}
    </div>
  );
}
