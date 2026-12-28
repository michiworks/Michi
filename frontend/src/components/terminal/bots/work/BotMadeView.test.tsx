import { act, fireEvent, render, screen } from '@testing-library/react';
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
