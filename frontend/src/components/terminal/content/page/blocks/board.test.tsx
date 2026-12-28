import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { MichiPageBlock } from 'michi-shared';
import { MichiBlock } from '../MichiBlock';
import type { MichiBlockCtx } from '../blockTypes';

const NOW = new Date(2026, 10, 24, 12).getTime();
const draw = (block: MichiPageBlock, extra: Partial<MichiBlockCtx> = {}) => render(<MichiBlock block={block} ctx={{ depth: 0, now: NOW, ...extra }} />);

describe('lanes', () => {
  const block: MichiPageBlock = { type: 'lanes', lanes: [
    { title: 'You decide', who: 'user', tone: 'warn', items: [{ text: 'Pick the launch date', tag: 'Release', at: '2026-11-22', pageId: 'pg-release' }, { text: 'Approve the copy' }] },
    { title: 'Agent working', who: 'agent', items: [{ text: 'Drafting notes', note: '3 of 5 sections' }] },
    { title: 'Waiting on others', items: [] },
  ] };

  it('draws each lane with its count, its cards and an empty lane as such', () => {
    const { container } = draw(block);
    const lanes = container.querySelectorAll('.michi-doc-lane');
    expect(lanes).toHaveLength(3);
    expect(lanes[0]!.getAttribute('data-tone')).toBe('warn');
    expect(lanes[0]!.querySelector('.michi-doc-lane__count')!.textContent).toBe('2');
    expect(screen.getByText('3 of 5 sections')).toBeTruthy();
    expect(screen.getByText('2d ago')).toBeTruthy();
    expect(screen.getByText('Nothing here')).toBeTruthy();
  });

  it('opens a card\'s page when the host can, and keeps cards plain when it cannot', () => {
    const openPage = vi.fn();
    draw(block, { openPage });
    fireEvent.click(screen.getByRole('button', { name: 'Pick the launch date, open its page' }));
    expect(openPage).toHaveBeenCalledWith('pg-release');
    expect(screen.queryByRole('button', { name: /Approve the copy/ })).toBeNull();
  });
});

describe('topic-map', () => {
  const block: MichiPageBlock = { type: 'topic-map', topics: [
    { title: 'Release', state: 'Waiting on you', tone: 'warn', line: 'The date is the last open question', open: 2, activity: ['2026-11-24', '2026-11-20', '2026-10-01'], pageId: 'pg-release' },
    { title: 'Design', state: 'Done', tone: 'success', activity: ['2026-11-10'] },
  ] };

  it('draws each tile with its state, what waits, the last two weeks and how long ago it moved', () => {
    const { container } = draw(block);
    const tiles = container.querySelectorAll('.michi-doc-topic__body');
    expect(tiles).toHaveLength(2);
    expect(tiles[0]!.getAttribute('data-tone')).toBe('warn');
    expect(screen.getByLabelText('2 need you')).toBeTruthy();
    const strip = tiles[0]!.querySelectorAll('.michi-doc-topic__strip i');
    expect(strip).toHaveLength(14);
    // Today and four days ago are on; the October day is outside the strip.
    expect([...strip].map((cell) => cell.hasAttribute('data-on'))).toEqual([...Array(9).fill(false), true, false, false, false, true]);
    expect(screen.getByText('Today')).toBeTruthy();
    // Two weeks without activity: dimmed.
    expect(tiles[1]!.getAttribute('data-stale')).toBe('true');
    expect(screen.getByText('14d ago')).toBeTruthy();
  });

  it('says one needs you, not one need you', () => {
    draw({ type: 'topic-map', topics: [{ title: 'Release', state: 'Waiting on you', open: 1 }] });
    expect(screen.getByLabelText('1 needs you').textContent).toBe('1');
  });

  it('opens a tile\'s topic page', () => {
    const openPage = vi.fn();
    draw(block, { openPage });
    fireEvent.click(screen.getByRole('button', { name: 'Release: Waiting on you, open its page' }));
    expect(openPage).toHaveBeenCalledWith('pg-release');
  });
});
