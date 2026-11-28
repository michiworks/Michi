import { render, screen, fireEvent, within } from '@testing-library/react';
import { vi, describe, it, expect, afterEach } from 'vitest';
import type { UserInputApproval } from 'michi-shared';
import UserInputBanner, { ResolvedUserInput } from './UserInputBanner';
import type { UserInputRequest } from '../../state/chatTypes';

vi.mock('../../state/prefs', () => ({
  usePrefs: () => ({ prefs: { reduceMotion: false } }),
  usePagePalette: () => 'bone',
}));

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const QUESTION = 'Create scheduled job “Digest”?\nWorkspace: Research\nPermissions: Trust: tools run without asking for approval\nPrompt: “Summarize.”';

const create: UserInputApproval = {
  approve: 'Create', decline: 'Cancel', verb: 'Create', subject: 'Digest',
  week: { days: [1, 2, 3, 4, 5], time: '18:30', zone: 'GMT+9' },
  facts: [
    { icon: 'next', text: 'First run today · in 3h52m' },
    { icon: 'permissions', strong: 'Trust', text: 'runs tools without asking', tone: 'warn' },
    { icon: 'workspace', text: 'Research' },
  ],
  body: { text: 'Summarize.' },
  note: 'This conversation read outside content',
};

const request = (approval: UserInputApproval, extra: Partial<UserInputRequest> = {}, labels = [approval.approve, approval.decline]): UserInputRequest => ({
  requestId: 1,
  questions: [{ id: 'q1', question: QUESTION, header: 'Schedule', options: labels.map((label) => ({ label })), multiSelect: false, approval }],
  answers: [],
  ...extra,
});

describe('UserInputBanner approvals', () => {
  it('answers with one press of the choice: no options to pick, no Send, Skip or Other', () => {
    const onSubmit = vi.fn();
    render(<UserInputBanner userInput={request(create)} onSubmit={onSubmit} onSkip={vi.fn()} />);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull();
    expect(screen.queryByPlaceholderText(/Other/)).toBeNull();
    const group = within(screen.getByRole('group', { name: 'Create Digest' }));
    const choices = group.getAllByRole('button');
    expect(choices).toEqual([group.getByRole('button', { name: 'Cancel' }), group.getByRole('button', { name: 'Create' })]);
    expect(choices[1].className).toContain('ui-btn--primary');
    expect(document.activeElement).not.toBe(choices[1]);
    fireEvent.click(choices[1], { detail: 1 });
    expect(onSubmit).toHaveBeenCalledWith([{ id: 'q1', question: QUESTION, answer: 'Create' }]);
    fireEvent.click(choices[0], { detail: 1 });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('draws what it approves: the week strip, the facts as chips, what runs unasked in the waiting tone, the prompt and why it asks', () => {
    const { container } = render(<UserInputBanner userInput={request(create)} onSubmit={vi.fn()} onSkip={vi.fn()} />);
    expect(container.querySelector('.ask-approval-title')?.textContent).toBe('Create Digest');
    expect(screen.getByText('Monday, Tuesday, Wednesday, Thursday, Friday at 18:30 GMT+9')).toBeTruthy();
    expect([...container.querySelectorAll('.ask-approval-week > [data-on]')].map((day) => day.textContent)).toEqual(['M', 'T', 'W', 'T', 'F']);
    const trust = screen.getByText('Trust').closest('.ask-approval-fact');
    expect(trust?.getAttribute('data-tone')).toBe('warn');
    expect(screen.getByText('First run today · in 3h52m')).toBeTruthy();
    expect(screen.getByText('Summarize.')).toBeTruthy();
    expect(screen.getByText('This conversation read outside content')).toBeTruthy();
  });

  it('ignores a click that lands as a fresh card arrives', () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const onSubmit = vi.fn();
    render(<UserInputBanner userInput={request(create, { receivedAt: Date.now() })} onSubmit={onSubmit} onSkip={vi.fn()} />);
    const approve = screen.getByRole('button', { name: 'Create' });
    fireEvent.click(approve, { detail: 1 });
    expect(onSubmit).not.toHaveBeenCalled();
    vi.setSystemTime(Date.now() + 500);
    fireEvent.click(approve, { detail: 1 });
    expect(onSubmit).toHaveBeenCalledWith([{ id: 'q1', question: QUESTION, answer: 'Create' }]);
  });

  it('a delete approves in the danger style; another choice sits after the approving one; a bare approval keeps the question layout', () => {
    const { unmount } = render(<UserInputBanner userInput={request({ approve: 'Delete', decline: 'Cancel', danger: true })} onSubmit={vi.fn()} onSkip={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Delete' }).getAttribute('data-danger')).toBe('true');
    // No presentation: the question's own facts layout reads its lines.
    expect(screen.getByText('Create scheduled job “Digest”?')).toBeTruthy();
    expect(screen.getByText('Research')).toBeTruthy();
    unmount();
    render(<UserInputBanner userInput={request({ approve: 'Send', decline: "Don't send" }, {}, ['Send', 'Send, and stop asking for this conversation', "Don't send"])}
      onSubmit={vi.fn()} onSkip={vi.fn()} />);
    const named = (name: string) => screen.getByRole('button', { name });
    expect(screen.getAllByRole('button')).toEqual([named("Don't send"), named('Send'), named('Send, and stop asking for this conversation')]);
  });

  it('read only: no buttons', () => {
    render(<UserInputBanner userInput={request(create)} readOnly onSubmit={vi.fn()} onSkip={vi.fn()} />);
    expect(screen.queryAllByRole('button')).toEqual([]);
  });

  it('the receipt names what it acted on; a decline takes the quiet mark', () => {
    const answered = (answer: string) => ({ ...request(create), resolved: true, answers: [{ id: 'q1', question: QUESTION, answer }] });
    const { container, unmount } = render(<ResolvedUserInput userInput={answered('Create')} />);
    expect(container.querySelector('.ask-qa-question')?.textContent).toBe('Digest');
    expect(container.querySelector('.ask-qa-answer')?.textContent).toBe('Create');
    expect(container.querySelector('.ask-qa-check')).toBeTruthy();
    unmount();
    const declined = render(<ResolvedUserInput userInput={answered('Cancel')} />);
    expect(declined.container.querySelector('.ask-qa-check')).toBeNull();
    expect(declined.container.querySelector('.ask-qa-mark--dot')).toBeTruthy();
  });
});
