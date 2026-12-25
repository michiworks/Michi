import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotMemory, BotMemoryLine, MemoryChangedEvent } from 'michi-shared';

const api = vi.hoisted(() => ({ fetchBotMemory: vi.fn(), updateMemory: vi.fn(), deleteMemory: vi.fn() }));
const env = vi.hoisted(() => ({ phone: false, changed: new Set<(event: MemoryChangedEvent) => void>() }));
const shell = vi.hoisted(() => ({ recordUndo: vi.fn(), error: vi.fn() }));
vi.mock('../../../../services/api/botWork', async (original) => ({ ...(await original<object>()), fetchBotMemory: api.fetchBotMemory }));
vi.mock('../../../../services/api/memories', async (original) => ({ ...(await original<object>()), updateMemory: api.updateMemory, deleteMemory: api.deleteMemory }));
vi.mock('../../../../state/memory/memoryNotifications', () => ({
  onMemoryChanged: (listener: (event: MemoryChangedEvent) => void) => { env.changed.add(listener); return () => env.changed.delete(listener); },
  runSelfMutation: (_id: string, action: () => Promise<unknown>) => action(),
}));
vi.mock('../../../../state/undoStack', () => ({ recordUndo: shell.recordUndo }));
vi.mock('sonner', () => ({ toast: { error: shell.error } }));
vi.mock('../../../../hooks/usePhoneLayout', () => ({ usePhoneLayout: () => env.phone }));

const { MemoryApiError } = await import('../../../../services/api/memories');
const { MEMORY_SEEN_KEY, markMemorySeen, memorySeenAt, resetBotMemoryForTests } = await import('../../../../state/bots/botMemory');
const { BotMemoryView } = await import('./BotMemoryView');
const { NOW, bot } = await import('./workFixtures');

const HOUR = 3_600_000;
const line = (id: string, text: string, over: Partial<BotMemoryLine> = {}): BotMemoryLine => ({ id, text, said: false, nodeId: 'n-old', version: 3, at: NOW - 48 * HOUR, ...over });
const memoryOf = (...lines: BotMemoryLine[]): BotMemory => ({ topics: [{ name: 'Flights', lines }], also: ['visas', 'packing'], notes: 612 });
const DIRECT = line('direct', 'You take the direct one.');
const WINDOW = line('window', 'A window going out', { said: true });
const FERRY = line('ferry', 'The ferry leaves early.', { at: NOW - HOUR });

const open = vi.fn();
async function show() {
  const view = render(<BotMemoryView bot={bot('travel', 'Travel', 0)} onOpenConversation={open} onBack={vi.fn()} onClose={vi.fn()} />);
  await act(async () => {});
  return view;
}
const sentence = (name: string) => screen.getByRole('button', { name });
const pick = (name: string, action: string) => {
  fireEvent.click(sentence(name));
  fireEvent.click(env.phone ? screen.getByRole('button', { name: action }) : screen.getByRole('menuitem', { name: action }));
};
const field = () => screen.getByRole('textbox', { name: 'Correct it' }) as HTMLTextAreaElement;
const saved = (body: string) => ({ id: 'direct', body, version: 4, updatedAt: NOW });
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  env.phone = false;
  env.changed.clear();
  resetBotMemoryForTests();
  window.localStorage.removeItem(MEMORY_SEEN_KEY);
  for (const fn of [...Object.values(api), ...Object.values(shell), open]) fn.mockReset();
  api.fetchBotMemory.mockResolvedValue(memoryOf(WINDOW, DIRECT, FERRY));
  api.deleteMemory.mockResolvedValue(undefined);
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('what it shows', () => {
  it('marks what the person said, and what was learned since the last look', async () => {
    markMemorySeen('travel', NOW - 24 * HOUR);
    api.fetchBotMemory.mockResolvedValue(memoryOf({ ...WINDOW, at: NOW - HOUR }, DIRECT, FERRY));
    await show();
    const marks = (name: string) => ({ said: sentence(name).dataset.said, fresh: sentence(name).dataset.new });
    expect(marks('A window going out.')).toEqual({ said: 'true', fresh: undefined });
    expect(marks('You take the direct one.')).toEqual({ said: undefined, fresh: undefined });
    expect(marks('The ferry leaves early.')).toEqual({ said: undefined, fresh: 'true' });
    expect(screen.getByText('Also visas, packing. From 612 notes.')).toBeTruthy();
    expect(memorySeenAt('travel')).toBe(NOW);
  });

  it('marks nothing on the first look', async () => {
    await show();
    expect(document.querySelector('[data-new]')).toBeNull();
    expect(memorySeenAt('travel')).toBe(NOW);
  });

  it('reads again when memory changes, and a read that fails keeps what is there', async () => {
    await show();
    api.fetchBotMemory.mockRejectedValueOnce(new Error('offline'));
    for (const changed of env.changed) { changed({} as MemoryChangedEvent); changed({} as MemoryChangedEvent); }
    await tick(300);
    expect(api.fetchBotMemory).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('status').textContent).toContain('Couldn’t load the latest.');
    expect(sentence('You take the direct one.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await act(async () => {});
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('a sentence', () => {
  it('opens the conversation it comes from, by the keyboard too', async () => {
    await show();
    fireEvent.keyDown(sentence('You take the direct one.'), { key: 'Enter' });
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open conversation' }));
    expect(open).toHaveBeenCalledWith('n-old');
  });

  it('is corrected in its place, and is the person’s from then on', async () => {
    await show();
    pick('You take the direct one.', 'Correct');
    expect(document.activeElement).toBe(field());
    fireEvent.change(field(), { target: { value: ' Direct, up to ¥15,000 more. ' } });
    api.updateMemory.mockResolvedValue(saved('Direct, up to ¥15,000 more.'));
    api.fetchBotMemory.mockReturnValue(new Promise(() => {}));
    fireEvent.keyDown(field(), { key: 'Enter' });
    await act(async () => {});
    expect(api.updateMemory).toHaveBeenCalledWith('direct', { body: 'Direct, up to ¥15,000 more.', expectedVersion: 3 });
    expect(sentence('Direct, up to ¥15,000 more.').dataset.said).toBe('true');
    expect(document.activeElement).toBe(sentence('Direct, up to ¥15,000 more.'));
  });

  it('changed meanwhile: it is read once more, the typed words stay, and Save goes over the new version', async () => {
    await show();
    pick('You take the direct one.', 'Correct');
    fireEvent.change(field(), { target: { value: 'Mine' } });
    api.updateMemory.mockRejectedValueOnce(new MemoryApiError(409, 'changed', { code: 'version_conflict', currentVersion: 5 })).mockResolvedValue(saved('Mine'));
    api.fetchBotMemory.mockResolvedValue(memoryOf({ ...DIRECT, text: 'Theirs.', version: 5 }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await act(async () => {});
    expect(api.fetchBotMemory).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('alert').textContent).toContain('Theirs.');
    expect(field().value).toBe('Mine');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await act(async () => {});
    expect(api.updateMemory).toHaveBeenLastCalledWith('direct', { body: 'Mine', expectedVersion: 5 });
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('keeps the typed words when a read no longer brings the sentence', async () => {
    await show();
    pick('You take the direct one.', 'Correct');
    fireEvent.change(field(), { target: { value: 'Mine' } });
    api.fetchBotMemory.mockResolvedValue({ topics: [{ name: 'Stays', lines: [WINDOW] }], also: [], notes: 1 });
    for (const changed of env.changed) changed({} as MemoryChangedEvent);
    await tick(300);
    expect(screen.getByRole('region', { name: 'Stays' })).toBeTruthy();
    expect(field().value).toBe('Mine');
  });

  it('Esc leaves it as it was', async () => {
    await show();
    pick('You take the direct one.', 'Correct');
    fireEvent.change(field(), { target: { value: 'Mine' } });
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(document.activeElement).toBe(sentence('You take the direct one.'));
    expect(api.updateMemory).not.toHaveBeenCalled();
  });
});

describe('Forget', () => {
  const undo = () => shell.recordUndo.mock.calls[0][0].undo() as unknown;

  it('takes it off the page at once and deletes it once Undo has gone', async () => {
    await show();
    pick('You take the direct one.', 'Forget');
    expect(screen.queryByRole('button', { name: 'You take the direct one.' })).toBeNull();
    expect(screen.getByText(/From 611 notes/)).toBeTruthy();
    await tick(6_000);
    expect(api.deleteMemory).not.toHaveBeenCalled();
    await tick(2_000);
    expect(api.deleteMemory).toHaveBeenCalledTimes(1);
    expect(api.deleteMemory.mock.calls[0][0]).toBe('direct');
    expect(undo()).toBe(false);
  });

  it('Undo puts it back, and nothing is deleted', async () => {
    await show();
    pick('You take the direct one.', 'Forget');
    act(() => { expect(undo()).not.toBe(false); });
    await tick(10_000);
    expect(sentence('You take the direct one.')).toBeTruthy();
    expect(api.deleteMemory).not.toHaveBeenCalled();
  });

  it('a window that closes deletes it then', async () => {
    await show();
    pick('You take the direct one.', 'Forget');
    window.dispatchEvent(new Event('pagehide'));
    await act(async () => {});
    expect(api.deleteMemory).toHaveBeenCalledWith('direct', undefined, { keepalive: true });
  });

  it('comes back with the reason when it could not be deleted', async () => {
    env.phone = true;
    await show();
    pick('You take the direct one.', 'Forget');
    api.deleteMemory.mockRejectedValue(new Error('offline'));
    await tick(8_000);
    expect(shell.error).toHaveBeenCalledWith('Couldn’t forget it: offline');
    expect(sentence('You take the direct one.')).toBeTruthy();
  });
});
