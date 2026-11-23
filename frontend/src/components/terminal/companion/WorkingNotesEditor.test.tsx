import React, { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { toast } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkingNotesDialog } from './WorkingNotesEditor';

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));

const NOTES = [
  '- 11-22 07:06 asked which page; don\'t ask again.',
  '- 11-21 10:29 Library notices for the East branch.',
  '- 11-21 18:29 second wave.',
  '- Plan: one summary on Monday.',
].join('\n');

const saves: string[] = [];

/** The dialog over notes that a save replaces, as the Settings page's snapshot does. */
function Harness({ initial = NOTES, onClose }: { initial?: string; onClose?: () => void }) {
  const [notes, setNotes] = useState(initial);
  const [open, setOpen] = useState(true);
  return <WorkingNotesDialog open={open} onClose={() => { setOpen(false); onClose?.(); }} notes={notes} byCheckin={false} name="Robin"
    onSave={async (text) => { saves.push(text); setNotes(text); return text; }} />;
}

const group = (name: string) => screen.getByRole('region', { name });

beforeEach(() => {
  saves.length = 0;
  vi.mocked(toast).mockClear();
});

describe('WorkingNotesDialog', () => {
  it('lists the notes by day, newest first after the plans, with a rail to jump between them', async () => {
    render(<Harness />);
    const dialog = await screen.findByRole('dialog');
    const heads = within(dialog).getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent);
    expect(heads.slice(0, 1)).toEqual(['Plans']);
    expect(heads).toHaveLength(3);
    expect(within(group(heads[2]!)).getAllByRole('listitem')).toHaveLength(2);
    expect(within(within(dialog).getByRole('navigation', { name: 'Days' })).getAllByRole('button').map((button) => button.textContent)).toEqual(heads);
    expect(within(dialog).getByText(`${NOTES.length} / 4000`)).toBeTruthy();
  });

  it('deletes a note at once, and Undo puts the notes back as they were', async () => {
    render(<Harness />);
    await screen.findByRole('dialog');
    const waves = within(group(screen.getAllByRole('heading', { level: 3 })[2].textContent!));
    fireEvent.click(waves.getAllByRole('button', { name: 'Delete note' })[0]);
    await waitFor(() => expect(saves).toEqual([NOTES.replace('- 11-21 10:29 Library notices for the East branch.\n', '')]));
    expect(toast).toHaveBeenCalledWith('Deleted a note', { action: { label: 'Undo', onClick: expect.any(Function) } });
    const undo = vi.mocked(toast).mock.calls[0][1]!.action as { onClick(event: unknown): void };
    act(() => undo.onClick({}));
    await waitFor(() => expect(saves.at(-1)).toBe(NOTES));
  });

  it('deletes a whole day', async () => {
    render(<Harness />);
    await screen.findByRole('dialog');
    const day = screen.getAllByRole('heading', { level: 3 })[2].textContent!;
    fireEvent.click(within(group(day)).getByRole('button', { name: `Delete ${day}` }));
    await waitFor(() => expect(saves).toEqual(['- 11-22 07:06 asked which page; don\'t ask again.\n- Plan: one summary on Monday.']));
    expect(toast).toHaveBeenCalledWith(`Deleted ${day}`, expect.anything());
  });

  it('edits a note in place: Enter saves it after the same day and time, Escape leaves it as it was', async () => {
    render(<Harness />);
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: 'second wave.' }));
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Edit note' }), { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'Edit note' })).toBeNull();
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'second wave.' }));
    const field = screen.getByRole('textbox', { name: 'Edit note' });
    fireEvent.change(field, { target: { value: 'second reminder: pickup confirmed.' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(saves).toEqual([NOTES.replace('- 11-21 18:29 second wave.', '- 11-21 18:29 second reminder: pickup confirmed.')]));
  });

  it('saves what was typed in the text when the user goes back to the list, or closes the window', async () => {
    render(<Harness />);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Text' }));
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Working notes' }), { target: { value: '- 11-23 Only this.' } });
    fireEvent.click(within(dialog).getByRole('radio', { name: 'List' }));
    await waitFor(() => expect(saves).toEqual(['- 11-23 Only this.']));
    expect(await within(dialog).findByRole('button', { name: 'Only this.' })).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('radio', { name: 'Text' }));
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Working notes' }), { target: { value: '- 11-23 Typed, then closed.' } });
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(saves.at(-1)).toBe('- 11-23 Typed, then closed.'));
  });
});
