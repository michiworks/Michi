import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Segmented } from './Segmented';

describe('Segmented', () => {
  it('is a named group of native radios, each named by its label', () => {
    const changed = vi.fn();
    render(<Segmented label="Density" value="comfortable" onChange={changed}
      opts={[{ value: 'compact', label: 'Compact' }, { value: 'comfortable', label: 'Comfortable' }]} />);
    const group = screen.getByRole('radiogroup', { name: 'Density' });
    const [compact, comfortable] = within(group).getAllByRole('radio') as HTMLInputElement[];
    expect(compact.name).toBe(comfortable.name);
    expect(comfortable.checked).toBe(true);
    fireEvent.click(within(group).getByRole('radio', { name: 'Compact' }));
    expect(changed).toHaveBeenCalledExactlyOnceWith('compact');
  });

  it('names its tone for its stylesheet, and none by default', () => {
    const { container, rerender } = render(<Segmented label="Lines" value="3" onChange={() => {}} opts={['2', '3', '4']} />);
    expect(container.querySelector('.ui-segmented')!.hasAttribute('data-tone')).toBe(false);
    rerender(<Segmented label="Lines" value="3" onChange={() => {}} opts={['2', '3', '4']} tone="accent" />);
    expect(container.querySelector('.ui-segmented')!.getAttribute('data-tone')).toBe('accent');
  });
});
