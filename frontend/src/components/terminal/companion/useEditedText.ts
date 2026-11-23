import { useState } from 'react';

/**
 * A text the user edits over a value that can change elsewhere meanwhile (a
 * check-in saving its notes, an applied card, another window). Until the
 * user types it shows the value as it is now; once they do, it keeps their
 * text, and says so when the value changes under it. Save or Discard ends
 * the edit; a failed save keeps it.
 */
export function useEditedText(value: string) {
  const [edit, setEdit] = useState<{ text: string; base: string } | null>(null);
  return {
    text: edit ? edit.text : value,
    edited: edit !== null,
    changedElsewhere: edit !== null && value !== edit.base && value !== edit.text,
    change: (text: string) => setEdit((current) => {
      const base = current ? current.base : value;
      return text === base ? null : { text, base };
    }),
    discard: () => setEdit(null),
    /**
     * A save (or Clear) clicked while `shown` was on screen went through, as
     * `stored` (the backend tidies it): show the value again, unless the user
     * typed on since the click.
     */
    saved: (shown: string, stored: string) => setEdit((current) => (
      !current || current.text === shown || current.text === stored ? null : { text: current.text, base: stored }
    )),
  };
}
