/** What a Bot made, on the window's data: its days, what a search finds, and whose it is. */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { BotMadePage } from 'michi-shared';
import { openWork, reloadWork, resetWorkStoreForTests } from '../../../../state/bots/workStore';
import { BotArtifactsView } from './BotArtifactsView';
import { NOW, fixtureSnapshot } from './workFixtures';

vi.mock('./MadeThumb', () => ({ MadeThumb: () => null, MadeShot: () => null }));

const DAY = 86_400_000;
const page = (id: string, title: string, file: string | null, days: number, over: Partial<BotMadePage> = {}): BotMadePage =>
  ({ id, botId: 'travel', workspaceId: 'w-michi', title, nodeId: 'n-x', file, updatedAt: NOW - days * DAY, ...over });
const MADE = [
  page('fares', 'Fare chart', 'fares.html', 0, { task: { id: 'home', title: 'Home for New Year' } }),
  page('huts', 'Huts', 'huts.csv', 1, { task: { id: 'norway', title: 'Norway, next summer' } }),
  page('notes', 'Release notes', null, 1, { botId: 'builder' }),
];
let release = () => {};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  resetWorkStoreForTests();
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ ...fixtureSnapshot(), made: MADE })));
});
afterEach(() => { release(); resetWorkStoreForTests(); vi.unstubAllGlobals(); vi.useRealTimers(); });

async function open(every = false) {
  release = openWork();
  await act(async () => { await reloadWork(); });
  render(<BotArtifactsView botId="travel" every={every} onEvery={() => {}} />);
}
const shown = () => screen.queryAllByRole('region').map((day) => [day.getAttribute('aria-label'), ...within(day).getAllByRole('button').map((row) => row.parentElement!.textContent)]);
const search = (value: string) => fireEvent.change(screen.getByRole('searchbox', { name: 'Search artifacts' }), { target: { value } });

it('groups a Bot’s own by day, each with what it is and the task it was made for', async () => {
  await open();
  expect(shown()).toEqual([['Today', 'Fare chartHTML · Home for New Year'], ['Yesterday', 'HutsCSV · Norway, next summer']]);
});

it('finds them by name, task and type, and says when there is none', async () => {
  await open();
  for (const [words, name] of [['fare', 'Fare chart'], ['norway', 'Huts'], [' CSV ', 'Huts']]) {
    search(words);
    expect(screen.getAllByRole('button', { name: /Fare chart|Huts/ }).map((row) => row.textContent), words).toEqual([name]);
  }
  search('nothing');
  expect(screen.getByText('No matches.')).toBeTruthy();
});

it('of every Bot, says whose each is', async () => {
  await open(true);
  expect(shown().flat()).toContain('Release notesPage · Builder');
});
