import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PresetSaveCard } from './PresetSaveCard';

type Props = React.ComponentProps<typeof PresetSaveCard>;

const DRAFT: Props['draft'] = {
  name: 'review-loop',
  title: 'Review loop',
  whenToUse: 'A change needs a draft, reviews by other models and a revision',
  args: [{ name: 'task', hint: 'the change to review', required: true }, { name: 'pr', hint: '', required: false }],
  slots: [
    { key: 'author', label: 'Author', runtimeId: 'claude', runtimeLabel: 'Claude Code', modelLabel: 'Opus 5.5' },
    { key: 'reviewers', label: 'Reviewers', runtimeId: 'codex', runtimeLabel: 'Codex', modelLabel: 'GPT-6.1' },
  ],
};

function card(props: Partial<Props> = {}) {
  return <PresetSaveCard draft={DRAFT} state="proposed" onConfirm={vi.fn()} onDiscard={vi.fn()} {...props} />;
}

describe('PresetSaveCard', () => {
  it('shows the name, what it suits, its arguments and the slots\' models, and says which version it overwrites', () => {
    const onConfirm = vi.fn();
    const onDiscard = vi.fn();
    render(card({ overwrites: 1, onConfirm, onDiscard }));
    const saved = screen.getByTestId('preset-save-card');
    expect(saved.querySelector('.title')?.textContent).toBe('Review loop');
    expect(saved.querySelector('.gmeta')?.textContent).toBe('/review-loop · Overwrites review-loop version 1 → version 2');
    expect(within(saved).getByText(DRAFT.whenToUse)).toBeTruthy();
    expect(within(saved).getAllByTestId('preset-arg').map((row) => row.textContent)).toEqual(['{task} · the change to reviewRequired', '{pr}Optional']);
    expect(within(saved).getAllByTestId('preset-slot').map((row) => row.querySelector('.who')?.textContent)).toEqual([
      'Author · Claude Code · Opus 5.5', 'Reviewers · Codex · GPT-6.1',
    ]);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect([onConfirm.mock.calls.length, onDiscard.mock.calls.length]).toEqual([1, 1]);
  });

  it('a new preset says no more than its name; while it saves both buttons wait, and an error shows', () => {
    const { rerender } = render(card({ pending: 'confirm', error: 'The preset could not be saved.' }));
    expect(screen.getByTestId('preset-save-card').querySelector('.gmeta')?.textContent).toBe('/review-loop');
    expect((screen.getByRole('button', { name: 'Saving…' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Discard' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('alert').textContent).toBe('The preset could not be saved.');
    rerender(card({ readOnly: true }));
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('is one line once saved, discarded or drafted again', () => {
    const { rerender } = render(card({ state: 'saved', overwrites: 1, savedRevision: 2 }));
    expect(screen.getByTestId('preset-save-card').textContent).toBe('Workflow presetReview loopSaved as /review-loop (version 2)');
    rerender(card({ state: 'discarded' }));
    expect(screen.getByTestId('preset-save-card').textContent).toBe('Workflow presetReview loopNot saved');
    rerender(card({ state: 'replaced' }));
    expect(screen.getByTestId('preset-save-card').textContent).toBe('Workflow presetReview loopReplaced by a newer draft below');
  });
});
