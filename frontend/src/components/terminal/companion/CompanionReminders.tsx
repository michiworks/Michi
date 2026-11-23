import React, { useId, useState } from 'react';
import { toast } from 'sonner';
import { COMPANION_LIMITS, isCompanionClock, type CompanionItemDto, type CompanionReminderDto } from 'michi-shared';
import { Button } from '../../ui/controls';
import { BottomSheet } from '../../ui/BottomSheet';
import { usePhoneLayout } from '../../../hooks/usePhoneLayout';
import { BellRingIcon, CloseIcon, PauseIcon, PlayIcon, PlusIcon } from '../icons';
import { addCompanionReminder, removeCompanionReminder, setCompanionReminderStatus } from '../../../services/api/companion';
import { updateCompanionSnapshot } from '../../../state/companion/companionStore';
import { companionReminderWhen, companionSnoozeTimes } from '../../../state/companion/companionView';

type When = 'hour' | 'tomorrow' | 'daily';
const TEXT_MAX = 200;
const WHEN: ReadonlyArray<{ value: When; label: string }> = [
  { value: 'hour', label: 'In 1 hour' },
  { value: 'tomorrow', label: 'Tomorrow 9:00' },
  { value: 'daily', label: 'Every workday at…' },
];

function errorText(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'unknown error';
}

function upsert(reminders: readonly CompanionReminderDto[], next: CompanionReminderDto): CompanionReminderDto[] {
  return reminders.some((reminder) => reminder.id === next.id)
    ? reminders.map((reminder) => (reminder.id === next.id ? next : reminder))
    : [...reminders, next];
}

/**
 * The reminders and watches Michi keeps for the user (DESIGN R2.9), compact:
 * each with when it goes off, Pause / Resume and Delete, and a "Remind me…"
 * row that adds one without asking the agent. Adding is rare, so its form
 * waits behind the row (owner, 2026-11-22): a bottom sheet on a phone, the
 * form in place under the row elsewhere.
 */
export function CompanionReminders({ reminders, items, clock }: {
  reminders: readonly CompanionReminderDto[];
  items: readonly CompanionItemDto[];
  clock: number;
}) {
  const [text, setText] = useState('');
  const [when, setWhen] = useState<When>('tomorrow');
  const [dailyAt, setDailyAt] = useState('09:00');
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const phone = usePhoneLayout();
  const titleId = useId();
  const live = reminders.filter((reminder) => reminder.status === 'active' || reminder.status === 'paused');
  const titleOf = (itemId: string | null) => (itemId ? items.find((item) => item.id === itemId)?.title ?? null : null);

  const add = async (event: React.FormEvent) => {
    event.preventDefault();
    const body = text.trim();
    if (!body || busy) return;
    if (when === 'daily' && !isCompanionClock(dailyAt)) { toast.error('Pick a time like 09:00'); return; }
    setBusy(true);
    try {
      const times = companionSnoozeTimes(Date.now());
      const reminder = await addCompanionReminder(when === 'daily' ? { text: body, dailyAt }
        : { text: body, at: when === 'hour' ? times.hour : times.tomorrow });
      updateCompanionSnapshot((snapshot) => ({ ...snapshot, reminders: upsert(snapshot.reminders, reminder) }));
      setText('');
      setAdding(false);
      toast(`Michi will remind you ${when === 'hour' ? 'in an hour' : when === 'tomorrow' ? 'tomorrow at 9:00' : `every workday at ${dailyAt}`}`);
    } catch (error) {
      toast.error(`Couldn’t add the reminder: ${errorText(error)}`);
    } finally {
      setBusy(false);
    }
  };
  const toggle = async (reminder: CompanionReminderDto) => {
    try {
      const next = await setCompanionReminderStatus(reminder.id, reminder.status === 'paused' ? 'active' : 'paused');
      updateCompanionSnapshot((snapshot) => ({ ...snapshot, reminders: upsert(snapshot.reminders, next) }));
    } catch (error) {
      toast.error(`Couldn’t update the reminder: ${errorText(error)}`);
    }
  };
  const remove = async (reminder: CompanionReminderDto) => {
    try {
      await removeCompanionReminder(reminder.id);
      updateCompanionSnapshot((snapshot) => ({ ...snapshot, reminders: snapshot.reminders.filter((entry) => entry.id !== reminder.id) }));
    } catch (error) {
      toast.error(`Couldn’t delete the reminder: ${errorText(error)}`);
    }
  };

  const form = (
    <form className="companion-reminder-form" onSubmit={(event) => { void add(event); }}>
      {phone && <h2 className="ui-sheet__title" id={titleId}>Remind me</h2>}
      <input className="ui-input" value={text} maxLength={TEXT_MAX} placeholder="Remind me to…" aria-label="Reminder" enterKeyHint="done"
        // Opening the form is asking to type.
        autoFocus onChange={(event) => setText(event.target.value)} />
      <div className="companion-reminder-when" role="radiogroup" aria-label="When">
        {WHEN.map((option) => (
          <button key={option.value} type="button" role="radio" aria-checked={when === option.value} className="companion-reminder-when__pick"
            onClick={() => setWhen(option.value)}>{option.label}</button>
        ))}
        {when === 'daily' && (
          <input className="ui-input companion-reminder-when__time" type="time" value={dailyAt} aria-label="Time"
            onChange={(event) => setDailyAt(event.target.value)} />
        )}
      </div>
      <div className="companion-reminder-form__buttons">
        <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>Cancel</Button>
        <Button size="sm" variant="primary" type="submit" disabled={!text.trim() || busy}>Add</Button>
      </div>
    </form>
  );

  return (
    <section className="companion-section companion-group" aria-label="Reminders and watches">
      {live.map((reminder) => (
        <div key={reminder.id} className="companion-reminder" data-status={reminder.status}>
          <span className="companion-fold__icon" aria-hidden="true"><BellRingIcon /></span>
          <span className="companion-reminder__text" title={reminder.text}>{reminder.text}</span>
          <span className="companion-reminder__when">
            {reminder.status === 'paused' ? 'Paused · ' : ''}{companionReminderWhen(reminder, titleOf(reminder.itemId), clock)}
          </span>
          <button type="button" className="t-icon-btn t-rest-ink" onClick={() => { void toggle(reminder); }}
            aria-label={`${reminder.status === 'paused' ? 'Resume' : 'Pause'}: ${reminder.text}`}>
            {reminder.status === 'paused' ? <PlayIcon size="sm" /> : <PauseIcon size="sm" />}
          </button>
          <button type="button" className="t-icon-btn t-rest-ink" onClick={() => { void remove(reminder); }} aria-label={`Delete: ${reminder.text}`}>
            <CloseIcon size="sm" />
          </button>
        </div>
      ))}
      {live.length < COMPANION_LIMITS.maxReminders && (
        <button type="button" className="companion-fold__summary companion-reminder-add" aria-expanded={adding} onClick={() => setAdding((open) => !open)}>
          <span className="companion-fold__icon" aria-hidden="true"><BellRingIcon /></span>
          <span className="companion-fold__words"><span className="companion-fold__label">Remind me…</span></span>
          <PlusIcon size="sm" className="companion-fold__chev" />
        </button>
      )}
      {phone
        ? <BottomSheet open={adding} onClose={() => setAdding(false)} labelledBy={titleId}>{adding && <div className="ui-sheet__section">{form}</div>}</BottomSheet>
        : adding && <div className="companion-fold__body">{form}</div>}
    </section>
  );
}
