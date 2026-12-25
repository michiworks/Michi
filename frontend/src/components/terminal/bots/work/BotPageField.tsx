import React from 'react';
import { isImeComposing } from '../../../../lib/ime';
import { reasonOf } from './botWords';

/**
 * Text edited where it stands. Leaving it or Enter saves (Shift+Enter is a
 * new line where there can be one), Esc puts it back. Text that was refused
 * or did not save stays as typed, with the reason under it.
 */
export function BotPageField({ label, value, placeholder, multiline = false, className, problemOf, onSave }: {
  label: string;
  value: string;
  placeholder?: string;
  multiline?: boolean;
  /** Sets the text's size, weight and color; the field inherits them. */
  className: string;
  /** Why a text cannot be saved, or null. */
  problemOf: (text: string) => string | null;
  /** Rejects with an Error whose message says why it did not save. */
  onSave: (text: string) => Promise<void> | void;
}) {
  const id = React.useId();
  /** What was typed; null while the field shows what is stored. */
  const [typed, setTyped] = React.useState<string | null>(null);
  /** Saved, until the stored value arrives as a prop. */
  const [saved, setSaved] = React.useState<string | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);
  const sending = React.useRef<string | null>(null);
  const puttingBack = React.useRef(false);
  React.useEffect(() => setSaved(null), [value]);
  const stored = saved ?? value;

  const save = async () => {
    if (puttingBack.current || typed === null) return;
    const text = typed.trim();
    if (text === sending.current) return;
    if (text === stored && sending.current === null) { setTyped(null); setProblem(null); return; }
    const refused = problemOf(text);
    setProblem(refused);
    if (refused) return;
    sending.current = text;
    try {
      await onSave(text);
      if (sending.current !== text) return;
      setSaved(text);
      // Words typed while it saved are still to be saved.
      setTyped((now) => (now === typed ? null : now));
    } catch (reason) {
      if (sending.current === text) setProblem(reasonOf(reason, 'Couldn’t save.'));
    } finally {
      if (sending.current === text) sending.current = null;
    }
  };
  const putBack = (field: HTMLElement) => {
    puttingBack.current = true;
    field.blur();
    puttingBack.current = false;
    setTyped(null);
    setProblem(null);
  };

  const props = {
    className: 'bot-field', value: typed ?? stored, placeholder, 'aria-label': label,
    ...(problem && { 'aria-invalid': true, 'aria-describedby': `${id}-problem` }),
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => { setTyped(event.target.value); setProblem(null); },
    onBlur: () => { void save(); },
    onKeyDown: (event: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (isImeComposing(event)) return;
      if (event.key === 'Enter' && !(multiline && event.shiftKey)) {
        event.preventDefault();
        event.currentTarget.blur();
      } else if (event.key === 'Escape' && typed !== null) {
        // With nothing to put back, Esc is the page's.
        event.preventDefault();
        event.stopPropagation();
        putBack(event.currentTarget);
      }
    },
  };
  return (
    <div className={className}>
      {multiline ? <textarea rows={1} {...props} /> : <input type="text" autoComplete="off" spellCheck={false} {...props} />}
      {problem && <p id={`${id}-problem`} className="bot-surface__error" role="alert">{problem}</p>}
    </div>
  );
}
