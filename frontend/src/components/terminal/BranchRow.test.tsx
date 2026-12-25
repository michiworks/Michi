import React from 'react';
import { MotionConfig } from 'motion/react';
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
  /** What each node came from. */
  origin: {} as Record<string, string>,
  prefs: { showSidebarTimestamps: false },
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
    originJobId: store.origin[nodeId] ?? null,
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

function renderRow(nodeId: string, props: Partial<React.ComponentProps<typeof BranchRow>> = {}, reduced = false) {
  return render(
    <MotionConfig reducedMotion={reduced ? 'always' : 'never'}><div data-testid="tree">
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
    </div></MotionConfig>,
  );
}

const row = (nodeId: string) => document.querySelector(`[data-sidebar-row="${nodeId}"]`) as HTMLElement;
const rail = (nodeId: string) => row(nodeId).lastElementChild as HTMLElement;

describe('BranchRow face', () => {
  it("draws an agent's face before the chat it was opened as, and before no other", () => {
    store.origin = { agent: 'agent-run:run-1', scheduled: 'job-1' };
    renderRow('agent'); renderRow('scheduled'); renderRow('plain');
    const face = row('agent').querySelector('.bot-face');
    expect(face?.nextElementSibling?.className).toBe('sb-row-title');
    expect(row('scheduled').querySelector('.bot-face')).toBeNull();
    expect(row('plain').querySelector('.bot-face')).toBeNull();
  });
});

describe('BranchRow entrance', () => {
  it('omits the accent wash on a fresh row under reduced motion', () => {
    store.edges = [{ source: 'root', target: 'fresh', kind: 'branch', createdAt: Date.now() }];
    renderRow('fresh', {}, true);
    expect((row('fresh').firstElementChild as HTMLElement).style.background).not.toContain('color-mix');
  });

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

describe('BranchRow unread rail', () => {
  const unreadRail = (nodeId: string) => row(nodeId).querySelector('[data-rail]') as HTMLElement | null;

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

  it('paints the rail green on an unread branch, which also brightens to fg at the unread weight', () => {
    store.unread = new Set(['parent']);
    try {
      renderBranch(false);
      expect(unreadRail('parent')!.dataset.rail).toBe('unread');
      expect(row('parent').querySelector('.sb-unread-dot')).toBeNull();
      // Medium (owner 2026-12-23).
      expect(row('parent').style.fontWeight).toBe('500');
      expect(row('parent').style.color).toBe('var(--term-fg)');
    } finally {
      store.unread = new Set();
    }
  });

  it('marks hidden unread work beside the caret; expanded, the sub-branch carries its rail', () => {
    store.unread = new Set(['child']);
    try {
      const view = renderBranch(false);
      expect(unreadRail('parent')).toBeNull();
      expect(row('parent').style.fontWeight).toBe('400');
      expect(row('parent').querySelector('[data-inner-state="unread"]')).not.toBeNull();
      view.unmount();

      renderBranch(true);
      expect(unreadRail('parent')).toBeNull();
      expect(unreadRail('child')!.dataset.rail).toBe('unread');
    } finally {
      store.unread = new Set();
    }
  });

  it('puts the pin star after the title, where it takes no room in front of it', () => {
    store.unread = new Set(['parent']);
    store.pinned = new Set(['parent']);
    try {
      renderBranch(false);
      expect(row('parent').querySelector('.sb-unread-dot')).toBeNull();
      expect(rail('parent').dataset.rail).toBe('unread');
      const star = () => row('parent').querySelector('svg[aria-label="Pinned"]') as SVGElement;
      // The row's fill starts 4px in and the branch's title at 26: no gutter, so the star follows the title
      // and gives way to the hover ⋯ (a row with branches keeps that room, and its star).
      expect(row('parent').style.paddingLeft).toBe('22px');
      expect(star().style.position).toBe('');
      expect(star().previousElementSibling?.classList.contains('sb-row-title')).toBe(true);
      expect(star().classList.contains('sb-pin')).toBe(true);
      expect(star().hasAttribute('data-yields')).toBe(false);
    } finally {
      store.unread = new Set();
      store.pinned = new Set();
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
      expect(chip('parent')).toBeNull();
      expect(row('parent').querySelector('[data-inner-state="waiting"]')).not.toBeNull();
      expect(row('parent').querySelector('[data-rail]')).toBeNull();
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
    try {
      const { unmount } = renderRow('b1');
      expect(chip('b1')!.dataset.yields).toBe('true');
      unmount();
      renderRow('b1', { isFocused: () => true });
      expect(chip('b1')!.dataset.yields).toBeUndefined();
      expect(row('b1').style.paddingRight).toBe('calc(32px)');
    } finally {
      store.waiting.clear();
    }
  });

  it('leaves failure labels on their own branch rather than marking an unrelated parent', () => {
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
    expect(chip('parent')).toBeNull();
    rerender(
      <BranchRow
        node={tree} depth={1} expanded
        isFocused={() => false} isSelected={() => false} isExpanded={() => false}
        onToggle={vi.fn()} onSelect={vi.fn()} onContextMenu={vi.fn()}
        openState="none" getOpenState={() => 'none'}
      />,
    );
    // The failure stays on the failed branch; inner dots summarize actionable work and unread.
    expect(chip('parent')).toBeNull();
    expect(chip('kid')).toBeNull();
  });
});
