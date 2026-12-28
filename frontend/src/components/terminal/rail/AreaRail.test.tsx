import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { AreaRail, AreaTabs } from './AreaRail';

describe('AreaRail', () => {
  it('shows four areas, Settings last, and marks the current one', () => {
    render(<AreaRail area="spaces" onSelect={vi.fn()} />);
    const buttons = within(screen.getByRole('navigation', { name: 'Areas' })).getAllByRole('button');
    expect(buttons.map((button) => button.getAttribute('data-area'))).toEqual(['conversations', 'spaces', 'scheduled', 'settings']);
    expect(buttons[1].getAttribute('aria-current')).toBe('page');
    expect(buttons.filter((button) => button.hasAttribute('aria-current'))).toHaveLength(1);
  });

  it('offers Bots, after Conversations, only while Settings › Experimental › Bots is on', () => {
    const onSelect = vi.fn();
    const view = render(<AreaRail area="conversations" onSelect={onSelect} />);
    expect(screen.queryByRole('button', { name: 'Bots' })).toBeNull();
    view.rerender(<AreaRail area="bots" onSelect={onSelect} botMode />);
    const buttons = within(screen.getByRole('navigation', { name: 'Areas' })).getAllByRole('button');
    expect(buttons.map((button) => button.getAttribute('data-area'))).toEqual(['conversations', 'bots', 'spaces', 'scheduled', 'settings']);
    expect(screen.getByRole('button', { name: 'Bots' }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(screen.getByRole('button', { name: 'Bots' }));
    expect(onSelect).toHaveBeenCalledWith('bots');
  });

  it('gives the phone drawer the same Bots tab under the same switch', () => {
    const onSelect = vi.fn();
    const view = render(<AreaTabs area="conversations" onSelect={onSelect} />);
    const areas = () => within(screen.getByRole('navigation', { name: 'Areas' })).getAllByRole('button').map((button) => button.getAttribute('data-area'));
    expect(areas()).toEqual(['conversations', 'spaces', 'scheduled', 'settings']);
    view.rerender(<AreaTabs area="conversations" onSelect={onSelect} botMode />);
    expect(areas()).toEqual(['conversations', 'bots', 'spaces', 'scheduled', 'settings']);
    fireEvent.click(screen.getByRole('button', { name: 'Bots' }));
    expect(onSelect).toHaveBeenCalledWith('bots');
  });

  it('reports the area clicked', () => {
    const onSelect = vi.fn();
    render(<AreaRail area="conversations" onSelect={onSelect} />);
    fireEvent.click(screen.getByRole('button', { name: 'Scheduled' }));
    expect(onSelect).toHaveBeenCalledWith('scheduled');
  });

  it('marks Settings as an open dialog while keeping the current area selected', () => {
    render(<AreaRail area="spaces" settingsOpen onSelect={vi.fn()} />);
    const settings = screen.getByRole('button', { name: 'Settings' });
    expect(settings.getAttribute('aria-haspopup')).toBe('dialog');
    expect(settings.getAttribute('aria-expanded')).toBe('true');
    expect(settings.hasAttribute('aria-current')).toBe(false);
    expect(screen.getByRole('button', { name: 'Pages' }).getAttribute('aria-current')).toBe('page');
  });

  it('renders badges only when their sources report something', () => {
    const view = render(<AreaRail area="conversations" onSelect={vi.fn()} />);
    const dot = screen.getByRole('button', { name: 'Scheduled' }).querySelector('.area-rail__dot');
    expect(dot).not.toBeNull();
    expect(dot?.hasAttribute('data-set')).toBe(false);
    view.rerender(<AreaRail area="conversations" onSelect={vi.fn()} badges={{ spacesWaiting: 2, scheduledRunning: true, conversationsDone: true, settingsAlert: true, botsWaiting: 0 }} />);
    expect(screen.getByRole('button', { name: 'Scheduled, running' }).querySelector('[data-tone="run"][data-set]')).toBe(dot);
    expect(screen.getByRole('button', { name: 'Conversations, finished' }).querySelector('[data-tone="done"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Settings, needs attention' }).querySelector('[data-tone="warn"]')).not.toBeNull();
  });

  it('counts what waits on the person beside Bots, and shows nothing at 0', () => {
    const badges = { spacesWaiting: 0, scheduledRunning: false, conversationsDone: false, settingsAlert: false };
    const rail = (botsWaiting: number) => <AreaRail area="conversations" onSelect={vi.fn()} botMode badges={{ ...badges, botsWaiting }} />;
    const view = render(rail(3));
    expect(screen.getByRole('button', { name: 'Bots, 3 need you' }).textContent).toContain('3');
    view.rerender(rail(12));
    expect(screen.getByRole('button', { name: 'Bots, 12 need you' }).textContent).toContain('9+');
    view.rerender(rail(0));
    expect(screen.getByRole('button', { name: 'Bots' }).textContent).not.toMatch(/\d/);
    expect(document.querySelector('.area-rail__dot--count[data-set]')).toBeNull();
  });
});
