import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import BranchRow from './BranchRow';
import { receiveServerAttentionFrame, resetServerAttentionStore } from '../../services/serverAttentionStore';
import type { ChatNodeState, ProjectEdge } from '../../state/chatTypes';

const store = vi.hoisted(() => ({
  edges: [] as ProjectEdge[],
  loaded: true,
  /** Nodes whose reply landed after their last view. */
  unread: new Set<string>(),
  /** Nodes whose turn waits on the user, and nodes whose last turn failed. */
  waiting: new Set<string>(),
  failed: new Set<string>(),
  pinned: new Set<string>(),
  prefs: { sidebarRowStyle: 'classic', showSidebarTimestamps: false },
}));

function nodeState(nodeId: string): ChatNodeState {
  return {
    nodeId, kind: 'chat', chatId: null, projectId: 'p1', title: `Branch ${nodeId}`,
    messages: [], followUps: [], status: 'idle',
    ...(store.unread.has(nodeId) ? { lastAssistantAt: 5, viewedAt: 1 } : {}),
    ...(store.waiting.has(nodeId)
      ? { status: 'streaming', pendingPermission: { requestId: 'q1', title: 'Run rg', options: [] } }
      : {}),
    ...(store.failed.has(nodeId)
      ? { status: 'error', error: 'Agent exited', errorCompletedAt: Date.now() - 1000, viewedAt: 10 }
      : {}),
    ...(store.pinned.has(nodeId) ? { pinnedAt: 1 } : {}),
  } as ChatNodeState;
}

vi.mock('../../state/prefs', () => ({
  usePrefs: () => ({ prefs: store.prefs }),
}));

vi.mock('../../state/chatStore', () => ({
  useChatProjects: () => ({ focusedNodeId: null, projects: [{ id: 'p0', edges: [] }, { id: 'p1', edges: store.edges }] }),
  // Every node, once loaded.
  useStructuralSelector: <T,>(selector: (nodes: Record<string, ChatNodeState>) => T): T =>
    selector(new Proxy({}, {
      get: (_, nodeId) => (store.loaded && typeof nodeId === 'string' ? nodeState(nodeId) : undefined),
    })),
}));

function renderRow(nodeId: string, props: Partial<React.ComponentProps<typeof BranchRow>> = {}) {
  return render(
    <div data-testid="tree">
      <BranchRow
        node={{ nodeId, depth: 1, children: [] }}
        depth={1}
        expanded={false}
        isFocused={() => false}
        isSelected={() => false}
        isExpanded={() => false}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
        onContextMenu={vi.fn()}
        openState="streaming"
        getOpenState={() => 'none'}
        {...props}
      />
    </div>,
  );
}

const row = (nodeId: string) => document.querySelector(`[data-sidebar-row="${nodeId}"]`) as HTMLElement;
const rail = (nodeId: string) => row(nodeId).lastElementChild as HTMLElement;

describe('BranchRow entrance', () => {
  it('grows a row a branch just added: height, accent wash and its rail drawing down', async () => {
    store.edges = [{ source: 'root', target: 'fresh', kind: 'branch', createdAt: Date.now() }];
    renderRow('fresh');
    const shell = row('fresh').parentElement as HTMLElement;
    expect(shell.dataset.testid).toBeUndefined();
    expect(shell.style.height).toBe('0px');
    // Only the vertical axis clips, so the full-bleed row fill stays visible.
    expect(shell.style.overflowY).toBe('clip');
    expect(rail('fresh').style.transform).toContain('scaleY(0)');
    const wash = row('fresh').firstElementChild as HTMLElement;
    expect(wash.style.background).toContain('color-mix');

    await waitFor(() => expect(shell.style.overflowY).toBe(''));
    expect(shell.style.height).toBe('auto');
    await waitFor(() => expect(row('fresh').firstElementChild).not.toBe(wash));
  });

  it('finds a fresh edge before the node has loaded, and judges freshness when each row mounts', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      store.edges = [{ source: 'root', target: 'early', kind: 'branch', createdAt: Date.now() }];
      store.loaded = false;
      const first = renderRow('early');
      expect(row('early').parentElement?.style.height).toBe('0px');
      first.unmount();
      // The same edges array, a second later: its births are cached, but the
      // row now mounts settled.
      vi.setSystemTime(Date.now() + 1500);
      renderRow('early');
      expect(row('early').parentElement?.dataset.testid).toBe('tree');
    } finally {
      store.loaded = true;
      vi.useRealTimers();
    }
  });

  it('renders a hydrated row settled, with no wrapper, wash or drawing rail', () => {
    store.edges = [{ source: 'root', target: 'old', kind: 'branch', createdAt: Date.now() - 60_000 }];
    renderRow('old');
    expect(row('old').parentElement?.dataset.testid).toBe('tree');
    expect(row('old').querySelector('[aria-hidden][style*="color-mix"]')).toBeNull();
    expect(rail('old').style.transform).not.toContain('scaleY(0)');
  });
});

describe('BranchRow unread dot', () => {
  const dot = (nodeId: string) => row(nodeId).querySelector('.sb-unread-dot') as HTMLElement;

  function renderBranch(expanded: boolean) {
    store.edges = [];
    return render(
      <BranchRow
        node={{ nodeId: 'parent', depth: 1, children: [{ nodeId: 'child', depth: 2, children: [] }] }}
        depth={1}
        expanded={expanded}
        isFocused={() => false}
        isSelected={() => false}
        isExpanded={() => false}
        onToggle={vi.fn()}
        onSelect={vi.fn()}
        onContextMenu={vi.fn()}
        openState="none"
        getOpenState={() => 'none'}
      />,
    );
  }

  it('is solid on an unread branch, which also brightens to fg at the unread weight', () => {
    store.unread = new Set(['parent']);
    try {
      renderBranch(false);
      expect(dot('parent').dataset.unread).toBe('self');
      expect(row('parent').style.fontWeight).toBe('520');
      expect(row('parent').style.color).toBe('var(--term-fg)');
    } finally {
      store.unread = new Set();
    }
  });

  it('rings a collapsed branch hiding an unread sub-branch; expanded, the sub-branch carries it', () => {
    store.unread = new Set(['child']);
    try {
      const view = renderBranch(false);
      expect(dot('parent').dataset.unread).toBe('within');
      expect(row('parent').style.fontWeight).toBe('450');
      view.unmount();

      renderBranch(true);
      expect(dot('parent').dataset.unread).toBe('none');
      expect(dot('child').dataset.unread).toBe('self');
    } finally {
      store.unread = new Set();
    }
  });

  it('in card rows, leaves the gutter to the pin star and paints the rail green instead', () => {
    store.unread = new Set(['parent']);
    store.pinned = new Set(['parent']);
    store.prefs = { ...store.prefs, sidebarRowStyle: 'square-full' };
    try {
      renderBranch(false);
      expect(row('parent').querySelector('.sb-unread-dot')).toBeNull();
      expect(rail('parent').dataset.rail).toBe('unread');
      const star = row('parent').querySelector('svg[aria-label="pinned"]') as SVGElement;
      expect(star.style.position).toBe('absolute');
      // 12px left of the title, which the row's 24px padding puts at 24px.
      expect(row('parent').style.paddingLeft).toBe('24px');
      expect(star.style.left).toBe('calc(12px)');
    } finally {
      store.unread = new Set();
      store.pinned = new Set();
      store.prefs = { ...store.prefs, sidebarRowStyle: 'classic' };
    }
  });
});

describe('BranchRow rename', () => {
  it.each([{ isComposing: true }, { keyCode: 229 }])('leaves Enter and Esc that end an IME composition to it (%o)', (ime) => {
    const onRenameNode = vi.fn();
    const onRenameEnd = vi.fn();
    renderRow('b1', { renamingNodeId: 'b1', onRenameNode, onRenameEnd });
    const input = screen.getByRole('textbox');
    fireEvent.change(input, { target: { value: '分支方案' } });
    fireEvent.keyDown(input, { key: 'Enter', ...ime });
    fireEvent.keyDown(input, { key: 'Escape', ...ime });
    expect(onRenameNode).not.toHaveBeenCalled();
    expect(onRenameEnd).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onRenameNode).toHaveBeenCalledWith('b1', '分支方案');
    expect(onRenameEnd).toHaveBeenCalledOnce();
  });
});

describe('BranchRow state chips (R2)', () => {
  const chip = (nodeId: string) => row(nodeId).querySelector('.sb-attn') as HTMLElement | null;

  afterEach(() => {
    store.waiting.clear();
    store.failed.clear();
  });

  it('says a waiting branch needs you, and holds its rail still in the waiting hue', () => {
    store.waiting.add('b1');
    renderRow('b1');
    expect(chip('b1')!.textContent).toBe('Needs you');
    expect(row('b1').getAttribute('aria-label')).toBe('Branch b1, needs you');
    const bar = rail('b1');
    expect(bar.dataset.rail).toBe('waiting');
    expect(bar.style.background).toBe('var(--term-waiting)');
    expect(bar.style.boxShadow).toBe('');
  });

  it('says a branch whose reply\'s card waits needs you, from the question its backend holds open; folded, its parent says it', () => {
    const card = (nodeId: string) => JSON.stringify({
      id: `attn-${nodeId}`, key: `node:${nodeId}`, kind: 'needs_input', reason: 'question', title: 'Agent needs your input', body: 'Trip',
      target: { type: 'node', nodeId, workspaceId: 'p1' }, createdAt: 1, claimedByWindowId: null, claimedAt: null,
    });
    try {
      // No turn runs: no request of a running turn says it.
      renderRow('b1', { openState: 'none' });
      render(
        <BranchRow
          node={{ nodeId: 'parent', depth: 1, children: [{ nodeId: 'kid', depth: 2, children: [] }] }} depth={1} expanded={false}
          isFocused={() => false} isSelected={() => false} isExpanded={() => false}
          onToggle={vi.fn()} onSelect={vi.fn()} onContextMenu={vi.fn()}
          openState="none" getOpenState={() => 'none'}
        />,
      );
      expect(chip('b1')).toBeNull();
      expect(chip('parent')).toBeNull();
      act(() => receiveServerAttentionFrame('local', 'attention_notification', card('b1')));
      act(() => receiveServerAttentionFrame('local', 'attention_notification', card('kid')));
      expect(chip('b1')!.textContent).toBe('Needs you');
      expect(row('b1').getAttribute('aria-label')).toBe('Branch b1, needs you');
      expect(rail('b1').dataset.rail).toBe('waiting');
      expect(chip('parent')!.textContent).toBe('Needs you');
      expect(rail('parent').dataset.rail).toBe('waiting');
    } finally {
      resetServerAttentionStore();
    }
  });

  it('says a failed branch, in danger words', () => {
    store.failed.add('b1');
    renderRow('b1', { openState: 'none' });
    expect(chip('b1')!.textContent).toBe('Failed');
    expect(chip('b1')!.style.getPropertyValue('--sb-attn-fg')).toBe('var(--term-danger-text)');
    expect(row('b1').querySelector('[data-rail]')).toBeNull();
  });

  it('gives way to the hover ⋯ at a card row\'s end, except on the current row, which keeps its room', () => {
    store.waiting.add('b1');
    store.prefs = { ...store.prefs, sidebarRowStyle: 'square-full' };
    try {
      const { unmount } = renderRow('b1');
      expect(chip('b1')!.dataset.yields).toBe('true');
      unmount();
      renderRow('b1', { isFocused: () => true });
      expect(chip('b1')!.dataset.yields).toBeUndefined();
      expect(row('b1').style.paddingRight).toBe('calc(32px)');
    } finally {
      store.prefs = { ...store.prefs, sidebarRowStyle: 'classic' };
    }
  });

  it('carries a hidden sub-branch\'s state while collapsed, and hands it down when expanded', () => {
    store.failed.add('deep');
    const tree = { nodeId: 'parent', depth: 1, children: [{ nodeId: 'kid', depth: 2, children: [{ nodeId: 'deep', depth: 3, children: [] }] }] };
    const { rerender } = render(
      <BranchRow
        node={tree} depth={1} expanded={false}
        isFocused={() => false} isSelected={() => false} isExpanded={() => false}
        onToggle={vi.fn()} onSelect={vi.fn()} onContextMenu={vi.fn()}
        openState="none" getOpenState={() => 'none'}
      />,
    );
    expect(chip('parent')!.textContent).toBe('Failed');
    rerender(
      <BranchRow
        node={tree} depth={1} expanded
        isFocused={() => false} isSelected={() => false} isExpanded={() => false}
        onToggle={vi.fn()} onSelect={vi.fn()} onContextMenu={vi.fn()}
        openState="none" getOpenState={() => 'none'}
      />,
    );
    // One level down: the parent hands the mark to the collapsed row that still hides it.
    expect(chip('parent')).toBeNull();
    expect(chip('kid')!.textContent).toBe('Failed');
  });
});
