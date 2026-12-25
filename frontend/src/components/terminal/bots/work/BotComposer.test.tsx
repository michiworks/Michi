import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Editor } from '@tiptap/react';
import '../../../MentionEditor';
import { BotComposer, type BotComposerProps } from './BotComposer';
import { fixtureSnapshot } from './workFixtures';

const upload = vi.hoisted(() => vi.fn());
vi.mock('../../../../services/api', async (original) => ({ ...await original<object>(), importWorkspaceFileUpload: upload }));

beforeEach(() => {
  upload.mockReset().mockResolvedValue({ filePath: '.attachments/map.txt', displayName: 'map.txt' });
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
});
afterEach(() => { vi.unstubAllGlobals(); });

async function open(props: Partial<BotComposerProps> = {}) {
  const onSend = vi.fn<BotComposerProps['onSend']>();
  const at = (more: Partial<BotComposerProps> = {}) => <BotComposer placeholder="Message Travel" onSend={onSend} {...props} {...more} />;
  const view = render(at());
  const field = await screen.findByRole('textbox');
  await waitFor(() => expect((field as HTMLElement & { editor?: Editor }).editor).toBeTruthy());
  const { editor } = field as HTMLElement & { editor: Editor };
  return { onSend, field, update: (more: Partial<BotComposerProps>) => view.rerender(at(more)), type: (text: string) => act(async () => { editor.commands.insertContent(text); }) };
}
const press = (field: HTMLElement, init: KeyboardEventInit = {}) => act(async () => { fireEvent.keyDown(field, { key: 'Enter', ...init }); });
const send = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Send (Enter)' });

describe('BotComposer', () => {
  it('sends with Enter and empties; an empty field sends nothing', async () => {
    const { onSend, field, type } = await open();
    await press(field);
    expect(onSend).not.toHaveBeenCalled();
    expect(send().disabled).toBe(true);
    await type('No car');
    await press(field);
    expect(onSend.mock.calls).toEqual([[{ text: 'No car', attachments: [] }]]);
    expect(field.textContent).toBe('');
  });

  it('breaks the line with Shift+Enter', async () => {
    const { onSend, field, type } = await open();
    await type('Ten days');
    await press(field, { shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
    await type('no car');
    await press(field);
    expect(onSend).toHaveBeenCalledWith({ text: 'Ten days\nno car', attachments: [] });
  });

  it('leaves the Enter that an input method owns alone', async () => {
    const { onSend, field, type } = await open();
    await type('ノルウェー');
    await press(field, { isComposing: true });
    expect(onSend).not.toHaveBeenCalled();
    expect(field.textContent).toContain('ノルウェー');
  });

  it('keeps the words while the last message is on its way', async () => {
    const { onSend, field, type, update } = await open({ busy: true });
    await type('And the cat?');
    await press(field);
    expect(send().disabled).toBe(true);
    expect(onSend).not.toHaveBeenCalled();
    update({ busy: false });
    await press(field);
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('puts back a message that did not go', async () => {
    const { field, type } = await open({ onSend: () => Promise.reject(new Error('offline')) });
    await type('Book it');
    await press(field);
    await waitFor(() => expect(field.textContent).toBe('Book it'));
  });

  it('takes a dropped file and sends it, words or none', async () => {
    const { onSend, field } = await open({ workspace: { id: 'w', cwd: '/w' } });
    const file = new File(['x'], 'map.txt');
    await act(async () => { fireEvent.drop(field, { dataTransfer: { types: ['Files'], files: [file], items: [] } }); });
    expect(await screen.findByText('map.txt')).toBeTruthy();
    await act(async () => { fireEvent.click(send()); });
    expect(onSend).toHaveBeenCalledWith({ text: '', attachments: [{ name: 'map.txt', absPath: '/w/.attachments/map.txt', relPath: '.attachments/map.txt' }] });
    expect(screen.queryByText('map.txt')).toBeNull();
  });

  it('shows who is spoken to and changes it', async () => {
    const onPick = vi.fn();
    await open({ to: { bots: fixtureSnapshot().bots, value: 'builder', onPick } });
    expect(screen.getByRole('button', { name: 'Builder' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Travel' }).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Travel' }));
    expect(onPick).toHaveBeenCalledWith('travel');
  });
});
