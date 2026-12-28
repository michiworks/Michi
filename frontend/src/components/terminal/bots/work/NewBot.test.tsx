import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { BotProfileInput } from 'michi-shared';
import { chooseFace } from 'michi-shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BOT_AGENT_STATUS } from '../botTestFixtures';
import { NewBot } from './NewBot';
import { fixtureSnapshot } from './workFixtures';

vi.mock('../../../../state/chatStore', async (original) => ({
  ...(await original<object>()),
  useOptionalChatProjects: () => ({ agentStatus: BOT_AGENT_STATUS, agentStatusConnectionId: 'local' }),
}));
vi.mock('../../../../hooks/useRuntimeCatalog', async () => {
  const { botCatalog } = await import('../botTestFixtures');
  return { useRuntimeCatalog: (opts: { runtime?: string | null; provider?: string | null }) => ({ ...botCatalog(opts.runtime, opts.provider), loading: false, waiting: false, error: null, retry: vi.fn() }) };
});
vi.mock('../../../../services/api/modelPicker', async () => (await import('../../modelPickerTestUtils')).modelPickerApiMock());

const { bots } = fixtureSnapshot();
const places = [{ id: 'w-michi', name: 'michi', folders: ['frontend', 'docs'] }];
const onCreate = vi.fn<(input: BotProfileInput) => Promise<void>>(async () => {});
const onClose = vi.fn();
beforeEach(() => { onCreate.mockReset().mockResolvedValue(undefined); onClose.mockReset(); });

const open = () => render(<NewBot bots={bots} places={places} onCreate={onCreate} onClose={onClose} />);
const nameField = () => screen.getByRole('textbox', { name: 'Name' });
const type = (text: string) => fireEvent.change(nameField(), { target: { value: text } });
const faces = () => within(screen.getByRole('radiogroup', { name: 'Face' })).getAllByRole('radio') as HTMLInputElement[];
const create = async () => {
  fireEvent.click(screen.getByRole('button', { name: /^Create/ }));
  await waitFor(() => expect(onCreate).toHaveBeenCalled());
  return onCreate.mock.lastCall![0];
};

describe('NewBot', () => {
  it('needs only a name, and sends the face that name gives', async () => {
    open();
    type(' Kettle ');
    const input = await create();
    const face = chooseFace('Kettle', bots);
    expect(input).toEqual({ name: 'Kettle', seed: face.seed, hue: face.hue, runtime: expect.objectContaining({ runtimeId: 'claude', modelId: 'opus-5.5' }) });
  });

  it('keeps a picked face, and its page, whatever is typed after', async () => {
    open();
    type('Ket');
    fireEvent.click(faces()[2]);
    type('Kettle');
    expect(faces().map((face) => face.checked)).toEqual([false, false, true, false, false, false]);
    expect((await create()).seed).toMatch(/^Ket~0\/2#/);
  });

  it('follows the name again after Shuffle', async () => {
    open();
    type('Ket');
    fireEvent.click(faces()[2]);
    fireEvent.click(screen.getByRole('button', { name: 'Six more' }));
    type('Kettle');
    expect((await create()).seed).toMatch(/^Kettle~1\/0#/);
  });

  it('keeps a picked hue while the face changes', async () => {
    open();
    fireEvent.click(screen.getByRole('radio', { name: 'Blue' }));
    type('Kettle');
    expect(await create()).toMatchObject({ hue: 1, seed: chooseFace('Kettle', bots).seed });
  });

  it('says what is wrong with a name beside it, and goes there', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(screen.getByRole('alert').textContent).toBe('Give it a name.');
    expect(document.activeElement).toBe(nameField());
    type('travel');
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.submit(nameField().closest('form')!);
    expect(screen.getByRole('alert').textContent).toBe('There is already a Travel.');
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('keeps everything typed when it could not be created', async () => {
    onCreate.mockRejectedValue(new Error('Michi isn’t answering.'));
    open();
    type('Kettle');
    fireEvent.click(screen.getByRole('button', { name: /^docs/ }));
    expect((await create()).scope).toEqual([{ workspaceId: 'w-michi', path: 'docs' }]);
    expect((await screen.findByRole('alert')).textContent).toBe('Michi isn’t answering.');
    expect((nameField() as HTMLInputElement).value).toBe('Kettle');
  });

  it('goes faces, Six more, colors, name by keyboard, one stop per group', () => {
    const { container } = open();
    const groups = new Set<string>();
    const stops = [...container.querySelectorAll<HTMLElement>('.bot-surface__body :is(input, button, textarea)')].flatMap((el) => {
      if (!(el instanceof HTMLInputElement) || el.type !== 'radio') return [el.getAttribute('aria-label') ?? ''];
      if (groups.has(el.name)) return [];
      groups.add(el.name);
      return [el.closest('[role=radiogroup]')!.getAttribute('aria-label')!];
    });
    expect(stops.slice(0, 5)).toEqual(['Face', 'Six more', 'Color', 'Name', 'What does it look after?']);
  });

  it('closes on Esc', () => {
    open();
    fireEvent.keyDown(nameField(), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
