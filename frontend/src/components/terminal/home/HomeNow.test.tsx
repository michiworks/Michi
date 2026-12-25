import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { HomeNow } from './HomeNow';
import type { HomeNowRow } from '../../../state/home/homeNow';

const NOW = new Date(2026, 11, 23, 12, 0, 0).getTime();
const row = (id: string, extra: Partial<HomeNowRow> = {}): HomeNowRow =>
  ({ projectId: 'p1', treeId: `t-${id}`, nodeId: id, title: `Title ${id}`, result: `Result ${id}.`, at: NOW - 5 * 60_000, ...extra });
const since = (ids: string[]) => ({ rows: ids.map((id) => row(id)), total: ids.length });
const titles = (scope: HTMLElement) => within(scope).getAllByTestId('home-now-row').map((el) => el.querySelector('.home-now__title')!.textContent);

describe('HomeNow', () => {
  it('renders nothing when nothing waits, nothing is unread and nothing runs', () => {
    const { container } = render(<HomeNow waiting={0} since={since([])} going={[]} now={NOW} onOpenToday={vi.fn()} onOpen={vi.fn()} />);
    expect(container.childElementCount).toBe(0);
  });

  it('shows each part only when it has something to say', () => {
    const view = render(<HomeNow waiting={2} since={since([])} going={[]} now={NOW} onOpenToday={vi.fn()} onOpen={vi.fn()} />);
    expect(screen.getByRole('button', { name: '2 need you, open Today' })).toBeTruthy();
    expect(screen.queryByRole('region')).toBeNull();
    // One needs you: the verb follows the count, in the words and in the name.
    view.rerender(<HomeNow waiting={1} since={since([])} going={[]} now={NOW} onOpenToday={vi.fn()} onOpen={vi.fn()} />);
    expect(screen.getByRole('button', { name: '1 needs you, open Today' }).textContent).toBe('1 needs youOpen Today');
    view.rerender(<HomeNow waiting={0} since={since(['a'])} going={[]} now={NOW} onOpenToday={vi.fn()} onOpen={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /needs? you/ })).toBeNull();
    expect(screen.getAllByRole('region').map((region) => region.getAttribute('aria-label'))).toEqual(['Since you left, 1']);
    view.rerender(<HomeNow waiting={0} since={since([])} going={[row('g')]} now={NOW} onOpenToday={vi.fn()} onOpen={vi.fn()} />);
    expect(screen.getAllByRole('region').map((region) => region.getAttribute('aria-label'))).toEqual(['Still going']);
  });

  it('a finished row has a check, its title, when it finished and one sentence; a running row has a spinner and its title alone', () => {
    const onOpen = vi.fn();
    render(<HomeNow waiting={0} since={{ rows: [row('a'), row('b', { result: null })], total: 2 }} going={[row('g')]} now={NOW} onOpenToday={vi.fn()} onOpen={onOpen} />);
    const [a, b] = within(screen.getByRole('region', { name: 'Since you left, 2' })).getAllByTestId('home-now-row');
    expect(a.querySelector('.home-now__when')!.textContent).toBe('5m ago');
    expect(a.querySelector('.home-now__result')!.textContent).toBe('Result a.');
    // No overview: the title and the time, and no second line.
    expect(b.querySelector('.home-now__result')).toBeNull();
    expect(b.querySelector('.home-now__when')!.textContent).toBe('5m ago');
    const running = within(screen.getByRole('region', { name: 'Still going' })).getByTestId('home-now-row');
    expect(running.hasAttribute('data-running')).toBe(true);
    expect(running.querySelector('.home-now__result')).toBeNull();
    expect(running.querySelector('.home-now__when')).toBeNull();
    fireEvent.click(b);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ nodeId: 'b', treeId: 't-b' }));
  });

  it('"N more" lists the rest in place and puts focus on the first row it added', () => {
    render(<HomeNow waiting={0} since={since(['a', 'b', 'c', 'd', 'e'])} going={[]} now={NOW} onOpenToday={vi.fn()} onOpen={vi.fn()} />);
    const part = screen.getByRole('region', { name: 'Since you left, 5' });
    expect(titles(part)).toEqual(['Title a', 'Title b', 'Title c']);
    const more = within(part).getByRole('button', { name: '2 more' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    expect(document.getElementById(more.getAttribute('aria-controls')!)).toBe(part.querySelector('ul'));
    fireEvent.click(more);
    expect(titles(part)).toEqual(['Title a', 'Title b', 'Title c', 'Title d', 'Title e']);
    expect(within(part).queryByRole('button', { name: /more$/ })).toBeNull();
    expect(document.activeElement).toBe(within(part).getAllByTestId('home-now-row')[3]);
  });

  it('three or fewer rows have no "more"', () => {
    render(<HomeNow waiting={0} since={since(['a', 'b', 'c'])} going={[]} now={NOW} onOpenToday={vi.fn()} onOpen={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /more$/ })).toBeNull();
  });
});
