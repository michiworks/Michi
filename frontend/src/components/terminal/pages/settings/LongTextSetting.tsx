import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useBackLayer } from '../../../../lib/backStack';
import { isImeComposing } from '../../../../lib/ime';
import { KEYBOARD_UP_PX, keyboardHeightOf } from '../../../../hooks/useKeyboardInset';
import { BottomSheet } from '../../../ui/BottomSheet';
import { Button } from '../../../ui/controls';
import { useOverlayFocus } from '../../../ui/useOverlayFocus';
import { useEditedText } from '../../companion/useEditedText';
import { CloseIcon } from '../../icons';
import { SettingsNavRow, SettingsRow } from './SettingsSection';
import { useSettingsPhone } from './settingsPhone';
import './longTextSetting.css';

/** The count shows from this share of the limit on. */
const COUNT_FROM = 0.9;

export interface LongTextSettingProps {
  /** The setting's name, which also names its field: "Your instructions". */
  label: string;
  tip?: string;
  value: string;
  maxLength: number;
  placeholder: string;
  /** Shown when the value changes while the user edits it. */
  changedNote: string;
  /** Saves the text: the text as saved, or null when it was not (the caller says why in `error`). */
  onSave(text: string): Promise<string | null>;
  /** Why the last save did not go through, or went only partly. */
  error?: string | null;
}

/** The text under the setting's name, its lines run together and clamped to three: or "None". */
export function previewText(text: string): string {
  return text.split('\n').map((line) => line.trim()).filter(Boolean).join(' ') || 'None';
}

/**
 * A long text the user writes, such as Your instructions. In the window, Edit
 * opens it in place under the row in a field that grows with the text; on a
 * phone the whole row opens it full screen, above the keyboard. Save keeps it
 * and closes; Cancel (✕ on a phone, which asks first when there are changes)
 * drops what was typed. Saving no text clears it.
 */
export function LongTextSetting(props: LongTextSettingProps) {
  const phone = useSettingsPhone();
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const reopened = useRef(false);
  const close = () => { reopened.current = true; setOpen(false); };
  // The in-place editor replaces Edit, so focus goes back to it once the editor closes.
  useEffect(() => {
    if (open || !reopened.current) return;
    reopened.current = false;
    opener.current?.focus({ preventScroll: true });
  }, [open]);
  const preview = <span className="long-text-preview">{previewText(props.value)}</span>;
  const alert = props.error ? <span role="alert" className="settings-row__note long-text-alert">{props.error}</span> : null;

  if (phone) {
    return (
      <>
        <SettingsNavRow label={props.label} tip={props.tip} description={<>{preview}{!open && alert}</>} onOpen={() => setOpen(true)} />
        {open && <LongTextScreen {...props} onClose={() => setOpen(false)} />}
      </>
    );
  }
  return (
    <SettingsRow label={props.label} tip={props.tip} description={!open && preview}
      control={!open && <Button ref={opener} size="sm" aria-label={`Edit ${props.label.toLowerCase()}`} onClick={() => setOpen(true)}>Edit</Button>}>
      {open && <LongTextInPlace {...props} onClose={close} />}
      {alert}
    </SettingsRow>
  );
}

/** The draft and its Save: a save that went through ends the edit. */
function useLongTextEdit(value: string, onSave: (text: string) => Promise<string | null>, onSaved: () => void) {
  const draft = useEditedText(value);
  const [saving, setSaving] = useState(false);
  const changed = draft.edited && draft.text !== value;
  const save = async () => {
    if (!changed || saving) return;
    const shown = draft.text;
    setSaving(true);
    try {
      const stored = await onSave(shown);
      if (stored === null) return;
      draft.saved(shown, stored);
      onSaved();
    } finally {
      setSaving(false);
    }
  };
  // ⌘S or ⌘↩ saves, as in the working notes.
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (isImeComposing(event) || !(event.metaKey || event.ctrlKey)) return;
    if (event.key !== 'Enter' && event.key.toLowerCase() !== 's') return;
    event.preventDefault();
    void save();
  };
  return { draft, saving, changed, save, onKeyDown };
}

function Count({ length, maxLength }: { length: number; maxLength: number }) {
  if (length < maxLength * COUNT_FROM) return null;
  return (
    <span className="long-text-count" data-full={length >= maxLength || undefined}>
      {length.toLocaleString()} / {maxLength.toLocaleString()}
    </span>
  );
}

type EditorProps = LongTextSettingProps & { onClose(): void };

function LongTextInPlace({ label, value, maxLength, placeholder, changedNote, onSave, onClose }: EditorProps) {
  const { draft, saving, changed, save, onKeyDown } = useLongTextEdit(value, onSave, onClose);
  const field = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const box = field.current;
    if (!box) return;
    box.focus({ preventScroll: true });
    box.setSelectionRange(box.value.length, box.value.length);
  }, []);
  return (
    <div className="long-text-editor">
      <textarea ref={field} className="ui-input long-text-field term-scrollbar" value={draft.text} maxLength={maxLength} aria-label={label}
        placeholder={placeholder} onChange={(event) => draft.change(event.target.value)} onKeyDown={onKeyDown} />
      {draft.changedElsewhere && <p className="settings-section__status" role="status">{changedNote}</p>}
      <div className="long-text-actions">
        <Button size="sm" variant="primary" disabled={!changed} busy={saving} busyLabel="Saving…" onClick={() => { void save(); }}>Save</Button>
        <Button size="sm" variant="ghost" disabled={saving} onClick={onClose}>Cancel</Button>
        <Count length={draft.text.length} maxLength={maxLength} />
      </div>
    </div>
  );
}

interface VisibleBox { top: number; height: number; keyboard: boolean }

/**
 * The part of the screen the user sees: iOS lays the keyboard over the page
 * and pans to the field rather than resizing it, so a screen sized to the
 * visual viewport keeps its header and the end of its text above the keyboard.
 */
function useVisibleBox(): VisibleBox | null {
  const [box, setBox] = useState<VisibleBox | null>(null);
  useLayoutEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const update = () => {
      const next = { top: Math.round(viewport.offsetTop), height: Math.round(viewport.height), keyboard: keyboardHeightOf(viewport) >= KEYBOARD_UP_PX };
      setBox((previous) => (previous && previous.top === next.top && previous.height === next.height && previous.keyboard === next.keyboard ? previous : next));
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
    };
  }, []);
  return box;
}

/** Phone: the text full screen, ✕ and Save in its header; ✕ asks before it drops changes. */
function LongTextScreen({ label, value, maxLength, placeholder, changedNote, error, onSave, onClose }: EditorProps) {
  const { draft, saving, changed, save, onKeyDown } = useLongTextEdit(value, onSave, onClose);
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const box = useVisibleBox();
  const [confirming, setConfirming] = useState(false);
  useOverlayFocus({ open: true, panelRef: panel, initialFocus: 'panel', restore: 'always' });
  const close = () => { if (changed) setConfirming(true); else onClose(); };
  const latest = useRef({ close, confirming });
  latest.current = { close, confirming };
  useBackLayer(true, { back: () => { if (!latest.current.confirming) latest.current.close(); } });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // The confirmation closes on its own Escape.
      if (event.key !== 'Escape' || isImeComposing(event) || latest.current.confirming) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      latest.current.close();
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, []);

  return (
    <>
      {createPortal(
        <div className="long-text-screen">
          <div ref={panel} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} className="long-text-screen__panel"
            data-keyboard={box?.keyboard || undefined} style={box ? { top: box.top, height: box.height } : undefined}>
            <div className="long-text-screen__bar">
              <button type="button" className="t-icon-btn long-text-screen__close" aria-label="Close" onClick={close}><CloseIcon /></button>
              <h2 id={titleId} className="long-text-screen__title">{label}</h2>
              <Button size="sm" variant="primary" className="long-text-screen__save" disabled={!changed} busy={saving} busyLabel="Saving…"
                onClick={() => { void save(); }}>Save</Button>
            </div>
            {draft.changedElsewhere && <p className="settings-section__status long-text-screen__note" role="status">{changedNote}</p>}
            {error && <p role="alert" className="settings-row__note long-text-screen__note">{error}</p>}
            <textarea className="long-text-screen__field term-scrollbar" value={draft.text} maxLength={maxLength} aria-labelledby={titleId}
              placeholder={placeholder} onChange={(event) => draft.change(event.target.value)} onKeyDown={onKeyDown} />
            <div className="long-text-screen__foot"><Count length={draft.text.length} maxLength={maxLength} /></div>
          </div>
        </div>,
        document.body,
      )}
      <BottomSheet open={confirming} onClose={() => setConfirming(false)} aria-label="Discard changes?">
        <div className="ui-sheet__group long-text-confirm">
          <button type="button" className="ui-sheet__action" data-danger onClick={() => { setConfirming(false); onClose(); }}>Discard changes</button>
          <button type="button" className="ui-sheet__action" onClick={() => setConfirming(false)}>Keep editing</button>
        </div>
      </BottomSheet>
    </>
  );
}
