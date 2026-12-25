import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BOT_AGENT_STATUS } from '../botTestFixtures';
import { BotPage, type BotPageProps } from './BotPage';
import { routineForCard, runsLine, type BotRunOutcome } from './BotRoutineCard';
import { NOW, bot, fixtureSnapshot } from './workFixtures';

vi.mock('../../../../state/chatStore', async (original) => ({
  ...(await original<object>()),
  useOptionalChatProjects: () => ({ agentStatus: BOT_AGENT_STATUS, agentStatusConnectionId: 'local' }),
}));
vi.mock('../../../../hooks/useRuntimeCatalog', async () => {
  const { botCatalog } = await import('../botTestFixtures');
  return { useRuntimeCatalog: (opts: { runtime?: string | null; provider?: string | null }) => ({ ...botCatalog(opts.runtime, opts.provider), loading: false, waiting: false, error: null, retry: vi.fn() }) };
});
vi.mock('../../../../services/api/modelPicker', async () => (await import('../../modelPickerTestUtils')).modelPickerApiMock());

const travel = bot('travel', 'Travel', 0, { charter: 'Plans trips.', scope: [{ workspaceId: null }], runtime: { runtimeId: 'claude', modelId: 'opus-5.5' } });
const runs = (...outcomes: BotRunOutcome[]) => outcomes.map((outcome, i) => ({ id: `${i}`, at: NOW + i * 86_400_000, outcome }));
const onSave = vi.fn<NonNullable<BotPageProps['onSave']>>();
const onEsc = vi.fn();
beforeEach(() => { onSave.mockReset().mockResolvedValue(undefined); onEsc.mockReset(); });

const props = (patch: Partial<BotPageProps> = {}): BotPageProps => ({
  bot: travel, bots: fixtureSnapshot().bots, places: [{ id: 'w-michi', name: 'michi', folders: ['frontend'] }], routines: [], made: [], onSave,
  onToggleRoutine: vi.fn(), onRunRoutine: vi.fn(), onOpenMade: vi.fn(), onArchive: vi.fn(), onClose: vi.fn(), ...patch,
});
const page = (patch?: Partial<BotPageProps>) => (
  <div onKeyDown={(event) => { if (event.key === 'Escape') onEsc(); }}><BotPage {...props(patch)} /></div>
);
const field = (name = 'Name') => screen.getByRole('textbox', { name }) as HTMLInputElement;
const type = (text: string, name?: string) => { act(() => field(name).focus()); fireEvent.change(field(name), { target: { value: text } }); };
const settle = () => act(async () => {});

describe('BotPage', () => {
  it('saves a field when it is left, and only what changed', async () => {
    render(page());
    type(' Trips ');
    expect(onSave).not.toHaveBeenCalled();
    act(() => field().blur());
    await settle();
    expect(onSave.mock.calls).toEqual([[{ name: 'Trips' }]]);
    expect(field().value).toBe('Trips');
    act(() => field().focus());
    act(() => field().blur());
    expect(onSave).toHaveBeenCalledTimes(1);
  });

  it('saves once on Enter; Shift+Enter is a new line, and a key of an input method is its own', async () => {
    render(page());
    const charter = 'What it looks after';
    type('Books trains.', charter);
    fireEvent.keyDown(field(charter), { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(field(charter), { key: 'Enter', isComposing: true });
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.keyDown(field(charter), { key: 'Enter' });
    await settle();
    expect(onSave.mock.calls).toEqual([[{ charter: 'Books trains.' }]]);
  });

  it('names what its memory is about and opens it; with nothing remembered there is no such row', () => {
    const onOpenMemory = vi.fn();
    const { rerender } = render(page({ remembers: ['Flights', 'Stays'], onOpenMemory }));
    expect(screen.getByText('Flights, Stays')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Memory' }));
    expect(onOpenMemory).toHaveBeenCalledTimes(1);
    rerender(page({ remembers: [], onOpenMemory }));
    expect(screen.queryByRole('button', { name: 'Memory' })).toBeNull();
  });

  it('puts the text back on Esc without saving; the next Esc is the page’s', async () => {
    render(page());
    type('Trips');
    fireEvent.keyDown(field(), { key: 'Escape' });
    await settle();
    expect(field().value).toBe('Travel');
    expect(onSave).not.toHaveBeenCalled();
    expect(onEsc).not.toHaveBeenCalled();
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(onEsc).toHaveBeenCalledTimes(1);
  });

  it('keeps the typed text and says why when a save fails, and tries again', async () => {
    onSave.mockRejectedValueOnce(new Error('Michi isn’t answering.'));
    render(page());
    type('Trips');
    act(() => field().blur());
    expect((await screen.findByRole('alert')).textContent).toBe('Michi isn’t answering.');
    expect(field().value).toBe('Trips');
    act(() => field().focus());
    act(() => field().blur());
    await settle();
    expect(onSave).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('refuses an empty or taken name without sending it', () => {
    render(page());
    type('builder');
    act(() => field().blur());
    expect(screen.getByRole('alert').textContent).toBe('There is already a Builder.');
    type('');
    act(() => field().blur());
    expect(screen.getByRole('alert').textContent).toBe('Give it a name.');
    expect(onSave).not.toHaveBeenCalled();
  });

  it('does not lose what is typed while a save is on its way', async () => {
    let done = () => {};
    onSave.mockImplementationOnce(() => new Promise<void>((resolve) => { done = resolve; }));
    render(page());
    type('Trips');
    act(() => field().blur());
    type('Trips and stays');
    await act(async () => done());
    expect(field().value).toBe('Trips and stays');
  });

  it('shows a picked face at once, and goes back when it did not save', async () => {
    let fail = (_: Error) => {};
    onSave.mockImplementationOnce(() => new Promise<void>((_, reject) => { fail = reject; }));
    render(page());
    fireEvent.click(screen.getByRole('button', { name: 'Change its face' }));
    const radio = (name: string) => screen.getByRole('radio', { name }) as HTMLInputElement;
    expect(radio('Face 1').checked).toBe(true);
    fireEvent.click(radio('Face 3'));
    expect(radio('Face 3').checked).toBe(true);
    await act(async () => fail(new Error('No.')));
    expect(radio('Face 1').checked).toBe(true);
    expect(screen.getByRole('alert').textContent).toBe('No.');
  });

  it('takes the stored value once the Bot moves on', async () => {
    const view = render(page());
    fireEvent.change(screen.getByRole('combobox', { name: 'Permissions' }), { target: { value: 'ask' } });
    await settle();
    expect(onSave).toHaveBeenCalledWith({ permissionTier: 'ask' });
    const mode = () => (screen.getByRole('combobox', { name: 'Permissions' }) as HTMLSelectElement).value;
    expect(mode()).toBe('ask');
    view.rerender(page({ bot: { ...travel, revision: 2, permissionTier: 'yolo' } }));
    expect(mode()).toBe('yolo');
  });

  it('moves along the runs with the arrows and says what each was', () => {
    render(page({ routines: [{ id: 'r', name: 'Fares', schedule: 'Every morning, 8:00', on: true, runs: runs('quiet', 'spoke', 'missed') }] }));
    expect(screen.getByText('2 runs, spoke once, missed once')).toBeTruthy();
    const cells = screen.getAllByRole('button', { name: /^Dec \d+: / });
    expect(cells.map((cell) => cell.tabIndex)).toEqual([-1, -1, 0]);
    act(() => cells[2].focus());
    fireEvent.keyDown(cells[2], { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(cells[1]);
    expect(screen.getByText('Dec 24: Spoke', { selector: '.bot-routine__line' })).toBeTruthy();
  });

  it('says why it was not archived', async () => {
    render(page({ onArchive: () => Promise.reject(new Error('Not now.')) }));
    fireEvent.click(screen.getByRole('button', { name: 'Archive Travel' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Not now.');
  });

  it('leaves Michi its name and its mark', () => {
    render(page({ bot: { ...travel, name: 'Michi', builtin: true } }));
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull();
    expect(screen.queryByRole('button', { name: /face|Archive/ })).toBeNull();
  });
});

it('says a Bot nobody put anywhere works in every project', () => {
  render(page({ bot: { ...travel, scope: [] } }));
  expect(screen.getByText('Every project')).toBeTruthy();
});

it('draws a routine’s runs oldest first, whatever card they are on', () => {
  const card = routineForCard({ jobId: 'r', name: 'Tests', schedule: 'Weekdays at 09:00', enabled: true, nextRunAt: null,
    runs: [{ at: 4, outcome: 'running' }, { at: 3, outcome: 'spoke' }, { at: 2, outcome: 'nothing' }, { at: 1, outcome: 'failed' }] });
  expect(card.runs.map((run) => run.outcome)).toEqual(['missed', 'quiet', 'spoke']);
  expect(card.running).toBe(true);
});

it('runsLine', () => {
  expect(runsLine([])).toBe('No runs yet');
  expect(runsLine(runs('quiet'))).toBe('1 run, nothing new');
  expect(runsLine(runs('spoke', 'recovered', 'spoke', 'spoke'))).toBe('4 runs, spoke 3 times');
});
