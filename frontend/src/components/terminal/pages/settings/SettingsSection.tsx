import React, { useContext, useId } from 'react';
import { ChevronRightIcon } from '../../icons';
import { InfoTip } from '../../../ui/InfoTip';
import { SettingsPageLabelContext } from './settingsPhone';

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The name of the section's first row. */
function firstRowLabel(children: React.ReactNode): React.ReactNode {
  const [first] = React.Children.toArray(children);
  return React.isValidElement<{ label?: React.ReactNode }>(first) && (first.type === SettingsRow || first.type === SettingsNavRow) ? first.props.label : null;
}

/**
 * One titled group of settings: an h2 with an optional status on the right,
 * an optional intro, then rows, which stand on one ground (Settings.css).
 * Space alone separates sections.
 *
 * A title that only repeats a name already on screen, the page's own or that
 * of the first row under it, stays for screen readers and is not shown.
 */
export function SettingsSection({ title, aside, intro, className, joined, children }: {
  title: string;
  /** Right of the title: a short status ("Off", "Connected"). */
  aside?: React.ReactNode;
  /** Under the title; a string or a few paragraphs. */
  intro?: React.ReactNode;
  className?: string;
  /** The section after it follows close, as one block with it. */
  joined?: boolean;
  children?: React.ReactNode;
}) {
  const id = useId();
  const pageLabel = useContext(SettingsPageLabelContext);
  const rowLabel = firstRowLabel(children);
  const repeats = (pageLabel !== null && sameName(title, pageLabel)) || (typeof rowLabel === 'string' && sameName(title, rowLabel));
  return (
    <section className={className ? `settings-section ${className}` : 'settings-section'} aria-labelledby={id} data-joined={joined ? '' : undefined}
      data-title-repeats={repeats ? '' : undefined}>
      <div className="settings-section__head">
        <h2 id={id} className="settings-section__title">{title}</h2>
        {aside != null && aside !== false && <div className="settings-section__aside">{aside}</div>}
      </div>
      {intro != null && <div className="settings-section__intro">{typeof intro === 'string' ? <p>{intro}</p> : intro}</div>}
      {React.Children.toArray(children).length > 0 && <div className="settings-section__body">{children}</div>}
    </section>
  );
}

/**
 * A setting: its name and description on the left, its control on the
 * right (under the name when the section is narrow). `children` span the
 * full width below, for a radio list or notes about the control.
 */
export function SettingsRow({ label, labelFor, labelId, tip, description, control, children, className, disabled, reason, status }: {
  label: React.ReactNode;
  /** Beside settings-row, for a row with a layout of its own (a row that opens as a whole). */
  className?: string;
  /** What the setting does, behind a "?" beside its name (InfoTip). */
  tip?: string;
  /** Renders the name as a <label> for this control id. */
  labelFor?: string;
  /** For a group (radiogroup, fieldset) labelled by the name. */
  labelId?: string;
  description?: React.ReactNode;
  disabled?: boolean;
  reason?: React.ReactNode;
  status?: React.ReactNode;
  control?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const name = labelFor && !disabled
    ? <label className="settings-row__label" htmlFor={labelFor} id={labelId}>{label}</label>
    : <div className="settings-row__label" id={labelId}>{label}</div>;
  return (
    <div data-disabled={disabled || undefined} className={className ? `settings-row ${className}` : 'settings-row'}>
      <div className="settings-row__text">
        {tip ? <div className="settings-row__head">{name}<InfoTip text={tip} /></div> : name}
        {description != null && description !== false && <div className="settings-row__desc">{description}</div>}
        {reason != null && reason !== false && <div className="settings-row__reason">{reason}</div>}
      </div>
      {React.Children.toArray([control, status]).length > 0 && <div className="settings-row__control" inert={disabled}>
        {status != null && status !== false && <span className="settings-row__status">{status}</span>}{control}
      </div>}
      {React.Children.toArray(children).length > 0 && <div className="settings-row__body">{children}</div>}
    </div>
  );
}

export function SettingsNavRow({ label, description, tip, value, onOpen }: {
  label: React.ReactNode;
  description?: React.ReactNode;
  tip?: string;
  value?: React.ReactNode;
  onOpen: () => void;
}) {
  return <SettingsRow className="settings-nav-row" tip={tip} description={description}
    label={<button className="settings-nav-row__button" type="button" onClick={onOpen}>{label}</button>}
    status={value} control={<ChevronRightIcon size={14} />} />;
}

export function SettingsFormFooter({ children }: { children: React.ReactNode }) {
  return <div className="settings-form-footer">{children}</div>;
}
