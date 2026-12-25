import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SidebarBranchGroup } from './SidebarBranchGroup';
import type { ChatNodeState } from '../../../state/chatTypes';
import { navPageEvent } from '../../../state/appEvents';

const store = vi.hoisted(() => ({ nodes: {} as Record<string, ChatNodeState> }));
vi.mock('../../../state/chatStore', () => ({
  useStructuralSelector: (select: (nodes: Record<string, ChatNodeState>) => unknown) => select(store.nodes),
}));
vi.mock('../../../state/attention/waitingNodes', () => ({
  useWaitingOnYouNodeIds: () => new Set(),
}));
vi.mock('../BranchRow', () => ({
  default: ({ node, openState }: { node: { nodeId: string }; openState: string }) =>
    <div data-testid={`branch-${node.nodeId}`} data-state={openState}>{node.nodeId}</div>,
}));

function setup(extra: Partial<React.ComponentProps<typeof SidebarBranchGroup>> = {}) {
  const children = ['a', 'b', 'c', 'd', 'e', 'f'].map((nodeId) => ({ nodeId, depth: 1, children: [] }));
  store.nodes = Object.fromEntries(children.map(({ nodeId }) => [nodeId, {
    nodeId, kind: 'chat', title: nodeId, projectId: 'p', chatId: null, messages: [], followUps: [], status: 'idle',
  }]));
  store.nodes.b.status = 'streaming';
  const props: React.ComponentProps<typeof SidebarBranchGroup> = {
    children, focusedNodeId: null, onOpenTree: vi.fn(),
    isExpanded: () => false, isFocused: () => false, isSelected: () => false,
    onToggle: vi.fn(), onSelect: vi.fn(), onContextMenu: vi.fn(),
    getOpenState: (id) => store.nodes[id]?.status === 'streaming' ? 'streaming' : 'none',
    ...extra,
  };
  return { ...render(<SidebarBranchGroup {...props} />), props };
}

describe('SidebarBranchGroup', () => {
  it('caps the ordered rows, keeps each rail state, and expands the rest inline', () => {
    setup();
    expect(screen.getAllByTestId(/^branch-/).map((row) => row.textContent)).toEqual(['b', 'a', 'c', 'd']);
    expect(screen.getByTestId('branch-b').dataset.state).toBe('streaming');
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 more' }));
    expect(screen.getAllByTestId(/^branch-/).map((row) => row.textContent)).toEqual(['b', 'a', 'c', 'd', 'e', 'f']);
  });

  it('activates this row’s tree before opening the existing Map page', () => {
    const events: string[] = [];
    const unsubscribe = navPageEvent.subscribe(({ page }) => events.push(page));
    try {
      setup({ onOpenTree: () => events.push('activate-row-tree') });
      fireEvent.click(screen.getByRole('button', { name: 'Open in Map' }));
      expect(events).toEqual(['activate-row-tree', 'map']);
    } finally {
      unsubscribe();
    }
  });

  it('reveals a focused descendant beyond the cap', () => {
    setup({ focusedNodeId: 'f' });
    expect(screen.getByTestId('branch-f')).toBeTruthy();
  });
});
