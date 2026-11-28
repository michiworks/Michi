import type React from 'react';
import { DatePickerInput, DatesProvider } from '@mantine/dates';
import { formFieldValueText, isCalendarDay, isTimeOfDay, type FormField, type FormFieldValue } from 'michi-shared';
import { answerOf, type FieldRaw } from '../content/page/vendor-blocks/src/desk/blocks/catalog/interactive/fieldValues';
import { MichiMantine } from '../content/page/mantine/MichiMantine';
import { isImeComposing } from '../../../lib/ime';
import { SEGMENTED_MAX, Segmented } from '../../ui/Segmented';
import type { ChatBlockStrings } from './chatBlockLocale';

/**
 * A chat form's fields on Michi's own controls: `.ui-input` boxes drawn on
 * the card's surface, native checkboxes, toggle chips, a segmented control
 * or a range. Only the date keeps Mantine's picker, which Michi has no
 * primitive for, drawn to the same box. The fields flow at their natural
 * widths and wrap (ChatBlocksView.css): words, lists and a many-step slider
 * take the row, a select about 260px, a date, time or number about 180px,
 * and every field the row on a narrow card. Each label is over its control
 * and its help under it, an error in the help's place. No field is marked
 * required or optional: a chat form sends whatever is filled in (the owner's
 * decision, 2026-11-16), and only a value that cannot be read (a word in a
 * number box, 25:00) is turned back.
 */

/** How wide a field is laid out: the row, a select's width, a short box's, or its own. */
type Size = 'full' | 'select' | 'short' | 'auto';

/** A select's entry for the person's own answer, beside its options' places. */
const OWN_ENTRY = 'own';

/**
 * A slider's stops (min, min + step, …, max) where there are at most
 * SEGMENTED_MAX of them, drawn as a segmented control; null for more, or for
 * a range its step does not divide.
 */
export function sliderStops(field: FormField): number[] | null {
  if (field.type !== 'slider' || field.min === undefined || field.max === undefined) return null;
  const { min, max } = field;
  const step = field.step ?? 1;
  const span = (max - min) / step;
  const count = Math.round(span);
  if (!(step > 0) || Math.abs(span - count) > 1e-9 || count < 1 || count + 1 > SEGMENTED_MAX) return null;
  return Array.from({ length: count + 1 }, (_, k) => Number((min + k * step).toFixed(10)));
}

function sizeOf(field: FormField): Size {
  switch (field.type) {
    case 'text':
    case 'textarea':
    case 'multiselect': return 'full';
    case 'slider': return sliderStops(field) ? 'auto' : 'full';
    case 'select': return 'select';
    case 'date':
    case 'time':
    case 'number': return 'short';
    case 'checkbox': return 'auto';
  }
}

/** A number box's range, shown quietly inside it: "1–50", "≥ 0", "≤ 10"; none where it has no bounds. */
export function rangeText(field: FormField): string | undefined {
  const { min, max } = field;
  if (min !== undefined && max !== undefined) return `${min}–${max}`;
  if (min !== undefined) return `≥ ${min}`;
  if (max !== undefined) return `≤ ${max}`;
  return undefined;
}

/**
 * What a time box keeps of what is typed: digits and one colon, four digits
 * at most without it. It guesses nothing while typing (745 could be 7:45 or
 * 74:5); settledTime reads it once the box is left or sent.
 */
export function typedTime(text: string): string {
  const kept = text.replace(/[^\d:]/g, '');
  const colon = kept.indexOf(':');
  const once = colon < 0 ? kept : kept.slice(0, colon + 1) + kept.slice(colon + 1).replace(/:/g, '');
  return once.slice(0, colon < 0 ? 4 : 5);
}

/** A typed time as HH:mm where it reads as one (7:45, 745, 0745, 7); anything else as typed. */
export function settledTime(text: string): string {
  const t = text.trim();
  const parts = /^(\d{1,2})(?::?(\d{2}))?$/.exec(t);
  if (!parts) return t;
  const time = `${parts[1].padStart(2, '0')}:${parts[2] ?? '00'}`;
  return isTimeOfDay(time) ? time : t;
}

/** A number box's text held inside the field's range, as Mantine's box did on leaving it; what is not a number stays as typed. */
export function settledNumber(field: FormField, text: string): string {
  const t = text.trim();
  const n = Number(t);
  if (!t || !Number.isFinite(n)) return t;
  const held = Math.min(field.max ?? Infinity, Math.max(field.min ?? -Infinity, n));
  return held === n ? t : String(held);
}

/** What the box holds once its text has settled (on leaving it, and on submit). */
export function settledRaw(field: FormField, raw: FieldRaw): FieldRaw {
  if (typeof raw !== 'string') return raw;
  if (field.type === 'number') return settledNumber(field, raw);
  if (field.type === 'time') return settledTime(raw);
  return raw;
}

/** Why a filled-in value cannot be sent; an empty one always can. */
export function fieldProblem(field: FormField, raw: FieldRaw, s: ChatBlockStrings): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  if (field.type === 'number' && !Number.isFinite(Number(raw.trim()))) return s.badNumber;
  if (field.type === 'time' && !isTimeOfDay(settledTime(raw))) return s.badTime;
  return undefined;
}

/** A stored answer as a person reads it: `3 nights`, `Yes`, `Red, Blue`; "—" for none. */
export function fieldValueText(field: FormField, value: unknown, s: ChatBlockStrings): string {
  if (typeof value === 'boolean') return value ? s.yes : s.no;
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string').join(', ') || '—';
  if (typeof value === 'number') return Number.isFinite(value) ? formFieldValueText(field, value) : '—';
  if (typeof value === 'string') return value.trim() ? value : '—';
  return '—';
}

/**
 * The person's own answer to a pick. Every select, multiselect, poll and
 * choice in a chat card offers one besides the agent's options, as the ask
 * card does (the owner's decision, 2026-11-20). Null: not chosen. A select's
 * is chosen from its list and may still be empty; a multiselect's counts once
 * it has words.
 */
export type OwnAnswer = string | null;

/** What a chat form's field sends: answerOf's value, with the person's own words for a pick, after the options they ticked. */
export function chatAnswerOf(field: FormField, raw: FieldRaw, own: OwnAnswer): FormFieldValue {
  const words = own?.trim() ?? '';
  if (field.type === 'select' && own !== null) return words || null;
  const value = answerOf(field, raw);
  return field.type === 'multiselect' && words && Array.isArray(value) ? [...value.filter((option) => option !== words), words] : value;
}

/**
 * The last of a pick's options: the person's own answer, typed in place (the
 * ask card's Other row), one more tile of a poll or a choice, or one more
 * chip of a multiselect (`chip`). It counts as picked once it has words; for
 * a single pick, the card drops the picked option as they type.
 */
export function OwnOption({ kind, on, text, onText, onFocus, busy, onEnter, s, chip }: {
  kind: 'radio' | 'checkbox';
  on: boolean;
  text: string;
  onText: (text: string) => void;
  onFocus?: () => void;
  busy?: boolean;
  onEnter: () => void;
  s: ChatBlockStrings;
  chip?: boolean;
}) {
  return (
    <label className={chip ? 't-cb-chip t-cb-own' : 't-cb-opt t-cb-own'} data-on={on ? '' : undefined}>
      <span className="t-cb-ind" data-kind={kind} aria-hidden="true" />
      <input type="text" className="t-cb-own__input" aria-label={s.ownLabel} placeholder={chip ? s.ownChipPlaceholder : s.ownPlaceholder} autoComplete="off"
        value={text} readOnly={busy || undefined} onFocus={onFocus} onChange={(event) => { if (!busy) onText(event.currentTarget.value); }}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.shiftKey || isImeComposing(event)) return;
          event.preventDefault();
          onEnter();
        }} />
    </label>
  );
}

const pct = (field: FormField, value: number) => {
  const min = field.min ?? 0;
  const span = (field.max ?? 100) - min;
  return span > 0 ? `${Math.min(100, Math.max(0, ((value - min) / span) * 100))}%` : '0%';
};

export interface ChatFieldProps {
  id: string;
  field: FormField;
  value: FieldRaw;
  onChange: (value: FieldRaw) => void;
  /** A select's or multiselect's own answer; other fields have none. */
  own: OwnAnswer;
  onOwn: (own: OwnAnswer) => void;
  /** Said under the control in place of its help, which marks it invalid. */
  error?: string;
  /** The card is sending: the value holds still. */
  busy?: boolean;
  onEnter: () => void;
  s: ChatBlockStrings;
}

export function ChatField({ id, field, value, onChange, own, onOwn, error, busy, onEnter, s }: ChatFieldProps) {
  const noteId = `${id}-note`;
  const described = error || field.help ? noteId : undefined;
  const note = error
    ? <p className="t-cb-error" id={noteId}>{error}</p>
    : field.help ? <p className="t-cb-help" id={noteId}>{field.help}</p> : null;
  const change = (next: FieldRaw) => { if (!busy) onChange(next); };
  const changeOwn = (next: OwnAnswer) => { if (!busy) onOwn(next); };
  const enter = (multiline: boolean) => (event: React.KeyboardEvent) => {
    if (event.key !== 'Enter' || event.shiftKey || isImeComposing(event)) return;
    if (multiline && !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    onEnter();
  };
  const box = { id, 'aria-describedby': described, 'aria-invalid': error ? true : undefined, readOnly: busy || undefined };
  const label = <label className="t-cb-label" htmlFor={id}>{field.label}</label>;
  const size = sizeOf(field);
  const wrap = (control: React.ReactNode, labelled: React.ReactNode = label) => (
    <div className="t-cb-field" data-size={size}>{labelled}{control}{note}</div>
  );

  switch (field.type) {
    case 'checkbox':
      // A native box with its label beside it, not a switch.
      return wrap(
        <label className="t-cb-check">
          <input type="checkbox" className="t-cb-checkbox" id={id} aria-describedby={described} checked={value === true}
            onChange={(event) => change(event.currentTarget.checked)} />
          <span>{field.label}</span>
        </label>,
        null,
      );
    case 'multiselect': {
      const picked = Array.isArray(value) ? value : [];
      const labelId = `${id}-label`;
      // Toggle chips: each keeps its box drawn, ticked or not, so it never changes width.
      return (
        <div className="t-cb-field" data-size={size} role="group" aria-labelledby={labelId} aria-describedby={described}>
          <span className="t-cb-label" id={labelId}>{field.label}</span>
          <div className="t-cb-chips">
            {(field.options ?? []).map((option, i) => (
              <label key={i} className="t-cb-chip">
                <input type="checkbox" className="t-cb-opt__input" checked={picked.includes(option)}
                  onChange={(event) => change(event.currentTarget.checked
                    ? (field.options ?? []).filter((o) => o === option || picked.includes(o))
                    : picked.filter((o) => o !== option))} />
                <span className="t-cb-ind" data-kind="checkbox" aria-hidden="true" />
                <span>{option}</span>
              </label>
            ))}
            <OwnOption kind="checkbox" on={!!own?.trim()} text={own ?? ''} onText={changeOwn} busy={busy} onEnter={onEnter} s={s} chip />
          </div>
          {note}
        </div>
      );
    }
    case 'slider': {
      const current = typeof value === 'number' ? value : field.min ?? 0;
      const stops = sliderStops(field);
      if (stops) {
        // A few steps read as a segmented control: each stop one segment, the unit after them.
        const labelId = `${id}-label`;
        return wrap(
          <div className="t-cb-seg">
            <Segmented label={field.label} labelledBy={labelId} describedBy={described} tone="accent"
              opts={stops.map((stop) => String(stop))} value={typeof value === 'number' ? String(value) : ''}
              onChange={(next) => change(Number(next))} />
            {field.unit && <span className="t-cb-unit__text">{field.unit}</span>}
          </div>,
          <span className="t-cb-label" id={labelId}>{field.label}</span>,
        );
      }
      const shown = formFieldValueText(field, current);
      return wrap(
        <div className="t-cb-slider">
          <input type="range" className="t-cb-range" id={id} aria-describedby={described} min={field.min} max={field.max} step={field.step ?? 'any'} value={current}
            aria-valuetext={shown} style={{ '--pct': pct(field, current) } as React.CSSProperties}
            onChange={(event) => change(Number(event.currentTarget.value))} />
          <output htmlFor={id} aria-hidden="true">{shown}</output>
        </div>,
      );
    }
    case 'select': {
      // Options go by place, so no option's words can be taken for the own answer's entry.
      const options = field.options ?? [];
      const place = typeof value === 'string' ? options.indexOf(value) : -1;
      const chosen = own !== null ? OWN_ENTRY : place >= 0 ? String(place) : '';
      return wrap(
        <div className="t-cb-pick t-cb-control">
          <select className="ui-select t-cb-select" id={id} aria-describedby={described} value={chosen} data-empty={chosen ? undefined : ''}
            onChange={(event) => {
              const next = event.currentTarget.value;
              if (busy) return;
              if (next === OWN_ENTRY) { onOwn(own ?? ''); return; }
              onOwn(null);
              onChange(next ? options[Number(next)] : null);
            }}>
            <option value="">{s.choose}</option>
            {options.map((option, i) => <option key={i} value={String(i)}>{option}</option>)}
            <option value={OWN_ENTRY}>{s.ownEntry}</option>
          </select>
          {/* Opened by choosing its entry, so it takes the focus then; it is never there when the card appears. */}
          {own !== null && (
            <input type="text" className="ui-input t-cb-input" aria-label={`${field.label}: ${s.ownLabel}`} placeholder={s.ownBoxPlaceholder}
              autoComplete="off" autoFocus readOnly={busy || undefined} value={own}
              onChange={(event) => changeOwn(event.currentTarget.value)} onKeyDown={enter(false)} />
          )}
        </div>,
      );
    }
    case 'date':
      return wrap(
        <MichiMantine>
          <DatesProvider settings={{ locale: 'en', firstDayOfWeek: 1 }}>
            <DatePickerInput
              id={id}
              className="t-cb-date t-cb-control"
              size="xs"
              aria-describedby={described}
              value={isCalendarDay(value) ? value : null}
              onChange={(next) => change(typeof next === 'string' && next ? next : null)}
              valueFormat="YYYY-MM-DD"
              placeholder={s.datePlaceholder}
              clearable
              readOnly={busy}
            />
          </DatesProvider>
        </MichiMantine>,
      );
    case 'time':
      return wrap(
        <input type="text" className="ui-input t-cb-input t-cb-control" {...box} inputMode="numeric" autoComplete="off" spellCheck={false}
          placeholder={s.timePlaceholder} value={typeof value === 'string' ? value : ''}
          onChange={(event) => change(typedTime(event.currentTarget.value))}
          onBlur={(event) => { const settled = settledTime(event.currentTarget.value); if (settled !== event.currentTarget.value) change(settled); }}
          onKeyDown={enter(false)} />,
      );
    case 'number': {
      const whole = field.step !== undefined && Number.isInteger(field.step) && (field.min === undefined || Number.isInteger(field.min));
      const typed = typeof value === 'number' ? String(value) : typeof value === 'string' ? value : '';
      const range = rangeText(field);
      const rangeId = `${id}-range`;
      return wrap(
        <span className="t-cb-unit">
          {/* The range sits quietly inside the box, at its end, and is read with the box's description. */}
          <span className="t-cb-num t-cb-control" data-range={range ? '' : undefined}
            style={range ? { '--cb-range-ch': String(range.length) } as React.CSSProperties : undefined}>
            <input type="text" className="ui-input t-cb-input" {...box} aria-describedby={[range && rangeId, described].filter(Boolean).join(' ') || undefined}
              inputMode={whole ? 'numeric' : 'decimal'} autoComplete="off"
              value={typed} onChange={(event) => change(event.currentTarget.value)}
              onBlur={(event) => { const settled = settledNumber(field, event.currentTarget.value); if (settled !== event.currentTarget.value) change(settled); }}
              onKeyDown={enter(false)} />
            {range && <span className="t-cb-num__range" id={rangeId}>{range}</span>}
          </span>
          {field.unit && <span className="t-cb-unit__text">{field.unit}</span>}
        </span>,
      );
    }
    case 'textarea':
      return wrap(
        <textarea className="ui-input t-cb-input" {...box} rows={2} value={typeof value === 'string' ? value : ''}
          onChange={(event) => change(event.currentTarget.value)} onKeyDown={enter(true)} />,
      );
    default:
      return wrap(
        <input type="text" className="ui-input t-cb-input" {...box} value={typeof value === 'string' ? value : ''}
          onChange={(event) => change(event.currentTarget.value)} onKeyDown={enter(false)} />,
      );
  }
}
