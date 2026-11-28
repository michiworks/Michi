import React from 'react';
import './Segmented.css';

/** One choice of a Segmented control: its value and the words it shows. */
export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

const option = <T extends string>(item: T | SegmentedOption<T>): SegmentedOption<T> => typeof item === 'string' ? { value: item, label: item } : item;

/** Up to this many choices read as a segmented control; more go in a select. */
export const SEGMENTED_MAX = 5;

/**
 * A few short choices side by side (ST-29): a settings row's control slot, an
 * editor's toolbar, a chat form's few-step slider. Native radios underneath,
 * so Tab, Space and the arrow keys work as in a radio group. Its look is CSS
 * (Segmented.css), so a surface can size it; `tone="accent"` draws the chosen
 * one in the accent button's fill and ink instead of the faint ink fill.
 */
export function Segmented<T extends string>({
  opts,
  value,
  onChange,
  label,
  disabled = false,
  tone,
  labelledBy,
  describedBy,
}: {
  opts: ReadonlyArray<T | SegmentedOption<T>>;
  value: T;
  onChange: (v: T) => void;
  label: string;
  /** While a choice saves: the choices stay in view and take no input. */
  disabled?: boolean;
  tone?: 'accent';
  /** A visible label that names the group, in place of `label`. */
  labelledBy?: string;
  describedBy?: string;
}) {
  const name = React.useId();
  return (
    <div role="radiogroup" aria-label={labelledBy ? undefined : label} aria-labelledby={labelledBy} aria-describedby={describedBy}
      aria-disabled={disabled || undefined} className="ui-segmented" data-tone={tone}>
      {opts.map((item) => {
        const o = option(item);
        return (
          <label key={o.value} className="ui-segmented__option">
            <input type="radio" name={name} value={o.value} checked={o.value === value} disabled={disabled} onChange={() => onChange(o.value)}
              className="ui-segmented__input" />
            <span>{o.label}</span>
          </label>
        );
      })}
    </div>
  );
}
