import React from 'react';
import { MenuPresence } from '../ContextMenu';
import { CheckIcon, ChevronDownIcon } from '../terminal/icons';
import { ActionMenu, type ActionMenuEntry } from './ActionMenu';
import './FormRows.css';

/** A dialog's form row: its label beside its field. Without a label the value starts where the fields do. */
export function FormRow({ label, htmlFor, labelId, top, children }: {
  label?: string;
  /** The input the label names. */
  htmlFor?: string;
  /** Set for a field a <label> cannot name (a menu, a list): its aria-labelledby points here. */
  labelId?: string;
  /** The value is taller than one field: keep the label on its first line. */
  top?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="ui-form-row" data-top={top || undefined}>
      {label && (htmlFor
        ? <label className="ui-form-label" htmlFor={htmlFor}>{label}</label>
        : <span className="ui-form-label" id={labelId}>{label}</span>)}
      {children}
    </div>
  );
}

/** The longest a choice menu gets before it scrolls. */
const MENU_MAX_HEIGHT = 320;

export interface MenuFieldOption { value: string; label: string }

/**
 * A form's choice: a field that opens a menu of its options, the current one
 * checked. Its button reads "<label> <current>". `extra` adds entries after
 * the options (Connect a machine). The dialog around it is a layer="window",
 * so the menu opens over it, and leaves captureEscape off, so Escape closes
 * the menu first.
 */
export function MenuField({ label, labelId, value, options, onChange, current, placeholder, extra, disabled, children }: {
  label: string;
  /** The visible label's id; without one the button is named by `label`. */
  labelId?: string;
  value: string;
  options: readonly MenuFieldOption[];
  onChange: (value: string) => void;
  /** What the button says when that is not the chosen option's label. */
  current?: string;
  /** What it says with nothing chosen. */
  placeholder?: string;
  extra?: readonly ActionMenuEntry[];
  disabled?: boolean;
  /** A note at the field's end, before its chevron. */
  children?: React.ReactNode;
}) {
  const [anchor, setAnchor] = React.useState<HTMLButtonElement | null>(null);
  const ownLabelId = React.useId();
  const valueId = React.useId();
  const items: ActionMenuEntry[] = [
    ...options.map((option) => ({
      id: option.value,
      label: <span className="michi-menu-label">{option.label}</span>,
      checked: option.value === value,
      // The desktop menu draws no mark for a checked radio; the slot keeps labels aligned.
      icon: option.value === value
        ? <CheckIcon aria-hidden className="ui-form-menu-mark" />
        : <span aria-hidden className="ui-form-menu-mark" />,
      onSelect: () => onChange(option.value),
    })),
    ...(extra ?? []),
  ];
  return <>
    <button
      type="button"
      className="ui-form-field ui-form-menu"
      aria-haspopup="menu"
      aria-expanded={!!anchor}
      aria-labelledby={`${labelId ?? ownLabelId} ${valueId}`}
      disabled={disabled}
      onClick={(event) => { const button = event.currentTarget; setAnchor((open) => (open ? null : button)); }}
    >
      {!labelId && <span id={ownLabelId} className="sr-only">{label}</span>}
      <span className="ui-form-menu__value" id={valueId}>{current ?? options.find((option) => option.value === value)?.label ?? placeholder}</span>
      {children}
      <ChevronDownIcon aria-hidden />
    </button>
    <MenuPresence>{anchor && <ActionMenu key="menu" anchor={anchor} label={label} items={items} maxHeight={MENU_MAX_HEIGHT}
      width={Math.round(anchor.getBoundingClientRect().width)} onClose={() => setAnchor(null)} />}</MenuPresence>
  </>;
}
