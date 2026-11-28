import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { SettingsEmpty, SettingsErrorRow, SettingsSkeleton } from './SettingsStatus';

it('announces loading and reserves the requested rows', () => {
  const { rerender } = render(<SettingsSkeleton />);
  expect(screen.getByRole('status', { name: 'Loading' }).children).toHaveLength(3);
  rerender(<SettingsSkeleton rows={2} />);
  expect(screen.getByRole('status', { name: 'Loading' }).children).toHaveLength(2);
});

it('renders an inline empty message or the shared dashed card', () => {
  const { rerender } = render(<SettingsEmpty size="inline" icon={<svg />}>No items</SettingsEmpty>);
  expect(screen.getByText('No items').className).toBe('settings-empty-inline');
  rerender(<SettingsEmpty size="card">No items</SettingsEmpty>);
  expect(screen.getByText('No items').className).toBe('settings-history__empty');
});

it('announces the error and retries the blocked section', () => {
  const onRetry = vi.fn();
  render(<SettingsErrorRow message="Could not load" onRetry={onRetry} />);
  expect(screen.getByRole('alert').textContent).toContain('Could not load');
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect(onRetry).toHaveBeenCalledOnce();
});

it('with Details, only the message is the alert', () => {
  render(<SettingsErrorRow message="Could not load" detail="HTTP 500" onRetry={vi.fn()} />);
  const alert = screen.getByRole('alert');
  expect(alert.textContent).toBe('Could not load');
  expect(alert.parentElement!.querySelector('details pre')!.textContent).toBe('HTTP 500');
});
