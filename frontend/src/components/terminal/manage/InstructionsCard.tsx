import React from 'react';
import { flushSync } from 'react-dom';
import { estimateTokens } from 'michi-shared';
import { isImeComposing } from '../../../lib/ime';
import { Button } from '../../ui/controls';
import './manage.css';

/** `base`: the saved text the draft was started from. */
interface Draft { text: string; base: string }

/**
 * Unsaved instructions by workspace, for as long as this window is open: the
 * card unmounts when the page is left, another workspace is shown or a phone's
 * tab changes, and it opens again with what was typed. Cancel and Save drop it.
 */
const drafts = new Map<string, Draft>();

/** A workspace's instructions: the saved text, edited in place. */
export function InstructionsCard({ workspaceId, saved, onSave }: { workspaceId: string; saved: string; onSave: (text: string) => void }) {
  const [draft, setHeld] = React.useState<Draft | null>(() => drafts.get(workspaceId) ?? null);
  const field = React.useRef<HTMLTextAreaElement>(null);
  const setDraft = (next: Draft | null) => {
    if (next && next.text !== next.base) drafts.set(workspaceId, next);
    else drafts.delete(workspaceId);
    setHeld(next);
  };

  // A draft nobody typed in follows the saved text; one with changes keeps
  // them whatever is saved underneath, and says that it happened.
  const touched = !!draft && draft.text !== draft.base;
  const text = touched ? draft.text : saved;
  const changedElsewhere = touched && saved !== draft.base && saved !== draft.text;

  const edit = () => {
    flushSync(() => setDraft({ text: saved, base: saved }));
    const input = field.current;
    input?.focus();
    input?.setSelectionRange(input.value.length, input.value.length);
  };

  return (
    <section className="wm-card" aria-labelledby="wm-instructions">
      <div className="wm-card__head">
        <h2 id="wm-instructions" className="wm-card__title">Instructions</h2>
        {!draft && <button type="button" className="t-text-btn" aria-label={saved ? 'Edit instructions' : 'Add instructions'} onClick={edit}>{saved ? 'Edit' : 'Add'}</button>}
      </div>
      {draft ? (
        <>
          <textarea
            ref={field}
            className="wm-instructions__field"
            aria-labelledby="wm-instructions"
            value={text}
            onChange={(event) => setDraft({ text: event.target.value, base: touched ? draft.base : saved })}
            onKeyDown={(event) => {
              if (event.key !== 'Escape' || isImeComposing(event)) return;
              // Esc closes an editor nobody typed in and never drops words: then it only leaves the field.
              event.preventDefault();
              event.stopPropagation();
              if (touched) event.currentTarget.blur();
              else setDraft(null);
            }}
          />
          <div className="wm-instructions__foot">
            <span className="wm-instructions__count">
              {text.length} chars · ~{estimateTokens(text)} tokens
              {changedElsewhere && <span role="status"> · Changed elsewhere</span>}
            </span>
            <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>Cancel</Button>
            <Button variant="primary" size="sm" disabled={text === saved} onClick={() => { onSave(text); setDraft(null); }}>Save</Button>
          </div>
        </>
      ) : saved ? (
        // The Edit button is the keyboard's way in; a click that selected words leaves them selected.
        <div className="wm-instructions__text" onClick={() => { if (window.getSelection()?.isCollapsed !== false) edit(); }}>{saved}</div>
      ) : <div className="wm-card__none">None</div>}
    </section>
  );
}
