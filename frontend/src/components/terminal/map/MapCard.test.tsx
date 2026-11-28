import { act, render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { MapCard } from './MapCard';
import type { ChatNodeState } from '../../../state/chatTypes';

function node(p: Partial<ChatNodeState>): ChatNodeState {
  return { nodeId: 'n1', projectId: 'p1', chatId: null, messages: [],
    followUps: [], status: 'idle', kind: 'chat', ...p } as ChatNodeState;
}
const NOW = 1_000_000_000_000;

describe('MapCard (expanded)', () => {
  it('caps the trail at the 3 most recent entries and notes how many are elided', () => {
    const { container } = render(<MapCard now={NOW} ribbon={null} expanded onToggle={() => {}} onOpenPane={() => {}}
      node={node({ title: 'X', branchOverviewEntries: [
        { at: 1, text: '最老的一条' }, { at: 2, text: '第二条' }, { at: 3, text: '第三条' },
        { at: 4, text: '第四条' }, { at: 5, text: '最新进展' },
      ]})} />);
    expect(screen.queryByText('最老的一条')).toBeNull();
    expect(screen.queryByText('第二条')).toBeNull();
    expect(screen.getByText('第三条')).toBeTruthy();
    expect(screen.getByText('第四条')).toBeTruthy();
    expect(container.querySelector('[data-latest="true"]')?.textContent).toContain('最新进展');
    expect(container.querySelector('[data-trail-elided]')?.textContent).toContain('+2 earlier');
  });

  it('open-pane footer calls onOpenPane and stops propagation to toggle', () => {
    const onOpenPane = vi.fn(); const onToggle = vi.fn();
    render(<MapCard now={NOW} ribbon={null} expanded onToggle={onToggle} onOpenPane={onOpenPane}
      node={node({ title: 'X' })} />);
    fireEvent.click(screen.getByRole('button', { name: /Open in pane/ }));
    expect(onOpenPane).toHaveBeenCalledOnce();
    expect(onToggle).not.toHaveBeenCalled();
  });
});

describe('MapCard message count & body dedup', () => {
  it('shows the node total when only its latest page is loaded', () => {
    const latest = Array.from({ length: 15 }, (_, i) => ({ id: `m${i}`, role: 'user' as const, text: '', toolCalls: [] }));
    render(<MapCard now={NOW} ribbon={null} expanded={false} onToggle={() => {}} onOpenPane={() => {}}
      node={node({ title: 'X', messages: latest, messagesLoaded: false, historyBefore: { seq: 25, id: 'm0' }, olderMessageCount: 25, messageCount: 40 })} />);
    expect(screen.getByText('40 msgs')).toBeTruthy();
  });

  it('singularizes 1 msg and suppresses duplicate subtitle matching title', () => {
    render(<MapCard now={NOW} ribbon={null} expanded={false} onToggle={() => {}} onOpenPane={() => {}}
      node={node({ title: 'Ticket expiry edge cases', messageCount: 1, messages: [{ id: 'm1', role: 'user', text: 'Ticket expiry edge cases', toolCalls: [] }] })} />);
    expect(screen.getByText('1 msg')).toBeTruthy();
    expect(screen.getAllByText('Ticket expiry edge cases')).toHaveLength(1);
  });

  it('applies map-card--dim class when dimmed and --term-run when streaming', () => {
    const { container } = render(<MapCard now={NOW} ribbon={null} expanded={false} dim onToggle={() => {}} onOpenPane={() => {}}
      node={node({ title: 'Live branch', status: 'streaming' })} />);
    const card = container.querySelector('[data-map-node="n1"]') as HTMLElement;
    expect(card.classList.contains('map-card--dim')).toBe(true);
    expect(screen.getByText(/streaming/).style.color).toBe('var(--term-run)');
  });
});

describe('MapCard (B effects)', () => {
  it('marks unread nodes with data-unread', () => {
    const { container } = render(<MapCard now={NOW} ribbon={null} expanded={false}
      onToggle={() => {}} onOpenPane={() => {}}
      node={node({ title: 'X', lastAssistantAt: NOW, viewedAt: NOW - 1000 })} unread />);
    expect(container.querySelector('[data-unread="true"]')).not.toBeNull();
  });
});

describe('MapCard merge block', () => {
  it('dims a card a Merge would refuse, says why on keyboard focus, and keeps its focused head when that clears', () => {
    const props = { now: NOW, ribbon: null, expanded: false, onOpenPane: () => {}, node: node({ title: 'X' }) };
    const { container, rerender } = render(<MapCard {...props} mergeBlockedReason="Merge needs chats from one thread." />);
    const card = container.querySelector('[data-map-node="n1"]') as HTMLElement;
    const head = screen.getByRole('button', { name: 'X' });
    expect(card.classList.contains('map-card--blocked')).toBe(true);
    fireEvent.keyDown(document, { key: 'Tab' });
    act(() => { head.focus(); });
    expect(screen.getByRole('tooltip').textContent).toBe('Merge needs chats from one thread.');

    rerender(<MapCard {...props} />);
    expect(card.classList.contains('map-card--blocked')).toBe(false);
    expect(screen.queryByRole('tooltip')).toBeNull();
    expect(screen.getByRole('button', { name: 'X' })).toBe(head);
    expect(document.activeElement).toBe(head);
  });
});
