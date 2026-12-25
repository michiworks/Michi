import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import UserInputBanner from './UserInputBanner';
import type { UserInputRequest } from '../../state/chatTypes';

vi.mock('../../state/prefs', () => ({
  usePrefs: () => ({ prefs: { reduceMotion: true } }),
}));

const request: UserInputRequest = {
  requestId: 1,
  questions: [{
    question: 'Which size?',
    options: [{ label: 'Small' }, { label: 'Medium (recommended)' }, { label: 'Large' }],
    multiSelect: false,
  }],
  answers: [],
};

afterEach(() => vi.useRealTimers());

function show(userInput = request, readOnly = false) {
  const onSubmit = vi.fn();
  const view = render(<>
    <div role="textbox" contentEditable aria-label="Message" />
    <UserInputBanner userInput={userInput} onSubmit={onSubmit} onSkip={() => {}} readOnly={readOnly} />
  </>);
  return { ...view, onSubmit, group: () => screen.getByRole('radiogroup') };
}

describe('question card keyboard', () => {
  it('draws a round box before each choice and Other, and marks only the recommendation supplied by the agent', () => {
    const { container } = show();
    expect([...container.querySelectorAll('.t-cb-ind')].map(el => el.getAttribute('data-kind'))).toEqual(['radio', 'radio', 'radio', 'radio']);
    expect(screen.getByRole('radio', { name: 'Small' }).querySelector('.t-cb-rec')).toBeNull();
    expect(screen.getByRole('radio', { name: /Medium/ }).querySelector('.t-cb-rec')?.textContent).toBe('Recommended');
    expect(screen.getByPlaceholderText('Other…')).toBeTruthy();
  });

  it('picks by number only in the focused card and sends the original label with Enter', () => {
    const { group, onSubmit } = show();
    act(() => group().focus());
    expect(document.activeElement).toBe(group());
    fireEvent.keyDown(group(), { key: '2' });
    expect(screen.getByRole('radio', { name: /Medium/ }).getAttribute('aria-checked')).toBe('true');
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledWith([{ question: 'Which size?', answer: 'Medium (recommended)' }]);
  });

  it('leaves digits alone in the composer and Other, including a nested editable target', () => {
    const { group } = show();
    const composer = screen.getByRole('textbox', { name: 'Message' });
    composer.innerHTML = '<span>Size 2</span>';
    act(() => composer.focus());
    expect(fireEvent.keyDown(composer.firstChild!, { key: '2' })).toBe(true);
    expect(screen.getAllByRole('radio').every(el => el.getAttribute('aria-checked') === 'false')).toBe(true);
    act(() => group().focus());
    fireEvent.keyDown(group(), { key: '4' });
    const other = screen.getByPlaceholderText('Other…');
    expect(document.activeElement).toBe(other);
    expect(fireEvent.keyDown(other, { key: '2' })).toBe(true);
    fireEvent.change(other, { target: { value: '42' } });
    expect(screen.getAllByRole('radio').every(el => el.getAttribute('aria-checked') === 'false')).toBe(true);
  });

  it('walks tiles in a row with the side arrows too', () => {
    const { group } = show();
    act(() => group().focus());
    fireEvent.keyDown(group(), { key: 'ArrowRight' });
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Small' }));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: /Medium/ }));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Small' }));
  });

  it('moves focus with arrows without sending, then picks and sends', () => {
    const { group, onSubmit } = show();
    act(() => group().focus());
    fireEvent.keyDown(group(), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Small' }));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: /Medium/ }));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Small' }));
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.keyDown(document.activeElement!, { key: '3' });
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledWith([{ question: 'Which size?', answer: 'Large' }]);
  });

  it('chooses retained Other text again by number', () => {
    const { group, onSubmit } = show();
    const other = screen.getByPlaceholderText('Other…');
    fireEvent.change(other, { target: { value: 'Custom size' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Small' }));
    act(() => group().focus());
    fireEvent.keyDown(group(), { key: '4' });
    expect(screen.getByRole('radio', { name: 'Small' }).getAttribute('aria-checked')).toBe('false');
    fireEvent.keyDown(other, { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledWith([{ question: 'Which size?', answer: 'Custom size' }]);
  });

  it.each([
    { key: '0' }, { key: '5' }, { key: '2', ctrlKey: true }, { key: '2', metaKey: true },
    { key: '2', altKey: true }, { key: '2', shiftKey: true }, { key: '2', isComposing: true },
    { key: '2', keyCode: 229 }, { key: '2', repeat: true },
  ])('does not handle an invalid or modified shortcut: %o', event => {
    const { group } = show();
    act(() => group().focus());
    expect(fireEvent.keyDown(group(), event)).toBe(true);
    expect(screen.getAllByRole('radio').every(el => el.getAttribute('aria-checked') === 'false')).toBe(true);
  });

  it('supports 9 without mapping 0 to a tenth choice', () => {
    const { group, onSubmit } = show({
      ...request,
      questions: [{ ...request.questions[0], options: Array.from({ length: 10 }, (_, i) => ({ label: `Size ${i + 1}` })) }],
    });
    act(() => group().focus());
    fireEvent.keyDown(group(), { key: '9' });
    expect(fireEvent.keyDown(group(), { key: '0' })).toBe(true);
    fireEvent.keyDown(group(), { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledWith([{ question: 'Which size?', answer: 'Size 9' }]);
  });

  it('keeps multi-select toggling and ignores keys while sending', () => {
    const multiple = { ...request, questions: [{ ...request.questions[0], multiSelect: true }] };
    const { onSubmit } = show(multiple);
    const group = screen.getByRole('group', { name: 'Which size?' });
    fireEvent.keyDown(group, { key: '1' });
    fireEvent.keyDown(group, { key: '3' });
    fireEvent.keyDown(group, { key: '1' });
    // Square boxes say that several can be picked; a screen reader is told.
    expect(group.getAttribute('aria-description')).toBe('Pick any');
    expect(screen.getByRole('checkbox', { name: 'Large' }).querySelector('.t-cb-ind')!.getAttribute('data-kind')).toBe('checkbox');
    expect(screen.getByRole('checkbox', { name: 'Large' }).hasAttribute('data-on')).toBe(true);
    expect(screen.getByRole('checkbox', { name: 'Small' }).hasAttribute('data-on')).toBe(false);
    fireEvent.keyDown(group, { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledWith([{ question: 'Which size?', answer: 'Large' }]);
    fireEvent.keyDown(group, { key: '2' });
    expect(screen.getByRole('checkbox', { name: /Medium/ }).getAttribute('aria-checked')).toBe('false');
  });

  it('ignores keys in a read-only card', () => {
    const { group, onSubmit } = show(request, true);
    fireEvent.keyDown(group(), { key: '2' });
    fireEvent.keyDown(group(), { key: 'Enter' });
    expect(screen.getByRole('radio', { name: /Medium/ }).getAttribute('aria-checked')).toBe('false');
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('addresses only the active question after advancing', () => {
    vi.useFakeTimers();
    const { group, onSubmit } = show({
      ...request,
      questions: [...request.questions, { ...request.questions[0], question: 'Second size?' }],
    });
    act(() => group().focus());
    fireEvent.keyDown(group(), { key: '1' });
    act(() => vi.advanceTimersByTime(1000));
    expect(group().getAttribute('aria-label')).toBe('Which size?');
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    expect(group().getAttribute('aria-label')).toBe('Second size?');
    expect(document.activeElement).toBe(group());
    fireEvent.keyDown(document.activeElement!, { key: '3' });
    fireEvent.keyDown(document.activeElement!, { key: 'Enter' });
    expect(onSubmit).toHaveBeenCalledWith([
      { question: 'Which size?', answer: 'Small' },
      { question: 'Second size?', answer: 'Large' },
    ]);
  });
});
