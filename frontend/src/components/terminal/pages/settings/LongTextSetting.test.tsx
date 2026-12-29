import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { LongTextSetting, previewText } from './LongTextSetting';
import { SettingsLayoutContext } from './settingsPhone';

function Harness({ initial = 'Reply in Chinese.\nLead with the conclusion.', onSave, maxLength = 100, error = null }: {
  initial?: string; onSave?: (text: string) => Promise<string | null>; maxLength?: number; error?: string | null;
}) {
  const [value, setValue] = useState(initial);
  return (
    <LongTextSetting label="Your instructions" value={value} maxLength={maxLength} placeholder="For example" changedNote="Changed elsewhere."
      error={error}
      onSave={async (text) => {
        const stored = onSave ? await onSave(text) : text;
        if (stored !== null) setValue(stored);
        return stored;
      }} />
  );
}

const phone = (ui: React.ReactElement) => render(<SettingsLayoutContext.Provider value="phone">{ui}</SettingsLayoutContext.Provider>);
const field = () => screen.getByRole('textbox', { name: 'Your instructions' }) as HTMLTextAreaElement;

describe('previewText', () => {
  it('runs the lines together, or says None', () => {
    expect(previewText('  One.\n\n Two. \n')).toBe('One. Two.');
    expect(previewText(' \n ')).toBe('None');
  });
});

describe('LongTextSetting in the window', () => {
  it('opens in place on Edit, and Save keeps the text and closes, back on Edit', async () => {
    const save = vi.fn(async (text: string) => text);
    render(<Harness onSave={save} />);
    expect(document.querySelector('.settings-row__desc')?.textContent).toBe('Reply in Chinese. Lead with the conclusion.');
    fireEvent.click(screen.getByRole('button', { name: 'Edit your instructions' }));
    expect(field().closest('[data-reveal]')?.getAttribute('data-reveal')).toBe('arrive');
    expect(document.activeElement).toBe(field());
    expect(screen.queryByRole('button', { name: /Done/ })).toBeNull();
    const saveButton = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(true);
    fireEvent.change(field(), { target: { value: 'Be brief.' } });
    expect(saveButton.disabled).toBe(false);
    // Focus is on Edit in the commit that takes the field away, not a task later: the observer runs right after that commit.
    let focusedOnClose: Element | null = null;
    const closed = new MutationObserver(() => {
      if (!screen.queryByRole('textbox')) focusedOnClose ??= document.activeElement;
    });
    closed.observe(document.body, { childList: true, subtree: true });
    fireEvent.click(saveButton);
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull());
    closed.disconnect();
    expect(save).toHaveBeenCalledWith('Be brief.');
    expect(document.querySelector('.settings-row__desc')?.textContent).toBe('Be brief.');
    expect(focusedOnClose).toBe(screen.getByRole('button', { name: 'Edit your instructions' }));
    expect(document.activeElement).toBe(focusedOnClose);
  });

  it('Cancel drops what was typed; saving no text clears it, with no Clear button', async () => {
    const save = vi.fn(async (text: string) => text);
    render(<Harness onSave={save} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit your instructions' }));
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
    fireEvent.change(field(), { target: { value: 'Something else.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(save).not.toHaveBeenCalled();
    expect(document.querySelector('.settings-row__desc')?.textContent).toBe('Reply in Chinese. Lead with the conclusion.');

    fireEvent.click(screen.getByRole('button', { name: 'Edit your instructions' }));
    expect(field().value).toBe('Reply in Chinese.\nLead with the conclusion.');
    fireEvent.change(field(), { target: { value: '' } });
    fireEvent.keyDown(field(), { key: 's', metaKey: true });
    await waitFor(() => expect(save).toHaveBeenCalledWith(''));
    await waitFor(() => expect(document.querySelector('.settings-row__desc')?.textContent).toBe('None'));
  });

  it('stays open when the save did not go through', async () => {
    render(<Harness onSave={async () => null} error="Couldn’t save your instructions." />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit your instructions' }));
    fireEvent.change(field(), { target: { value: 'Be brief.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).getAttribute('aria-busy')).not.toBe('true'));
    expect(field().value).toBe('Be brief.');
    expect(screen.getByRole('alert').textContent).toBe('Couldn’t save your instructions.');
  });

  it('counts the characters only from 90% of the limit', () => {
    render(<Harness initial="" maxLength={10} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit your instructions' }));
    fireEvent.change(field(), { target: { value: '12345678' } });
    expect(document.querySelector('.long-text-count')).toBeNull();
    fireEvent.change(field(), { target: { value: '123456789' } });
    expect(document.querySelector('.long-text-count')?.textContent).toBe('9 / 10');
    fireEvent.change(field(), { target: { value: '1234567890' } });
    expect(document.querySelector('.long-text-count')?.hasAttribute('data-full')).toBe(true);
  });
});

describe('LongTextSetting on a phone', () => {
  it('opens full screen from the whole row; ✕ with no changes closes at once', () => {
    phone(<Harness />);
    expect(screen.queryByRole('button', { name: 'Edit your instructions' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Your instructions' }));
    const dialog = screen.getByRole('dialog', { name: 'Your instructions' });
    const sheet = dialog.closest('.long-text-screen')!;
    expect(within(dialog).getByRole('textbox', { name: 'Your instructions' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(sheet.hasAttribute('inert')).toBe(true);
    expect(sheet.getAttribute('aria-hidden')).toBe('true');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('asks before ✕ drops changes: Keep editing keeps them, Discard changes closes without saving', async () => {
    const save = vi.fn(async (text: string) => text);
    phone(<Harness onSave={save} />);
    fireEvent.click(screen.getByRole('button', { name: 'Your instructions' }));
    fireEvent.change(field(), { target: { value: 'Be brief.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Keep editing' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Discard changes' })).toBeNull());
    expect(field().value).toBe('Be brief.');

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
    expect(screen.queryByRole('dialog', { name: 'Your instructions' })).toBeNull();
    expect(save).not.toHaveBeenCalled();
  });

  it('Save in the header keeps the text and closes; a failed save stays and says why', async () => {
    const save = vi.fn(async (text: string) => text);
    const { unmount } = phone(<Harness onSave={save} />);
    fireEvent.click(screen.getByRole('button', { name: 'Your instructions' }));
    fireEvent.change(field(), { target: { value: 'Be brief.' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(save).toHaveBeenCalledWith('Be brief.');
    expect(document.querySelector('.settings-row__desc')?.textContent).toBe('Be brief.');
    unmount();

    phone(<Harness onSave={async () => null} error="Couldn’t save your instructions." />);
    fireEvent.click(screen.getByRole('button', { name: 'Your instructions' }));
    fireEvent.change(field(), { target: { value: 'Be brief.' } });
    await act(async () => { fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' })); });
    expect(within(screen.getByRole('dialog')).getByRole('alert').textContent).toBe('Couldn’t save your instructions.');
  });

  it('fits the screen to the part the keyboard leaves', () => {
    const viewport = Object.assign(new EventTarget(), { height: 400, offsetTop: 30, scale: 1 });
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
    try {
      phone(<Harness />);
      fireEvent.click(screen.getByRole('button', { name: 'Your instructions' }));
      const dialog = screen.getByRole('dialog') as HTMLElement;
      expect(dialog.style.top).toBe('30px');
      expect(dialog.style.height).toBe('400px');
      expect(dialog.hasAttribute('data-keyboard')).toBe(window.innerHeight - 400 >= 120);
      act(() => {
        Object.assign(viewport, { height: 700, offsetTop: 0 });
        viewport.dispatchEvent(new Event('resize'));
      });
      expect(dialog.style.top).toBe('0px');
      expect(dialog.style.height).toBe('700px');
    } finally {
      delete (window as { visualViewport?: unknown }).visualViewport;
    }
  });
});
