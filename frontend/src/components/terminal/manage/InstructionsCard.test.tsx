import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { InstructionsCard } from './InstructionsCard';

const field = () => screen.getByRole('textbox', { name: 'Instructions' }) as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(field(), { target: { value } });

describe('InstructionsCard', () => {
  it('edits in place: Save waits for a change, Cancel drops it', () => {
    const onSave = vi.fn();
    render(<InstructionsCard workspaceId="w1" saved="Be brief" onSave={onSave} />);
    expect(screen.queryByRole('textbox')).toBeNull();
    fireEvent.click(screen.getByText('Be brief'));
    expect(document.activeElement).toBe(field());
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    type('Be very brief');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByText('Be brief')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Edit instructions' }));
    expect(field().value).toBe('Be brief');
    type('Be kind');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledExactlyOnceWith('Be kind');
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('keeps an unsaved draft through Esc, a save underneath, and leaving and coming back', () => {
    const view = render(<InstructionsCard workspaceId="w2" saved="One" onSave={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit instructions' }));
    type('One, two');
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(field().value).toBe('One, two');
    view.rerender(<InstructionsCard workspaceId="w2" saved="Three" onSave={vi.fn()} />);
    expect(field().value).toBe('One, two');
    expect(screen.getByRole('status').textContent).toContain('Changed elsewhere');
    view.unmount();
    render(<InstructionsCard workspaceId="w2" saved="Three" onSave={vi.fn()} />);
    expect(field().value).toBe('One, two');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByText('Three')).toBeTruthy();
  });

  it('closes an untouched editor on Esc, and an untouched one follows what is saved', () => {
    const view = render(<InstructionsCard workspaceId="w3" saved="" onSave={vi.fn()} />);
    expect(screen.getByText('None')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add instructions' }));
    view.rerender(<InstructionsCard workspaceId="w3" saved="New" onSave={vi.fn()} />);
    expect(field().value).toBe('New');
    fireEvent.keyDown(field(), { key: 'Escape' });
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});
