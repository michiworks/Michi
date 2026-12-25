import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import ManageTabs from './ManageTabs';

const tabs = [{ id: 'threads' as const, label: 'Threads', count: 2367 }, { id: 'artifacts' as const, label: 'Pages', count: 0 }, { id: 'settings' as const, label: 'Settings' }];

function Search() {
  const [filter, setFilter] = useState('');
  return <ManageTabs tabs={tabs} activeTab="threads" onChange={() => {}} filter={filter} onFilterChange={setFilter} />;
}

describe('ManageTabs search', () => {
  it('opens from its icon, focused; Esc clears the words, then closes it and gives the icon focus', () => {
    render(<Search />);
    expect(screen.queryByRole('searchbox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    const field = screen.getByRole('searchbox', { name: 'Search this workspace' }) as HTMLInputElement;
    expect(document.activeElement).toBe(field);
    fireEvent.change(field, { target: { value: 'pipeline' } });
    fireEvent.keyDown(field, { key: 'Escape', isComposing: true });
    expect(field.value).toBe('pipeline');
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(field.value).toBe('');
    expect(screen.getByRole('searchbox')).toBe(field);
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Search' }));
  });

  it('closes when it is left empty, and stays with words in it', () => {
    render(<Search />);
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'x' } });
    fireEvent.blur(screen.getByRole('searchbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    fireEvent.blur(screen.getByRole('searchbox'));
    expect(screen.queryByRole('searchbox')).toBeNull();
  });

  it('has nothing to search on Settings', () => {
    render(<ManageTabs tabs={tabs} activeTab="settings" onChange={() => {}} filter="" onFilterChange={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Search' })).toBeNull();
  });
});

describe('ManageTabs tabs', () => {
  it('are one tab stop that the arrow keys move along, selecting as they go', () => {
    const onChange = vi.fn();
    render(<ManageTabs tabs={tabs} activeTab="artifacts" onChange={onChange} filter="" onFilterChange={() => {}} />);
    const strip = screen.getAllByRole('tab');
    expect(strip.map((tab) => tab.tabIndex)).toEqual([-1, 0, -1]);
    expect(strip.map((tab) => tab.textContent)).toEqual(['Threads2,367', 'Pages0', 'Settings']);
    fireEvent.keyDown(strip[1], { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith('settings');
    expect(document.activeElement).toBe(strip[2]);
    fireEvent.keyDown(strip[2], { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith('threads');
    fireEvent.keyDown(strip[0], { key: 'End' });
    expect(document.activeElement).toBe(strip[2]);
  });
});
