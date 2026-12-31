import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import type { PagePaneItem } from '../../../../state/paneItems';
import type { PageHead } from '../../spaces/PagePane';
import { subscribePageChanges } from '../../../../state/pages/pageEvents';
import { fixtureSnapshot } from './workFixtures';

vi.mock('../../spaces/PagePane', () => ({ default: ({ item, head }: { item: PagePaneItem; head: (page: PageHead) => ReactNode }) => (
  <>{head({ title: item.title, under: null })}<div data-testid="page">{item.workspaceId}/{item.pageId}</div></>
) }));

import { receiveBotsChangedFrame } from '../../../../state/bots/botsChangedFeed';
import { dispatchBotRoute, getBotRoute } from '../../../../state/bots/botRoute';
import { openWork, reloadWork, resetWorkStoreForTests } from '../../../../state/bots/workStore';
import { BotMadeView } from './BotMadeView';

const PLAN = { id: 'plan', botId: 'travel', workspaceId: 'w1', title: 'Norway plan', updatedAt: 1 };
let stops: Array<() => void> = [];

beforeEach(() => {
  resetWorkStoreForTests();
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ ...fixtureSnapshot(), made: [PLAN] })));
  stops = [openWork()];
});
afterEach(() => { stops.forEach((stop) => stop()); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('BotMadeView', () => {
  it('shows the page a Bot made under its name, with Close and, over another page, Back', async () => {
    await act(async () => { await reloadWork(); });
    const onClose = vi.fn(), onBack = vi.fn();
    const view = render(<BotMadeView pageId="plan" onClose={onClose} />);
    expect(screen.getByRole('heading', { name: 'Norway plan' })).toBeTruthy();
    expect((await screen.findByTestId('page')).textContent).toBe('w1/plan');
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull();
    view.rerender(<BotMadeView pageId="plan" onClose={onClose} onBack={onBack} />);
    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect([onBack, onClose].map((call) => call.mock.calls.length)).toEqual([1, 1]);
  });

  it('says which task it was made for, and opens that task over it', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ ...fixtureSnapshot(), made: [{ ...PLAN, task: { id: 'old', title: 'Norway' } }] })));
    dispatchBotRoute({ type: 'made', pageId: 'plan', botId: 'travel' });
    await act(async () => { await reloadWork(); });
    render(<BotMadeView pageId="plan" onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Made for Norway' }));
    expect(getBotRoute().side).toEqual([{ kind: 'made', pageId: 'plan' }, { kind: 'task', taskId: 'old', stepId: null }]);
  });

  it('opened from its task’s page, steps to the others the task made and not beyond them', async () => {
    const made = ['plan', 'huts', 'fares'].map((id) => ({ ...PLAN, id, title: id, nodeId: 'n-norway', task: { id: 'norway', title: 'Norway' } }));
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ ...fixtureSnapshot(), made: [...made, { ...PLAN, id: 'other', nodeId: 'n-home' }] })));
    dispatchBotRoute({ type: 'task', taskId: 'norway', botId: 'travel' });
    dispatchBotRoute({ type: 'over', page: { kind: 'made', pageId: 'huts' } });
    await act(async () => { await reloadWork(); });
    render(<BotMadeView pageId="huts" taskId="norway" onClose={() => {}} />);
    expect(await screen.findByText('2 / 3')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Made for/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(getBotRoute().side.at(-1)).toEqual({ kind: 'made', pageId: 'fares' });
    cleanup();
    render(<BotMadeView pageId="fares" taskId="norway" onClose={() => {}} />);
    expect(document.activeElement).toBe(await screen.findByRole('button', { name: 'Next' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(getBotRoute().side.at(-1)).toEqual({ kind: 'made', pageId: 'fares' });
  });

  it('has the page read again as Bots work, once for a burst of actions, and not after it is closed', async () => {
    await act(async () => { await reloadWork(); });
    const heard = vi.fn();
    stops.push(subscribePageChanges({ backendConnectionId: 'local', workspaceId: 'w1' }, heard));
    const view = render(<BotMadeView pageId="plan" onClose={() => {}} />);
    vi.useFakeTimers();
    const works = () => receiveBotsChangedFrame('local', JSON.stringify({ change: 'work', botId: '', workspaceId: '', at: 1 }));
    works(); works(); works();
    expect(heard).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(heard).toHaveBeenCalledTimes(1);
    works();
    view.unmount();
    vi.advanceTimersByTime(5_000);
    expect(heard).toHaveBeenCalledTimes(1);
  });
});
