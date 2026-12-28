import React from 'react';
import { useKeyboardLift } from '../../hooks/useKeyboardLift';
import { usePhoneLayout } from '../../hooks/usePhoneLayout';
import { isImeComposing } from '../../lib/ime';
import { SendIcon } from './icons';
import './askBar.css';

export interface AskBarProps {
  /** The words in the empty field. */
  hint: string;
  /** What a screen reader calls the field. */
  label: string;
  /** Takes the line once it is sent, trimmed. The bar is empty again afterwards. */
  onSend(text: string): void;
  /** The host's own class: where the box sits across its page (the page's column). */
  className?: string;
}

/**
 * One line to say something about the page it sits under (owner 2026-12-23):
 * the composer's ground, border, ›_ and send, and nothing else of it. It
 * sticks to the bottom of the scroller it is the last thing in and takes no
 * room there, so the page scrolls under it and fades out above it
 * (askBar.css). Enter sends; an empty line and an input method's Enter do
 * not. After a send the field is empty and gives up focus, so a phone's
 * keyboard goes down. It knows nothing of pages or of who answers: the host
 * gives the words and takes the line.
 */
export function AskBar({ hint, label, onSend, className }: AskBarProps) {
  const [value, setValue] = React.useState('');
  const [focused, setFocused] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const barRef = React.useRef<HTMLDivElement>(null);
  const phone = usePhoneLayout();
  // A phone's keyboard covers the bottom of the page instead of resizing it: the bar rises onto it, as the composer does.
  const { keyboard } = useKeyboardLift(phone && focused, barRef);
  const lift = keyboard?.bottom ?? 0;
  const text = value.trim();

  const send = () => {
    if (!text) return;
    onSend(text);
    setValue('');
    inputRef.current?.blur();
  };

  return (
    <div
      ref={barRef}
      className={['ask-bar', className ?? ''].filter(Boolean).join(' ')}
      style={lift > 0 ? { '--ask-bar-lift': `${lift}px` } as React.CSSProperties : undefined}
    >
      <div
        className="ask-bar__box"
        // The shell's notice corner and a phone's toasts keep clear of it, as of the composer (ShellNotices, toastPlacement).
        data-notice-avoid
        // A press beside the text (the ›_, the box's padding) puts the caret in the field.
        onMouseDown={(event) => {
          if ((event.target as Element).closest('input, button')) return;
          event.preventDefault();
          inputRef.current?.focus();
        }}
      >
        <span className="ask-bar__prompt" aria-hidden="true">›_</span>
        <input
          ref={inputRef}
          className="ask-bar__input"
          type="text"
          value={value}
          placeholder={hint}
          aria-label={label}
          autoComplete="off"
          enterKeyHint="send"
          onChange={(event) => setValue(event.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey || event.altKey || isImeComposing(event)) return;
            event.preventDefault();
            send();
          }}
        />
        <button
          type="button"
          className="t-action-btn is-primary"
          // Not the composer's "Send (Enter)": with the panel open beside the page there are two sends, and each keeps its own name.
          aria-label="Send"
          disabled={!text}
          // The press leaves focus in the field; a send then gives it up.
          onMouseDown={(event) => event.preventDefault()}
          onClick={send}
        >
          {/* The composer's send glyph, at its sizes (PaneComposerActions). */}
          <SendIcon size={phone ? 'lg' : 'md'} />
        </button>
      </div>
    </div>
  );
}
