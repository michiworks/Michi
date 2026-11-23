/**
 * How the top bar keeps caption titles out from under its right cluster.
 * Each caption is a fill (its colour, focus recede and rule) and, in a layer
 * above, a title; only the titles' layer is masked (captionFade.ts). Nothing
 * in the bar is filtered or reads the page behind it, in any browser.
 */
import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import TerminalTopbar from './Topbar';
import { ChatNodeStoreContext } from '../../state/chatStore';
import type { ChatNodeState } from '../../state/chatTypes';
import { PrefsProvider } from '../../state/prefs';

vi.mock('../../hooks/usePhoneLayout', () => ({ usePhoneLayout: () => false }));
vi.mock('../../state/chatStore', async () => {
  const actual = await vi.importActual<typeof import('../../state/chatStore')>('../../state/chatStore');
  const project = {
    id: 'ws', name: 'WS', chatIds: ['a', 'b'], createdAt: 0, activeTreeId: 't1',
    trees: [{ id: 't1', rootNodeId: 'a', createdAt: 0 }], edges: [{ source: 'a', target: 'b', kind: 'branch' }],
  };
  const noop = () => {};
  return {
    ...actual,
    useChatProjects: () => ({ activeProject: project, projects: [project], focusedNodeId: 'a', canNavBack: false, canNavForward: false }),
    useChatPanes: () => ({ openPanes: ['a', 'b'], focusedPane: 'a', paneItems: {} }),
    useChatActions: () => ({ focusPane: noop, closePane: noop, reorderPane: noop, setPaneWidth: noop, navBack: noop, navForward: noop }),
  };
});
vi.mock('../../services/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/api')>();
  return { ...actual, checkVersion: vi.fn().mockResolvedValue({ updateAvailable: false }), triggerUpdate: vi.fn() };
});
vi.mock('../../lib/electronBridge', () => ({ getElectron: () => null }));

function chat(nodeId: string, title: string): ChatNodeState {
  return { nodeId, kind: 'chat', chatId: null, projectId: 'ws', title, messages: [], followUps: [], status: 'idle' } as ChatNodeState;
}

function mount(page: 'dashboard' | 'map' = 'dashboard') {
  const nodes: Record<string, ChatNodeState> = { a: chat('a', 'Fix login'), b: chat('b', 'Review the fix') };
  const store = {
    getNode: (id: string) => nodes[id],
    getNodes: () => nodes,
    subscribeNode: () => () => {},
    subscribe: () => () => {},
    getStructureVersion: () => 0,
    subscribeStructure: () => () => {},
  };
  const { container } = render(
    <PrefsProvider>
      <ChatNodeStoreContext.Provider value={store}>
        <TerminalTopbar page={page} onNav={() => {}} sidebarCollapsed={false} onToggleSidebar={() => {}}
          navigation={{ canBack: false, canForward: false, onBack: () => {}, onForward: () => {} }} />
      </ChatNodeStoreContext.Provider>
    </PrefsProvider>,
  );
  const viewport = container.querySelector<HTMLElement>('.terminal-topbar-main')!;
  return {
    container,
    viewport,
    fills: viewport.querySelector<HTMLElement>('[data-pane-caption-fills]'),
    layer: viewport.querySelector<HTMLElement>('[data-caption-titles]'),
    titles: viewport.querySelector<HTMLElement>('[data-pane-captions]'),
  };
}

/** Every inline filter or backdrop filter in the bar. */
function filters(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll<HTMLElement>('*')).flatMap(element => [
    element.style.filter, element.style.backdropFilter, element.style.getPropertyValue('-webkit-backdrop-filter'),
  ]).filter(Boolean);
}

describe('Topbar caption titles and fills', () => {
  it('lays each caption\'s fill beneath its title, in two strips on the same tracks', () => {
    const { fills, layer, titles } = mount();
    expect(fills).not.toBeNull();
    expect(layer!.contains(titles)).toBe(true);
    // Both lie in one box, so the two strips are laid out at the same width.
    expect(fills!.parentElement).toBe(layer!.parentElement);
    expect(fills!.parentElement!.style.position).toBe('relative');
    expect([fills!.style.position, fills!.style.inset]).toEqual(['absolute', '0']);
    // The fills come first, so the titles' layer paints over them, and they
    // isolate, so a cell raised by a zoom or an exit stays beneath it.
    expect(fills!.compareDocumentPosition(layer!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(fills!.style.isolation).toBe('isolate');
    expect(fills!.style.gridTemplateColumns).toBe(titles!.style.gridTemplateColumns);
    expect(fills!.getAttribute('aria-hidden')).toBe('true');
    expect(fills!.style.pointerEvents).toBe('none');

    const fill = (id: string) => fills!.querySelector<HTMLElement>(`[data-pane-caption-fill="${id}"]`)!;
    const title = (id: string) => titles!.querySelector<HTMLElement>(`[data-pane-caption-id="${id}"]`)!;
    expect(Array.from(fills!.children).map(cell => (cell as HTMLElement).dataset.paneCaptionFill)).toEqual(['a', 'b']);
    expect(Array.from(titles!.children).map(cell => (cell as HTMLElement).dataset.paneCaptionId)).toEqual(['a', 'b']);
    // The fill holds no title; the title cell holds no fill.
    expect(fill('b').textContent).toBe('');
    expect(title('b').textContent).toContain('Review the fix');
    expect(title('b').style.background).toBe('');
    expect(fill('b').style.background).not.toBe('');
    // The unfocused pane's fill sinks; nothing on its title does.
    expect(fill('a').style.getPropertyValue('--caption-recede')).toBe('0');
    expect(Number(fill('b').style.getPropertyValue('--caption-recede'))).toBeGreaterThan(0);
    expect(title('b').style.getPropertyValue('--caption-recede')).toBe('');
  });

  it('masks only the titles\' layer, and filters nothing', () => {
    // jsdom lays nothing out: put the cluster over the end of the captions.
    const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: HTMLElement) {
      const [left, width] = this.hasAttribute('data-caption-titles') ? [300, 1140] : [1322, 118];
      return { left, width, height: 44, top: 0, right: left + width, bottom: 44, x: left, y: 0, toJSON: () => ({}) };
    });
    const { container, layer, fills } = mount();
    measure.mockRestore();
    expect(layer!.hasAttribute('data-caption-fade')).toBe(true);
    expect(fills!.hasAttribute('data-caption-fade')).toBe(false);
    expect(filters(container)).toEqual([]);
    expect(container.querySelector('filter')).toBeNull();
  });

  it('has neither strip where no caption cells show', () => {
    const { container, fills, layer, titles } = mount('map');
    expect([fills, layer, titles]).toEqual([null, null, null]);
    expect(filters(container)).toEqual([]);
  });
});
