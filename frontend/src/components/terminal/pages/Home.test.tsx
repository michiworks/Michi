import { MotionGlobalConfig } from 'motion/react';
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { HomeCard, HomeCardsDto } from 'michi-shared';
import { HomeGreeting } from '../home/HomeGreeting';
import TerminalHome from './Home';
import { PrefsProvider } from '../../../state/prefs';
import { __resetHomeCardsCacheForTests } from '../../../state/homeCards/useHomeCards';
import { HomeRecommendationsRow } from './settings/HomeRecommendationsRow';
import type { ChatNodeState, Project } from '../../../state/chatTypes';
import { useZhCnDefaultLocale } from '../../../test/zhCnLocale';
import { resetCompanionStoreForTests } from '../../../state/companion/companionStore';
import { getCompanionPanelState, resetCompanionPanelForTests } from '../../../state/companion/companionPanel';
import { companionItem, companionSnapshot } from '../../../test/companionFixtures';

// What Home asks of its composer. The insertion itself is covered by
// ManageComposer.insert.test.tsx and Home.composerInsert.test.tsx.
const composer = vi.hoisted(() => ({ insert: vi.fn(), startMention: vi.fn() }));
vi.mock('../manage/ManageComposer', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  const FakeComposer = forwardRef(function FakeComposer(props: { toolbarLeftPrefix?: React.ReactNode }, ref) {
    useImperativeHandle(ref, () => composer);
    return <div data-testid="composer">{props.toolbarLeftPrefix}</div>;
  });
  return { default: FakeComposer };
});
vi.mock('../home/ChatHomeDocument', () => ({ default: ({ page }: { page: { title: string } }) => <section aria-label="Home content">{page.title}</section> }));
const chip = vi.hoisted(() => ({ props: vi.fn((_props: unknown) => null) }));
vi.mock('../HomeWorkspaceChip', () => ({ HomeWorkspaceChip: (props: unknown) => chip.props(props) }));

const api = vi.hoisted(() => ({ fetchHomeCards: vi.fn(), markHomeCardUsed: vi.fn() }));
vi.mock('../../../services/api/homeCards', async () => ({
  ...(await vi.importActual<object>('../../../services/api/homeCards')),
  fetchHomeCards: api.fetchHomeCards,
  markHomeCardUsed: api.markHomeCardUsed,
}));

function node(nodeId: string, extra: Partial<ChatNodeState> = {}): ChatNodeState {
  return { nodeId, chatId: null, projectId: 'p1', kind: 'chat', title: nodeId, messages: [], followUps: [], status: 'idle', ...extra } as ChatNodeState;
}

const store = vi.hoisted(() => ({
  projects: [] as Project[],
  nodes: {} as Record<string, ChatNodeState>,
  hydrated: true,
  selectProject: vi.fn(),
  activateTree: vi.fn(),
  revealNode: vi.fn(() => true),
  enterChatsWorkspace: vi.fn(async () => 'chats-default'),
}));
vi.mock('../../../state/chatStore', async () => ({
  ...(await vi.importActual<object>('../../../state/chatStore')),
  useChatStore: () => ({
    projects: store.projects,
    activeProject: store.projects[0] ?? null,
    activeProjectId: store.projects[0]?.id ?? null,
    hydrated: store.hydrated,
    selectProject: store.selectProject,
    activateTree: store.activateTree,
    revealNode: store.revealNode,
    focusedNodeId: null,
    enterChatsWorkspace: store.enterChatsWorkspace,
  }),
  useStructuralSelector: (selector: (n: Record<string, ChatNodeState>) => unknown) => selector(store.nodes),
}));

const withThreads: Project[] = [
  { id: 'p1', name: 'sample-project', createdAt: 0, activeTreeId: 't1', chatIds: ['a'], edges: [],
    trees: [{ id: 't1', rootNodeId: 'a', createdAt: 0, lastActiveAt: 10 }] },
  { id: 'p2', name: 'agent-desk', createdAt: 0, activeTreeId: null, chatIds: [], edges: [], trees: [] },
] as unknown as Project[];
const withoutThreads: Project[] = [
  { id: 'p1', name: 'sample-project', createdAt: 0, activeTreeId: null, chatIds: [], edges: [], trees: [] },
] as unknown as Project[];

function card(id: string, extra: Partial<HomeCard> = {}): HomeCard {
  return {
    id, kind: 'continue', label: '接着做 · sample-project', source: { workspaceId: 'p1' }, title: `Title ${id}`,
    reason: `Reason ${id}`, buttonText: '接着做', prompt: `Prompt ${id}`, workspaceId: 'p1', ...extra,
  };
}
const six = (prefix: string) => Array.from({ length: 6 }, (_, i) => card(`${prefix}${i}`));
function answer(extra: Partial<HomeCardsDto> = {}): HomeCardsDto {
  return {
    greeting: { text: '早上好。昨晚 3 条线有进展。', detail: 'Michi 0.9 还有 5 天发布。' },
    sets: [{ cards: six('a') }, { cards: six('b') }],
    generatedAt: 1, inputFingerprint: 'fp', ...extra,
  };
}

const inserted = () => composer.insert.mock.calls.map(([text]) => text);
const cardTitles = () => screen.queryAllByTestId('home-card').map((el) => el.querySelector('.home-card__title')!.textContent);
const nowTitles = () => screen.queryAllByTestId('home-now-row').map((el) => el.querySelector('.home-now__title')!.textContent);
/** A conversation that finished and has not been read: a row under "Since you left" in the default layout. */
const finishedUnread = (extra: Partial<ChatNodeState> = {}): Partial<ChatNodeState> =>
  ({ completionSeq: 2, seenCompletionSeq: 1, lastCompletedAt: Date.now() - 60_000, ...extra });
/** Cards the user chose through the agent (edit_home): the only stored cards Home still shows. */
const chosen = (extra: Partial<HomeCardsDto> = {}) => answer({ cardsCustomized: true, ...extra });
const greetingText = () => screen.getByRole('heading', { level: 1 }).textContent;

/** Runs `body` in a window as wide as a phone, which gets the phone layout (usePhoneLayout). */
async function onPhone(body: () => Promise<void>) {
  const width = window.innerWidth;
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
  try {
    await body();
  } finally {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
  }
}
/** Home is one design (owner 2026-12-23: the phone follows the desktop), so its cases run in both layouts. */
const LAYOUTS = ['desktop', 'phone'] as const;
const onLayout = (layout: (typeof LAYOUTS)[number], body: () => Promise<void>) => (layout === 'phone' ? onPhone(body) : body());

const submitted = vi.fn();
async function renderHome() {
  const view = render(<TerminalHome onSubmitted={submitted} />);
  await waitFor(() => expect(api.fetchHomeCards).toHaveBeenCalled());
  await act(async () => {});
  return view;
}

describe('TerminalHome', () => {
  beforeEach(() => {
    store.projects = withThreads;
    store.nodes = { a: node('a') };
    store.hydrated = true;
    store.selectProject.mockReset();
    store.activateTree.mockReset();
    store.enterChatsWorkspace.mockClear();
    resetCompanionStoreForTests();
    resetCompanionPanelForTests();
    chip.props.mockClear();
    submitted.mockReset();
    composer.insert.mockReset();
    composer.startMention.mockReset();
    api.fetchHomeCards.mockReset().mockResolvedValue(answer());
    api.markHomeCardUsed.mockReset().mockResolvedValue(undefined);
    __resetHomeCardsCacheForTests();
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('switches Home between default and Pages content from Settings and restores the saved choice', async () => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ homeRecommendations: true }));
    api.fetchHomeCards.mockResolvedValue(answer({ contentMode: 'page', contentPage: { id: 'home', title: 'My home layout' } as never }));
    const view = render(<PrefsProvider><HomeRecommendationsRow /><TerminalHome onSubmitted={submitted} /></PrefsProvider>);
    await screen.findByRole('region', { name: 'Home content' });
    const toggle = screen.getByRole('switch', { name: 'Pages recommendations on Home' });
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByRole('region', { name: 'Home content' })).toBeNull();
    expect(cardTitles()).toEqual([]);
    expect(screen.getByTestId('composer')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain('Another road diverged');
    await waitFor(() => expect(JSON.parse(localStorage.getItem('michi:v1:prefs')!).homeRecommendations).toBe(false));
    view.unmount();
    render(<PrefsProvider><HomeRecommendationsRow /><TerminalHome onSubmitted={submitted} /></PrefsProvider>);
    expect(screen.getByRole('switch', { name: 'Pages recommendations on Home' }).getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByRole('region', { name: 'Home content' })).toBeNull();
    fireEvent.click(screen.getByRole('switch', { name: 'Pages recommendations on Home' }));
    await screen.findByRole('region', { name: 'Home content' });
    localStorage.removeItem('michi:v1:prefs');
  });

  it('holds the greeting and cards places while Home loads, then fades its content in around the same composer', async () => {
    let resolve!: (value: HomeCardsDto) => void;
    api.fetchHomeCards.mockReturnValue(new Promise<HomeCardsDto>((done) => { resolve = done; }));
    await renderHome();
    const input = screen.getByTestId('composer');
    const home = document.querySelector('.home-page')!;
    expect(home.getAttribute('aria-busy')).toBe('true');
    expect(document.querySelector('.michi-home-eyebrow')).toBeNull();
    expect(document.querySelector('.home-greeting__skeleton')).not.toBeNull();
    expect(document.querySelectorAll('.home-card-skeleton')).toHaveLength(3);
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    await act(async () => resolve(answer({ greeting: null, contentMode: 'page', contentPage: { id: 'home', title: 'My home layout' } as never })));
    await screen.findByRole('region', { name: 'Home content' });
    expect(home.hasAttribute('aria-busy')).toBe(false);
    expect(home.hasAttribute('data-arriving')).toBe(true);
    expect(document.querySelector('.home-cards--skeleton')?.hasAttribute('data-leaving')).toBe(true);
    expect(document.querySelector('.home-greeting__skeleton')).toBeNull();
    expect(greetingText()).toMatch(/^Good (morning|afternoon|evening)$/);
    expect(screen.getByTestId('composer')).toBe(input);
    await waitFor(() => expect(home.hasAttribute('data-arriving')).toBe(false), { timeout: 2000 });
    expect(document.querySelector('.home-cards--skeleton')).toBeNull();
  });

  it('coming back to Home shows its last content at once, then the fresh read', async () => {
    api.fetchHomeCards.mockResolvedValue(answer({ greeting: null, contentMode: 'page', contentPage: { id: 'home', title: 'My home layout' } as never }));
    const first = await renderHome();
    await screen.findByRole('region', { name: 'Home content' });
    first.unmount();

    let resolve!: (value: HomeCardsDto) => void;
    api.fetchHomeCards.mockReturnValue(new Promise<HomeCardsDto>((done) => { resolve = done; }));
    const second = render(<TerminalHome onSubmitted={submitted} />);
    expect(screen.getByRole('region', { name: 'Home content' }).textContent).toBe('My home layout');
    expect(document.querySelector('.home-card-skeleton')).toBeNull();
    expect(document.querySelector('.home-page')?.hasAttribute('data-arriving')).toBe(false);
    await act(async () => resolve(answer({ greeting: null, contentMode: 'page', contentPage: { id: 'home', title: 'Renamed layout' } as never })));
    expect(screen.getByRole('region', { name: 'Home content' }).textContent).toBe('Renamed layout');
    second.unmount();

    // A failed read is not remembered: the next visit waits with the placeholders.
    api.fetchHomeCards.mockRejectedValue(new Error('offline'));
    (await renderHome()).unmount();
    api.fetchHomeCards.mockReturnValue(new Promise<HomeCardsDto>(() => {}));
    render(<TerminalHome onSubmitted={submitted} />);
    expect(document.querySelector('.home-page')?.getAttribute('aria-busy')).toBe('true');
    expect(screen.queryByRole('region', { name: 'Home content' })).toBeNull();
  });

  it('coming back to Home leaves out the chosen card clicked last time', async () => {
    api.fetchHomeCards.mockResolvedValue(chosen());
    const first = await renderHome();
    fireEvent.click(screen.getAllByTestId('home-card')[0]!);
    expect(cardTitles()[0]).toBe('Title a0');
    first.unmount();
    api.fetchHomeCards.mockReturnValue(new Promise<HomeCardsDto>(() => {}));
    render(<TerminalHome onSubmitted={submitted} />);
    expect(cardTitles()).toEqual(['Title a1', 'Title a2', 'Title a3', 'Title a4', 'Title a5']);
  });

  it.each(LAYOUTS)('shows no date line above the greeting on the %s (owner 2026-12-23)', async (layout) => {
    useZhCnDefaultLocale();
    await onLayout(layout, async () => {
      await renderHome();
      expect(document.querySelector('.michi-home-eyebrow')).toBeNull();
      expect(document.querySelector('.home-greeting')!.firstElementChild).toBe(screen.getByRole('heading', { level: 1 }));
    });
  });

  it('greets by the time of day and never shows what Pages upkeep wrote for Home before the unification (D13)', async () => {
    await renderHome();
    expect(greetingText()).toMatch(/^Good (morning|afternoon|evening)$/);
    expect(document.body.textContent).not.toContain('早上好。昨晚 3 条线有进展。');
    expect(cardTitles()).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Shuffle' })).toBeNull();
    expect(screen.getByTestId('composer')).toBeTruthy();
  });

  it('shows the greeting the user chose, or none when they hid it', async () => {
    api.fetchHomeCards.mockResolvedValue(answer({ greetingCustomized: true, greeting: { text: 'Ship 0.9 this week.', detail: null } }));
    const view = await renderHome();
    expect(greetingText()).toBe('Ship 0.9 this week.');
    view.unmount();
    api.fetchHomeCards.mockResolvedValue(answer({ greetingCustomized: true, greeting: null }));
    const hidden = await renderHome();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(document.querySelector('.home-greeting')!.childElementCount).toBe(0);
    hidden.unmount();
    // Nothing stands in for it on the phone either: no date line.
    await onPhone(async () => {
      await renderHome();
      expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
      expect(document.querySelector('.home-greeting')!.childElementCount).toBe(0);
    });
  });

  it('keeps the old hero and nothing under the composer while recommendations are off', async () => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ homeRecommendations: false }));
    // Something the default layout would list.
    store.nodes = { a: node('a', finishedUnread()) };
    try {
      render(<PrefsProvider><TerminalHome onSubmitted={submitted} /></PrefsProvider>);
      await act(async () => {});
      expect(greetingText()).toContain('Another road diverged');
      expect(nowTitles()).toEqual([]);
    } finally {
      localStorage.removeItem('michi:v1:prefs');
    }
  });

  it('a chosen card puts its prompt into the composer without sending, and is marked used', async () => {
    api.fetchHomeCards.mockResolvedValue(chosen());
    await renderHome();
    fireEvent.click(screen.getAllByTestId('home-card')[0]!);
    expect(inserted()).toEqual(['Prompt a0']);
    expect(submitted).not.toHaveBeenCalled();
    expect(api.markHomeCardUsed).toHaveBeenCalledWith('a0', expect.any(String));
    // It stays on screen until the next read.
    expect(cardTitles()[0]).toBe('Title a0');
  });

  it('a chosen card moves the composer to its workspace when that is one of the user\'s', async () => {
    api.fetchHomeCards.mockResolvedValue(chosen({ sets: [{ cards: [card('x', { workspaceId: 'p2' }), card('y', { workspaceId: 'gone' }), card('z', { workspaceId: null, kind: 'tip', prompt: '' })] }] }));
    await renderHome();
    const [toP2, toGone, tip] = screen.getAllByTestId('home-card');
    fireEvent.click(toP2!);
    expect(store.selectProject).toHaveBeenCalledWith('p2');
    fireEvent.click(toGone!);
    fireEvent.click(tip!);
    expect(store.selectProject).toHaveBeenCalledTimes(1);
    expect(inserted()).toEqual(['Prompt x', 'Prompt y', '']);
  });

  it('Shuffle shows the next chosen set without asking the backend, and comes back round', async () => {
    // Chosen cards take the place of the default layout's rows.
    store.nodes = { a: node('a', finishedUnread()) };
    api.fetchHomeCards.mockResolvedValue(chosen({ sets: [{ cards: six('a') }, { cards: six('b') }, { cards: [card('c0')] }] }));
    await renderHome();
    const shuffle = screen.getByRole('button', { name: 'Shuffle' });
    fireEvent.click(shuffle);
    expect(cardTitles()[0]).toBe('Title b0');
    fireEvent.click(shuffle);
    expect(cardTitles()).toEqual(['Title c0']);
    fireEvent.click(shuffle);
    expect(cardTitles()[0]).toBe('Title a0');
    expect(api.fetchHomeCards).toHaveBeenCalledTimes(1);
    expect(nowTitles()).toEqual([]);
  });

  it('sends Full summary in Pages to the Pages Home', async () => {
    api.fetchHomeCards.mockResolvedValue(chosen());
    await renderHome();
    const onNav = vi.fn();
    window.addEventListener('michi:nav-page', onNav);
    fireEvent.click(screen.getByRole('button', { name: /Full summary in Pages/ }));
    window.removeEventListener('michi:nav-page', onNav);
    expect((onNav.mock.calls[0]![0] as CustomEvent).detail).toEqual({ page: 'spaces' });
  });

  // Owner 2026-12-23 (mocks/michi-home, mocks/michi-phone): no work strip and no Jump back in cards, on the desktop or the phone.
  describe('the default layout under the composer: what waits, what finished unread and what still runs', () => {
    const recentProjects = (): Project[] => [
      { id: 'p1', name: 'Michi', createdAt: 0, activeTreeId: 't1', chatIds: ['a', 'a2', 'b', 'c', 'd'],
        edges: [{ id: 'e1', source: 'a', target: 'a2', kind: 'branch' }],
        trees: [
          { id: 't1', rootNodeId: 'a', createdAt: 0, lastActiveAt: 40 },
          { id: 't2', rootNodeId: 'b', createdAt: 0, lastActiveAt: 30 },
          { id: 't3', rootNodeId: 'c', createdAt: 0, lastActiveAt: 20 },
          { id: 't4', rootNodeId: 'd', createdAt: 0, lastActiveAt: 10 },
        ] },
    ] as unknown as Project[];
    const on = (extra: Parameters<typeof companionSnapshot>[0] = {}) => {
      const snapshot = companionSnapshot(extra);
      return { ...snapshot, settings: { ...snapshot.settings, paused: false, ...extra.settings } };
    };

    beforeEach(() => {
      store.projects = recentProjects();
      store.nodes = {
        a: node('a', { title: 'Fix pane focus', branchOverviewEntries: [{ at: 1, text: 'Found the focus bug.' }] }),
        a2: node('a2', { branchOverviewEntries: [{ at: 5, text: 'The branch fixed it after a reload.' }], completionSeq: 2, seenCompletionSeq: 1 }),
        b: node('b', { title: 'Draft the change', status: 'streaming' }),
        c: node('c', { title: 'Kiro flake' }),
        d: node('d', { title: 'Too old to show' }),
      };
    });

    const nowRows = () => screen.queryAllByTestId('home-now-row').map((row) => [
      row.querySelector('.home-now__title')!.textContent, row.querySelector('.home-now__result')?.textContent ?? null, row.hasAttribute('data-running'),
    ]);

    it.each(LAYOUTS)('on the %s lists what finished unread and what still runs as plain rows; one opens its conversation', async (layout) => {
      await onLayout(layout, async () => {
        store.nodes.a2 = { ...store.nodes.a2, title: 'Reload check', lastCompletedAt: Date.now() - 60_000 };
        resetCompanionStoreForTests({ availability: 'available', snapshot: on() });
        await renderHome();
        // No work strip and no cards; no "All quiet today" either.
        expect(screen.queryByRole('group', { name: 'Michi’s work' })).toBeNull();
        expect(screen.queryByRole('region', { name: 'Jump back in' })).toBeNull();
        expect(document.querySelector('.home-default')!.children).toHaveLength(1);
        // The unread branch, with the first sentence its agent wrote; the running thread, with no second line.
        // The read thread ("Kiro flake"), which a card once showed, is not listed.
        expect(within(screen.getByRole('region', { name: 'Since you left, 1' })).getByRole('heading').textContent).toBe('Since you left1');
        expect(nowRows()).toEqual([['Reload check', 'The branch fixed it after a reload.', false], ['Draft the change', null, true]]);
        expect(within(screen.getByRole('region', { name: 'Still going' })).getAllByTestId('home-now-row')).toHaveLength(1);
        // Nothing waits, so there is no "need you" line.
        expect(screen.queryByRole('button', { name: /needs? you/ })).toBeNull();
        const onNav = vi.fn();
        window.addEventListener('michi:nav-page', onNav);
        fireEvent.click(screen.getAllByTestId('home-now-row')[0]!);
        window.removeEventListener('michi:nav-page', onNav);
        expect(store.activateTree).toHaveBeenCalledWith('t1', 'p1');
        expect(store.revealNode).toHaveBeenCalledWith('a2', { workspaceId: 'p1' });
        expect((onNav.mock.calls[0]![0] as CustomEvent).detail).toEqual({ page: 'dashboard' });
      });
    });

    it.each(LAYOUTS)('on the %s says how many need you in one line that opens Today, only while Michi is on', async (layout) => {
      await onLayout(layout, async () => {
        const today = Date.now();
        // Today's own count of what waits: the two waiting items, not the finished ones and not the backend's buckets.
        const items = [
          companionItem('cr-1'),
          companionItem('wait-1', { source: 'michi', subtype: 'michi_waiting', changedAt: today }),
          companionItem('done-1', { source: 'michi', subtype: 'michi_done', bucket: 'update', changedAt: today }),
        ];
        resetCompanionStoreForTests({ availability: 'available', snapshot: on({ items }) });
        const view = await renderHome();
        const line = screen.getByRole('button', { name: '2 need you, open Today' });
        expect(line.textContent).toBe('2 need youOpen Today');
        fireEvent.click(line);
        expect(getCompanionPanelState()).toMatchObject({ open: true, tab: 'today' });
        view.unmount();
        const off = on({ items });
        resetCompanionStoreForTests({ availability: 'available', snapshot: { ...off, settings: { ...off.settings, paused: true } } });
        await renderHome();
        expect(screen.queryByRole('button', { name: /needs? you/ })).toBeNull();
      });
    });

    it.each(LAYOUTS)('on the %s puts nothing under the composer when nothing waits, nothing is unread and nothing runs', async (layout) => {
      await onLayout(layout, async () => {
        store.nodes.a2 = { ...store.nodes.a2, seenCompletionSeq: 2 };
        store.nodes.b = { ...store.nodes.b, status: 'idle' };
        resetCompanionStoreForTests({ availability: 'available', snapshot: on() });
        await renderHome();
        expect(document.querySelector('.home-now')).toBeNull();
        expect(document.querySelector('.home-default')?.childElementCount).toBe(0);
      });
    });

    it('greets with Michi\'s latest line while it is on and Today is as the line described it (Q08)', async () => {
      const headline = { text: 'Two reviews came back; the nightly passed.', at: Date.now() - 4 * 3_600_000, kind: 'heartbeat' as const };
      const before = companionItem('cr-1', { changedAt: headline.at - 60_000 });
      resetCompanionStoreForTests({ availability: 'available', snapshot: { ...on({ items: [before] }), headline } });
      const fresh = await renderHome();
      expect(greetingText()).toBe('Two reviews came back; the nightly passed.');
      fresh.unmount();
      resetCompanionStoreForTests({ availability: 'available', snapshot: { ...on({ items: [before, companionItem('cr-2', { changedAt: headline.at + 60_000 })] }), headline } });
      const stale = await renderHome();
      expect(greetingText()).toMatch(/^Good (morning|afternoon|evening)$/);
      stale.unmount();
      const off = on();
      resetCompanionStoreForTests({ availability: 'available', snapshot: { ...off, settings: { ...off.settings, paused: true }, headline } });
      await renderHome();
      expect(greetingText()).toMatch(/^Good (morning|afternoon|evening)$/);
    });

    it.each(LAYOUTS)('on the %s, without Michi (off, never turned on, no Companion) no line says what needs you; the greeting and the rows stay (Q47)', async (layout) => {
      await onLayout(layout, async () => {
        store.nodes.a2 = { ...store.nodes.a2, title: 'Reload check', lastCompletedAt: Date.now() - 60_000 };
        const snapshot = companionSnapshot({ items: [companionItem('cr-1')] });
        for (const state of [
          { availability: 'available' as const, snapshot: { ...snapshot, settings: { ...snapshot.settings, paused: true } } },
          { availability: 'unavailable' as const },
        ]) {
          resetCompanionStoreForTests(state);
          const view = await renderHome();
          expect(screen.queryByRole('button', { name: /need you/ })).toBeNull();
          expect(greetingText()).toMatch(/^Good (morning|afternoon|evening)$/);
          expect(nowTitles()).toEqual(['Reload check', 'Draft the change']);
          view.unmount();
        }
      });
    });
  });

  it('honors hidden recommendations instead of substituting onboarding cards', async () => {
    store.projects = withoutThreads;
    store.nodes = {};
    api.fetchHomeCards.mockResolvedValue(answer({ greeting: null, sets: [], cardsCustomized: true }));
    await renderHome();
    expect(screen.queryAllByTestId('home-card')).toHaveLength(0);
    expect(greetingText()).toMatch(/^Good (morning|afternoon|evening)$/);
    expect(screen.getByTestId('composer')).toBeTruthy();
  });

  it('a custom Page replaces the cards while keeping the composer', async () => {
    api.fetchHomeCards.mockResolvedValue(answer({ contentMode: 'page', contentPage: { id: 'home', title: 'My home layout' } as never }));
    await renderHome();
    expect(await screen.findByRole('region', { name: 'Home content' })).toBeTruthy();
    expect(cardTitles()).toEqual([]);
    expect(screen.getByTestId('composer')).toBeTruthy();
  });

  it('missing or hidden custom content never falls back to recommendations', async () => {
    api.fetchHomeCards.mockResolvedValue(answer({ contentMode: 'page', contentPage: null }));
    const view = await renderHome();
    expect(screen.getByRole('status').textContent).toContain('unavailable');
    expect(cardTitles()).toEqual([]);
    view.unmount();
    api.fetchHomeCards.mockResolvedValue(answer({ contentMode: 'hidden' }));
    await renderHome();
    expect(cardTitles()).toEqual([]);
    expect(screen.getByTestId('composer')).toBeTruthy();
  });

  it('gives a new user getting-started cards instead, whatever the backend holds', async () => {
    store.projects = withoutThreads;
    store.nodes = {};
    await renderHome();
    expect(cardTitles()).toEqual(['Start a conversation', 'Try branching', '@ a page', 'Open Pages']);
    expect(screen.queryByRole('button', { name: 'Shuffle' })).toBeNull();

    const [conversation, , mention, spaces] = screen.getAllByTestId('home-card');
    fireEvent.click(conversation!);
    expect(inserted()).toEqual(['Help me plan what to work on today.']);
    fireEvent.click(mention!);
    expect(composer.startMention).toHaveBeenCalledOnce();
    const onNav = vi.fn();
    window.addEventListener('michi:nav-page', onNav);
    fireEvent.click(spaces!);
    window.removeEventListener('michi:nav-page', onNav);
    expect((onNav.mock.calls[0]![0] as CustomEvent).detail).toEqual({ page: 'spaces' });
    expect(api.markHomeCardUsed).not.toHaveBeenCalled();
    expect(submitted).not.toHaveBeenCalled();
  });

  it('counts only listed threads: hidden helpers, the archive and Trash leave a user new', async () => {
    store.projects = [{
      id: 'p1', name: 'sample-project', createdAt: 0, activeTreeId: null, chatIds: ['helper', 'shelved', 'binned'], edges: [],
      trees: [
        { id: 'th', rootNodeId: 'helper', createdAt: 0, lastActiveAt: 3 },
        { id: 'ts', rootNodeId: 'shelved', createdAt: 0, lastActiveAt: 2, archivedAt: 4 },
        { id: 'tb', rootNodeId: 'binned', createdAt: 0, lastActiveAt: 1 },
      ],
    }] as unknown as Project[];
    store.nodes = { helper: node('helper', { pageId: 'pg-1' }), shelved: node('shelved'), binned: node('binned', { deletedAt: 5 }) };
    await renderHome();
    expect(cardTitles()).toEqual(['Start a conversation', 'Try branching', '@ a page', 'Open Pages']);
  });

  it('counts no Bot conversation: Bots’ threads alone leave a user new, and none is a row under the composer (owner 2026-12-18)', async () => {
    store.projects = [{
      id: 'p1', name: 'sample-project', createdAt: 0, activeTreeId: null, chatIds: ['main', 'session'], edges: [],
      trees: [
        { id: 'tm', rootNodeId: 'main', createdAt: 0, lastActiveAt: 3 },
        { id: 'ts', rootNodeId: 'session', createdAt: 0, lastActiveAt: 2 },
      ],
    }] as unknown as Project[];
    store.nodes = { main: node('main', finishedUnread({ botId: 'bot-builder' })), session: node('session', { botId: 'bot-builder', status: 'streaming' }) };
    await renderHome();
    expect(cardTitles()).toEqual(['Start a conversation', 'Try branching', '@ a page', 'Open Pages']);
    expect(nowTitles()).toEqual([]);
  });

  it('waits for the workspaces before deciding the user is new', async () => {
    store.projects = [];
    store.nodes = {};
    store.hydrated = false;
    api.fetchHomeCards.mockResolvedValue(answer({ sets: [] }));
    await renderHome();
    expect(screen.queryAllByTestId('home-card')).toHaveLength(0);
  });

  type ChipProps = { active: { id: string } | null; liveProjects: Array<{ id: string }>; onClear?: () => void };
  const lastChip = () => chip.props.mock.calls.at(-1)![0] as ChipProps;

  it('the workspace chip clears into the folder-less Chats workspace', async () => {
    await renderHome();
    expect(lastChip().active?.id).toBe('p1');
    lastChip().onClear!();
    expect(store.enterChatsWorkspace).toHaveBeenCalledTimes(1);
    expect(store.selectProject).not.toHaveBeenCalled();
  });

  it('shows the Chats workspace as no workspace, not as one to pick', async () => {
    const chats = { id: 'chats-default', name: 'Chats', createdAt: 0, activeTreeId: null, chatIds: [], edges: [], trees: [] };
    store.projects = [chats, ...withThreads] as unknown as Project[];
    await renderHome();
    expect(lastChip().active).toBeNull();
    expect(lastChip().liveProjects.map((p) => p.id)).toEqual(['p1', 'p2']);
  });

  it('lists the active workspace first, then the rest most recently used first', async () => {
    const recent = { id: 'p3', name: 'recent', createdAt: 0, activeTreeId: null, chatIds: ['r'], edges: [], trees: [{ id: 't3', rootNodeId: 'r', createdAt: 0, lastActiveAt: 20 }] };
    store.projects = [...withThreads, recent] as unknown as Project[];
    store.nodes = { a: node('a'), r: node('r') };
    await renderHome();
    expect(lastChip().liveProjects.map((p) => p.id)).toEqual(['p1', 'p3', 'p2']);
  });
});

it('cross-fades a changed greeting with the old words hidden from assistive technology', () => {
  MotionGlobalConfig.skipAnimations = false;
  const view = render(<HomeGreeting greeting={{ text: 'Morning', detail: null }} />);
  view.rerender(<HomeGreeting greeting={{ text: 'Two reviews', detail: null }} />);
  expect(screen.getByText('Morning').closest('[aria-hidden="true"]')).toBeTruthy();
});

afterEach(() => { MotionGlobalConfig.skipAnimations = true; });
