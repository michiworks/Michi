import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatNodeState, Project } from '../../state/chatTypes';
import { resetCompanionPanelForTests } from '../../state/companion/companionPanel';
import { resetCompanionStoreForTests } from '../../state/companion/companionStore';
import { NodeStatusIndex, selectWorkspaceTurnRunning, workspaceTurnRunningIn } from '../../state/nodeStatusIndex';
import { assistantInfo, companionItem, companionSnapshot } from '../../test/companionFixtures';
import { drawStatusFavicon, StatusFavicons, type FaviconMark, type FaviconMarkColors } from '../../lib/statusFavicon';
import { cssVarsFor, PALETTES } from './tokens';
import { CompanionTopbarButton } from './companion/CompanionTopbarButton';
import { BrowserTabStatus, browserTabState, browserTabTitle } from './BrowserTabStatus';

const mocks = vi.hoisted(() => ({
  electron: null as null | Record<string, unknown>,
  activeProject: null as unknown,
  runningIn: new Set<string>(),
  askedRunning: [] as Array<string | null | undefined>,
  favicons: new Map<string, unknown>(),
  load: vi.fn(async (_src: string): Promise<CanvasImageSource | null> => ({}) as CanvasImageSource),
  draw: vi.fn((_icon: CanvasImageSource, mark: string, colors: { waiting: string; running: string; halo: string }): string | null =>
    `data:image/png;${mark};${mark === 'waiting' ? colors.waiting : colors.running};${colors.halo}`),
}));
vi.mock('../../lib/electronBridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/electronBridge')>()),
  getElectron: () => mocks.electron,
}));
vi.mock('../../state/chatStore', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../state/chatStore')>()),
  useChatProjects: () => ({ activeProject: mocks.activeProject }),
}));
vi.mock('../../state/nodeStatusHooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../state/nodeStatusHooks')>()),
  useWorkspaceTurnRunning: (projectId: string | null | undefined) => {
    mocks.askedRunning.push(projectId);
    return !!projectId && mocks.runningIn.has(projectId);
  },
}));
vi.mock('../../lib/statusFavicon', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/statusFavicon')>();
  return {
    ...actual,
    statusFaviconsFor: (src: string) => {
      let favicons = mocks.favicons.get(src) as InstanceType<typeof actual.StatusFavicons> | undefined;
      if (!favicons) {
        favicons = new actual.StatusFavicons(src, mocks.load, mocks.draw);
        mocks.favicons.set(src, favicons);
      }
      return favicons;
    },
  };
});

const slate = cssVarsFor('slate', PALETTES.slate.accent);
const gruvbox = cssVarsFor('gruvbox', PALETTES.gruvbox.accent);
const ready = { status: 'ready' as const, info: assistantInfo() as never, error: null };
const PAGE_TITLE = 'Michi — every conversation is a tree';

function workspace(name: string, over: Partial<Project> = {}): Project {
  return { id: `ws-${name}`, name, ...over } as Project;
}

/** A Companion with `waiting` new Needs you items: the Topbar badge's count. */
function waitingFor(waiting: number): void {
  resetCompanionStoreForTests({
    assistant: ready,
    snapshot: companionSnapshot({ items: Array.from({ length: waiting }, (_, index) => companionItem(`i-${index}`)) }),
  });
}

function icon(): HTMLLinkElement {
  return document.querySelector<HTMLLinkElement>('link[rel="icon"]')!;
}

beforeEach(() => {
  mocks.electron = null;
  mocks.activeProject = workspace('Hackathon');
  mocks.runningIn.clear();
  mocks.askedRunning.length = 0;
  mocks.favicons.clear();
  mocks.load.mockClear();
  mocks.draw.mockClear();
  resetCompanionPanelForTests({ openedBefore: true });
  resetCompanionStoreForTests({ assistant: ready });
  document.head.innerHTML = '<link rel="icon" type="image/png" href="/favicon.png" />';
  document.title = PAGE_TITLE;
});

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

describe('browserTabTitle', () => {
  it.each([
    ['Hackathon', 0, 'Hackathon'],
    ['Hackathon', 1, '(1) Hackathon'],
    ['Michi-Remote', 2, '(2) Michi-Remote'],
    ['Hackathon', 12, '(12) Hackathon'],
    [null, 0, 'Michi'],
    ['   ', 0, 'Michi'],
    [undefined, 3, '(3) Michi'],
  ])('names %j with %i waiting as %j', (name, waiting, title) => {
    expect(browserTabTitle(name, waiting)).toBe(title);
  });
});

describe('browserTabState', () => {
  it('waits while anything waits, running or not; runs only when nothing waits', () => {
    expect(browserTabState(2, true)).toBe('waiting');
    expect(browserTabState(1, false)).toBe('waiting');
    expect(browserTabState(0, true)).toBe('running');
    expect(browserTabState(0, false)).toBe('idle');
  });
});

describe('BrowserTabStatus', () => {
  it('counts what the Topbar badge counts', () => {
    resetCompanionStoreForTests({ assistant: ready, snapshot: companionSnapshot({
      items: [companionItem('a'), companionItem('b'), companionItem('seen', { status: 'seen' })],
      counts: { needsYou: 3, newItems: 2, unreadMessages: 1 },
    }) });
    render(<><CompanionTopbarButton /><BrowserTabStatus tokens={slate} /></>);
    expect(screen.getByRole('button', { name: 'Michi, 3 new' })).toBeTruthy();
    expect(document.title).toBe('(3) Hackathon');
  });

  it('counts nothing while the Topbar button is hidden: no conversation, or the agent off', () => {
    resetCompanionStoreForTests({ snapshot: companionSnapshot({ items: [companionItem('a')] }) });
    const view = render(<BrowserTabStatus tokens={slate} />);
    expect(document.title).toBe('Hackathon');
    view.unmount();
    const settings = companionSnapshot().settings;
    resetCompanionStoreForTests({ assistant: ready, snapshot: companionSnapshot({ settings: { ...settings, paused: true }, items: [companionItem('a')] }) });
    render(<BrowserTabStatus tokens={slate} />);
    expect(document.title).toBe('Hackathon');
  });

  it('names the active workspace, and Michi with none or in the assistant’s own workspace', () => {
    const view = render(<BrowserTabStatus tokens={slate} />);
    expect(document.title).toBe('Hackathon');
    expect(mocks.askedRunning.at(-1)).toBe('ws-Hackathon');
    mocks.activeProject = null;
    view.rerender(<BrowserTabStatus tokens={{ ...slate }} />);
    expect(document.title).toBe('Michi');
    mocks.activeProject = workspace('Assistant', { system: 'assistant' } as Partial<Project>);
    view.rerender(<BrowserTabStatus tokens={slate} />);
    expect(document.title).toBe('Michi');
    expect(mocks.askedRunning.at(-1)).toBeUndefined();
  });

  it('marks the icon waiting over running, running alone, and plain when idle', async () => {
    mocks.runningIn.add('ws-Hackathon');
    waitingFor(2);
    const view = render(<BrowserTabStatus tokens={slate} />);
    expect(document.title).toBe('(2) Hackathon');
    await waitFor(() => expect(icon().getAttribute('href')).toBe(`data:image/png;waiting;${slate['--term-waiting']};${slate['--term-bg']}`));

    act(() => waitingFor(0));
    expect(document.title).toBe('Hackathon');
    await waitFor(() => expect(icon().getAttribute('href')).toBe(`data:image/png;running;${slate['--term-run']};${slate['--term-bg']}`));

    mocks.runningIn.clear();
    view.rerender(<BrowserTabStatus tokens={{ ...slate }} />);
    expect(icon().getAttribute('href')).toBe('/favicon.png');
  });

  it('draws each state once per palette, from the palette’s tokens', async () => {
    waitingFor(1);
    const view = render(<BrowserTabStatus tokens={slate} />);
    await waitFor(() => expect(icon().getAttribute('href')).toContain('waiting'));
    expect(document.title).toBe('(1) Hackathon');
    for (let round = 0; round < 3; round += 1) {
      act(() => waitingFor(0));
      expect(icon().getAttribute('href')).toBe('/favicon.png');
      act(() => waitingFor(round + 1));
      await waitFor(() => expect(icon().getAttribute('href')).toContain('waiting'));
    }
    expect(mocks.load).toHaveBeenCalledTimes(1);
    expect(mocks.load.mock.calls[0][0]).toBe(new URL('/favicon.png', document.baseURI).href);
    expect(mocks.draw).toHaveBeenCalledTimes(1);
    expect(mocks.draw.mock.calls[0].slice(1)).toEqual(['waiting', { waiting: slate['--term-waiting'], running: slate['--term-run'], halo: slate['--term-bg'] }]);

    view.rerender(<BrowserTabStatus tokens={gruvbox} />);
    await waitFor(() => expect(icon().getAttribute('href')).toBe(`data:image/png;waiting;${gruvbox['--term-waiting']};${gruvbox['--term-bg']}`));
    expect(mocks.draw).toHaveBeenCalledTimes(2);
  });

  it('puts back the title and icon it found when the shell goes', async () => {
    waitingFor(1);
    const view = render(<BrowserTabStatus tokens={slate} />);
    await waitFor(() => expect(icon().getAttribute('href')).toContain('waiting'));
    view.unmount();
    expect(document.title).toBe(PAGE_TITLE);
    expect(icon().getAttribute('href')).toBe('/favicon.png');
  });

  it('leaves a page preview’s title and icon alone', async () => {
    window.history.replaceState(null, '', '/?pagePreview=page-1&workspace=ws-1');
    document.title = 'Plan · Preview';
    waitingFor(2);
    render(<BrowserTabStatus tokens={slate} />);
    await Promise.resolve();
    expect(document.title).toBe('Plan · Preview');
    expect(icon().getAttribute('href')).toBe('/favicon.png');
    expect(mocks.load).not.toHaveBeenCalled();
  });

  it('leaves Electron’s window title and icon alone', async () => {
    mocks.electron = {};
    waitingFor(2);
    render(<BrowserTabStatus tokens={slate} />);
    await Promise.resolve();
    expect(document.title).toBe(PAGE_TITLE);
    expect(icon().getAttribute('href')).toBe('/favicon.png');
    expect(mocks.load).not.toHaveBeenCalled();
  });
});

describe('StatusFavicons', () => {
  const colors: FaviconMarkColors = { waiting: '#b07600', running: '#1a4d8f', halo: '#f3f4f6' };

  it('loads the icon once and draws each mark and palette once', async () => {
    const load = vi.fn(async () => ({}) as CanvasImageSource);
    const draw = vi.fn((_icon: CanvasImageSource, mark: FaviconMark, c: FaviconMarkColors) => `data:${mark}:${c.halo}`);
    const favicons = new StatusFavicons('/favicon.png', load, draw);
    expect(await favicons.href('waiting', colors)).toBe('data:waiting:#f3f4f6');
    expect(await favicons.href('waiting', { ...colors })).toBe('data:waiting:#f3f4f6');
    expect(await favicons.href('running', colors)).toBe('data:running:#f3f4f6');
    expect(await favicons.href('waiting', { ...colors, halo: '#282828' })).toBe('data:waiting:#282828');
    expect(load).toHaveBeenCalledTimes(1);
    expect(draw).toHaveBeenCalledTimes(3);
  });

  it('draws nothing when the icon does not load, and loads it again for the next mark', async () => {
    const load = vi.fn<(src: string) => Promise<CanvasImageSource | null>>().mockResolvedValueOnce(null).mockResolvedValue({} as CanvasImageSource);
    const draw = vi.fn(() => 'data:drawn');
    const favicons = new StatusFavicons('/favicon.png', load, draw);
    expect(await favicons.href('waiting', colors)).toBeNull();
    expect(await favicons.href('waiting', colors)).toBe('data:drawn');
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('puts the waiting dot at the top right and the running ring at the bottom right, each on a halo', () => {
    const calls: Array<[string, ...unknown[]]> = [];
    const context = {
      drawImage: () => {},
      beginPath: () => {},
      arc: (x: number, y: number, radius: number) => calls.push(['arc', x, y, radius]),
      fill() { calls.push(['fill', this.fillStyle]); },
      stroke() { calls.push(['stroke', this.strokeStyle, this.lineWidth]); },
      fillStyle: '', strokeStyle: '', lineWidth: 0,
    };
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
    const toDataURL = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AA');
    try {
      expect(drawStatusFavicon({} as CanvasImageSource, 'waiting', colors)).toBe('data:image/png;base64,AA');
      expect(calls).toEqual([['arc', 49, 15, 15], ['fill', '#f3f4f6'], ['arc', 49, 15, 11], ['fill', '#b07600']]);
      calls.length = 0;
      drawStatusFavicon({} as CanvasImageSource, 'running', colors);
      expect(calls).toEqual([['arc', 49, 49, 15], ['fill', '#f3f4f6'], ['arc', 49, 49, 8], ['stroke', '#1a4d8f', 6]]);
    } finally {
      getContext.mockRestore();
      toDataURL.mockRestore();
    }
  });
});

describe('the running mark’s turns', () => {
  function node(nodeId: string, over: Partial<ChatNodeState> = {}): ChatNodeState {
    return { nodeId, kind: 'chat', chatId: null, projectId: 'ws-a', messages: [], followUps: [], status: 'idle', ...over } as ChatNodeState;
  }

  it.each<[string, Record<string, ChatNodeState>, boolean]>([
    ['a turn still answering', { n1: node('n1', { status: 'streaming' }) }, true],
    ['an answer shown while its runtime cleans up', { n1: node('n1', { status: 'streaming', visibleResponseComplete: true }) }, false],
    ['a turn in another workspace', { n1: node('n1', { status: 'streaming', projectId: 'ws-b' }) }, false],
    ['a turn of a conversation in Trash', { n1: node('n1', { status: 'streaming', deletedAt: 5 }) }, false],
    ['idle conversations', { n1: node('n1'), n2: node('n2', { status: 'error' }) }, false],
  ])('%s', (_label, nodes, running) => {
    expect(selectWorkspaceTurnRunning(nodes, 'ws-a')).toBe(running);
    expect(workspaceTurnRunningIn(NodeStatusIndex.of(nodes), 'ws-a')).toBe(running);
  });
});
