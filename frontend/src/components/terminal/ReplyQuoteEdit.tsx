import { createContext, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { SelectionPopup } from '../SelectionActions';
import { useKeyboardInset } from '../../hooks/useKeyboardInset';
import { isImeComposing } from '../../lib/ime';
import type { ReplyQuote } from '../../state/replyQuotes';
import { Button } from '../ui/controls';
import { ArrowUpIcon, ChatIcon, CloseIcon, TrashIcon } from './icons';
import { ReplyGlyph } from './ContextItem';

/**
 * What a pane lets its passages' cards do to the comments and the quote still
 * in its composer (ReplyQuote.draft). Without a provider they are read only.
 */
export interface ReplyQuoteEdit {
  saveComment(commentId: string, body: string): void;
  removeComment(commentId: string): void;
  /** Words given to the quote make it a comment on the same passage. */
  saveQuote(body: string): void;
  removeQuote(): void;
}

export const ReplyQuoteEditContext = createContext<ReplyQuoteEdit | null>(null);

/** Saves the field's words to the reply. A comment needs words; a quote without them stays a quote. */
function save(edit: ReplyQuoteEdit, reply: ReplyQuote, body: string): void {
  const words = body.trim();
  if (reply.kind === 'quote') {
    if (words) edit.saveQuote(words);
  } else if (reply.commentId && words && words !== reply.note) {
    edit.saveComment(reply.commentId, words);
  }
}

function remove(edit: ReplyQuoteEdit, reply: ReplyQuote): void {
  if (reply.kind === 'quote') edit.removeQuote();
  else if (reply.commentId) edit.removeComment(reply.commentId);
}

const PLACEHOLDER = {
  comment: 'your reply to this passage…',
  quote: 'add a note to make it a comment…',
} as const;

function useFocusAtEnd(ref: React.RefObject<HTMLTextAreaElement | null>) {
  useLayoutEffect(() => {
    const field = ref.current;
    if (!field) return;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  }, [ref]);
}

/**
 * A reply's row in the card, turned into its editor: the note in a field,
 * Delete, Cancel and Save. Enter saves, Esc goes back to the row.
 */
export function ReplyCardEditor({ reply, edit, onDone }: {
  reply: ReplyQuote;
  edit: ReplyQuoteEdit;
  onDone: () => void;
}) {
  const [body, setBody] = useState(reply.kind === 'comment' ? reply.note ?? '' : '');
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  useFocusAtEnd(fieldRef);
  const quote = reply.kind === 'quote';
  const saveDisabled = !quote && !body.trim();
  const submit = () => {
    if (saveDisabled) return;
    save(edit, reply, body);
    onDone();
  };
  return (
    <div className="t-reply-card-editor">
      <textarea
        ref={fieldRef}
        className="t-reply-card-field"
        aria-label={quote ? 'Note on the quote' : 'Comment'}
        value={body}
        placeholder={PLACEHOLDER[reply.kind]}
        rows={3}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if (isImeComposing(event)) return;
          if (event.key === 'Escape') {
            // Back to the row; the card stays (its own Esc yields to this one).
            event.preventDefault();
            onDone();
          } else if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
            event.preventDefault();
            submit();
          }
        }}
      />
      <div className="t-reply-card-actions">
        <button
          type="button"
          className="t-icon-btn t-reply-card-delete"
          aria-label={quote ? 'Delete quote' : 'Delete comment'}
          onClick={() => remove(edit, reply)}
        >
          <TrashIcon />
        </button>
        <Button size="sm" onClick={onDone}>Cancel</Button>
        <Button size="sm" variant="primary" disabled={saveDisabled} onClick={submit}>Save</Button>
      </div>
    </div>
  );
}

/**
 * On a phone a comment is written in the selection composer's bottom sheet,
 * so it is changed there too: the same sheet, holding the note, over the
 * keyboard. Its arrow saves; Delete and × sit in its title row.
 */
export function ReplyEditSheet({ reply, edit, onClose }: {
  reply: ReplyQuote;
  edit: ReplyQuoteEdit;
  onClose: () => void;
}) {
  const [body, setBody] = useState(reply.kind === 'comment' ? reply.note ?? '' : '');
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const keyboardInset = useKeyboardInset(true);
  useFocusAtEnd(fieldRef);
  const quote = reply.kind === 'quote';
  const saveDisabled = !quote && !body.trim();

  // One line that grows with the note up to the CSS max-height, as the composer's sheet does.
  useLayoutEffect(() => {
    const field = fieldRef.current;
    if (!field) return;
    field.style.height = 'auto';
    if (field.scrollHeight > 0) field.style.height = `${field.scrollHeight}px`;
  }, [body]);

  // A tap above the sheet, or Esc, leaves the note as it was.
  useLayoutEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && sheetRef.current?.contains(event.target)) return;
      onClose();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !isImeComposing(event)) onClose();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onClose]);

  const submit = () => {
    if (saveDisabled) return;
    onClose();
    save(edit, reply, body);
  };

  return createPortal(
    <SelectionPopup
      ref={sheetRef}
      contentKey="edit"
      morph={false}
      originY={1}
      settled={false}
      className="sel-actions-term-composer is-sheet sel-actions-popup"
      style={{
        position: 'fixed',
        left: 0,
        right: 0,
        bottom: keyboardInset,
        '--keyboard-inset': `${keyboardInset}px`,
        zIndex: 'var(--z-selection)',
      } as React.CSSProperties}
    >
      <div className="sel-actions-term-composer-hdr">
        {quote ? <ReplyGlyph /> : <ChatIcon />}
        <span>{quote ? 'Quote' : 'Comment'}</span>
        <button
          type="button"
          className="sel-actions-term-close"
          aria-label={quote ? 'Delete quote' : 'Delete comment'}
          onClick={() => {
            onClose();
            remove(edit, reply);
          }}
        >
          <TrashIcon size="lg" />
        </button>
        <button type="button" className="sel-actions-term-close" aria-label="Close" onClick={onClose}>
          <CloseIcon size="lg" />
        </button>
      </div>
      <blockquote className="sel-actions-term-preview" aria-label="Selected passage">
        <div className="sel-actions-term-preview-text">{reply.text}</div>
      </blockquote>
      <div className="sel-actions-sheet-input">
        <textarea
          ref={fieldRef}
          className="sel-actions-term-textarea"
          aria-label={quote ? 'Note on the quote' : 'Comment'}
          value={body}
          placeholder={PLACEHOLDER[reply.kind]}
          rows={1}
          enterKeyHint="done"
          onChange={(event) => setBody(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.altKey && !isImeComposing(event)) {
              event.preventDefault();
              submit();
            }
          }}
        />
        <button
          type="button"
          onMouseDown={(event) => event.preventDefault()}
          onClick={submit}
          disabled={saveDisabled}
          className="t-action-btn is-primary"
          aria-label={quote ? 'Save quote' : 'Save comment'}
        >
          <ArrowUpIcon size="lg" />
        </button>
      </div>
    </SelectionPopup>,
    document.body,
  );
}
