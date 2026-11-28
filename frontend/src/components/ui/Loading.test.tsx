import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocumentSkeleton, LoadingNote, SkeletonList, StillLoading } from './Loading';
import { SKELETON_STILL_LOADING_MS } from '../../state/nodeMessagesSelfHeal';

describe('loaders', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('says what is loading, then that it is still loading, with Retry', () => {
    const onRetry = vi.fn();
    render(<LoadingNote label="Loading workflow…" onRetry={onRetry} />);
    expect(screen.getByRole('status').textContent).toBe('Loading workflow…');
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    act(() => { vi.advanceTimersByTime(SKELETON_STILL_LOADING_MS); });
    expect(screen.getByRole('status').textContent).toBe('Still loading…');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('starts over when what it loads changes, and never turns slow when told not to', () => {
    const view = render(<LoadingNote label="Loading a…" resetKey="a" />);
    act(() => { vi.advanceTimersByTime(SKELETON_STILL_LOADING_MS - 1000); });
    view.rerender(<LoadingNote label="Loading b…" resetKey="b" />);
    act(() => { vi.advanceTimersByTime(2000); });
    expect(screen.getByRole('status').textContent).toBe('Loading b…');
    view.rerender(<LoadingNote label="Loading c…" slowAfterMs={false} />);
    act(() => { vi.advanceTimersByTime(SKELETON_STILL_LOADING_MS * 2); });
    expect(screen.getByRole('status').textContent).toBe('Loading c…');
  });

  it('names a skeleton by what it holds, draws its rows out of the accessibility tree, and adds the slow line', () => {
    render(<SkeletonList label="Loading pages…" rows={4} variant="side" />);
    const list = screen.getByRole('status', { name: 'Loading pages…' });
    expect(list.querySelectorAll('.ui-skeleton__row[aria-hidden="true"]')).toHaveLength(4);
    act(() => { vi.advanceTimersByTime(SKELETON_STILL_LOADING_MS); });
    expect(screen.getByText('Still loading…')).toBeTruthy();
  });

  it('announces a document skeleton once, and adds nothing to a surface\'s own skeleton until it is slow', () => {
    render(<><DocumentSkeleton /><StillLoading onRetry={() => {}} /></>);
    expect(screen.getAllByRole('status').map((node) => node.textContent)).toEqual(['Loading page…']);
    act(() => { vi.advanceTimersByTime(SKELETON_STILL_LOADING_MS); });
    expect(screen.getAllByText('Still loading…')).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
  });
});
