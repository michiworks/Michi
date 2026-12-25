import React from 'react';
import { flushSync } from 'react-dom';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { isImeComposing } from '../../../lib/ime';
import { HoverTip } from '../../ui/Popover';
import { CloseIcon, SearchIcon } from '../icons';
import './WorkspaceTile.css';

/**
 * A search icon that opens its field in place. Esc clears the words first and
 * then closes the field; leaving it empty closes it too. On a phone the field
 * has a line of its own, so closing on a tap elsewhere would move the rows from
 * under the finger: there its × closes it once empty. A search set from outside
 * shows the field as well, so a filtered list always says so.
 */
export function InlineSearch({ label, inputLabel, value, onChange, inputRef }: {
  /** The icon's name. */
  label: string;
  /** The field's name. */
  inputLabel: string;
  value: string;
  onChange: (value: string) => void;
  /** The field, for a list's Clear search to return focus to. */
  inputRef?: React.RefObject<HTMLInputElement | null>;
}) {
  const [open, setOpen] = React.useState(false);
  const phone = usePhoneLayout();
  const own = React.useRef<HTMLInputElement>(null);
  const field = inputRef ?? own;
  const button = React.useRef<HTMLButtonElement>(null);
  if (!open && !value) {
    return (
      <HoverTip label={label}>
        <button
          ref={button}
          type="button"
          className="t-icon-btn ws-search-btn"
          aria-label={label}
          // In the same tap, so iOS raises the keyboard for the field.
          onClick={() => { flushSync(() => setOpen(true)); field.current?.focus(); }}
        >
          <SearchIcon aria-hidden="true" />
        </button>
      </HoverTip>
    );
  }
  return (
    <label className="ui-search ws-search">
      <SearchIcon aria-hidden="true" />
      <input
        ref={field}
        type="search"
        aria-label={inputLabel}
        placeholder="Search"
        enterKeyHint="search"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        value={value}
        // Typing keeps it open: emptied, it stays for the next words.
        onChange={(event) => { setOpen(true); onChange(event.target.value); }}
        onBlur={() => { if (!value && !phone) setOpen(false); }}
        onKeyDown={(event) => {
          if (isImeComposing(event)) return;
          // The results are already on screen; Search puts a phone's keyboard away.
          if (event.key === 'Enter') event.currentTarget.blur();
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          if (value) {
            setOpen(true);
            onChange('');
            return;
          }
          flushSync(() => setOpen(false));
          button.current?.focus();
        }}
      />
      {(value || phone) && (
        <button
          type="button"
          aria-label={value ? 'Clear' : 'Close search'}
          onClick={() => {
            if (!value) { setOpen(false); return; }
            setOpen(true);
            onChange('');
            field.current?.focus();
          }}
        >
          <CloseIcon aria-hidden="true" />
        </button>
      )}
    </label>
  );
}
