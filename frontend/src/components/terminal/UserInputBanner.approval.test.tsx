import { act, render, screen, fireEvent, within } from '@testing-library/react';
import { vi, describe, it, expect, afterEach } from 'vitest';
import type { UserInputApproval } from 'michi-shared';
import UserInputBanner, { ResolvedUserInput } from './UserInputBanner';
import { APPROVAL_ARM_MS, approvalArm } from './approvalArm';
import type { UserInputRequest } from '../../state/chatTypes';

vi.mock('../../state/prefs', () => ({
  usePrefs: () => ({ prefs: { reduceMotion: false } }),
  usePagePalette: () => 'bone',
  useDiffViewPrefs: () => ({ layout: 'split', wrap: false, ignoreWhitespace: true }),
}));

afterEach(() => { approvalArm.ms = 0; vi.useRealTimers(); vi.restoreAllMocks(); });

/** A choice's words: its busy words (Create…) sit beside them in the button, hidden. */
const labelOf = (button: HTMLElement) => button.querySelector('.ui-busy-label > span')?.textContent ?? button.textContent ?? '';

const QUESTION = 'Create scheduled job “Digest”?\nWorkspace: Research\nPermissions: Trust: tools run without asking for approval\nPrompt: “Summarize.”';

const create: UserInputApproval = {
  approve: 'Create', decline: 'Cancel', verb: 'Create', subject: 'Digest',
  week: { days: [1, 2, 3, 4, 5], time: '18:30', zone: 'GMT+9' },
  facts: [
    { icon: 'next', text: 'First run today, in 3h52m' },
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

const draw = (approval: UserInputApproval) => render(<UserInputBanner userInput={request(approval)} onSubmit={vi.fn()} onSkip={vi.fn()} />).container;
const when = (container: HTMLElement) => container.querySelector('.ask-approval-when')?.textContent;
const ownZone = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' }).formatToParts().find((part) => part.type === 'timeZoneName')!.value;
const OTHER_ZONE = ownZone === 'GMT+9' ? 'GMT+8' : 'GMT+9';

describe('UserInputBanner approvals', () => {
  it('shows a long instructions change immediately, with expandable unchanged context and one Save action', () => {
    const before = Array.from({ length: 40 }, (_, i) => `Keep rule ${i + 1}.`);
    const after = [...before];
    before[20] = '- Read the regional copy.';
    after[20] = '- Write the regional copy.';
    const question = `Change instructions for “Dashboard”?\nInstructions: “${before.join('\n')}” → “${after.join('\n')}”`;
    const input = request({ approve: 'Save', decline: 'Cancel', verb: 'Change instructions', subject: 'Dashboard' });
    input.questions[0].question = question;
    const onSubmit = vi.fn();
    const { container } = render(<UserInputBanner userInput={input} onSubmit={onSubmit} onSkip={vi.fn()} />);

    const diff = container.querySelector('.diff-view');
    expect(diff?.getAttribute('data-layout')).toBe('unified');
    expect(diff?.getAttribute('data-wrap')).toBe('on');
    expect(diff?.querySelector('[data-kind="del"] .diff-view__code')?.textContent).toBe(before[20]);
    expect(diff?.querySelector('[data-kind="add"] .diff-view__code')?.textContent).toBe(after[20]);
    expect(screen.getByLabelText('1 line added, 1 line removed')).toBeTruthy();
    expect(screen.queryByText('Keep rule 1.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show 17 lines' }));
    expect(screen.getByText('Keep rule 1.')).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith([{ id: 'q1', question, answer: 'Save' }]);
  });

  it('keeps whitespace changes visible and treats markup as text', () => {
    const input = request({ approve: 'Save', decline: 'Cancel' });
    input.questions[0].question = 'Change instructions?\nInstructions: “  Keep <script>alert(1)</script>” → “    Keep <script>alert(1)</script>”';
    const { container } = render(<UserInputBanner userInput={input} onSubmit={vi.fn()} onSkip={vi.fn()} />);
    expect(container.querySelector('[data-kind="del"] .diff-view__code')?.textContent).toBe('  Keep <script>alert(1)</script>');
    expect(container.querySelector('[data-kind="add"] .diff-view__code')?.textContent).toBe('    Keep <script>alert(1)</script>');
    expect(container.querySelector('.diff-view script')).toBeNull();
  });

  it('shows a large rewrite immediately while retaining the viewer’s row windowing', () => {
    const before = Array.from({ length: 510 }, (_, i) => `Old rule ${i + 1}.`).join('\n');
    const after = Array.from({ length: 510 }, (_, i) => `Replacement ${i + 1}.`).join('\n');
    const input = request({ approve: 'Save', decline: 'Cancel' });
    input.questions[0].question = `Change instructions?\nInstructions: “${before}” → “${after}”`;
    const { container } = render(<UserInputBanner userInput={input} onSubmit={vi.fn()} onSkip={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Load diff' })).toBeNull();
    expect(screen.getByLabelText('510 lines added, 510 lines removed')).toBeTruthy();
    expect(container.querySelector('.diff-view__code')?.textContent).toBe('Old rule 1.');
    const chunks = container.querySelectorAll('[data-diff-chunk]');
    expect(chunks.length).toBeGreaterThan(2);
    expect(container.querySelectorAll('[data-diff-chunk][data-rendered]')).toHaveLength(2);
  });

  it('answers with one press of the choice: no options to pick, no Send, Skip or Other', () => {
    const onSubmit = vi.fn();
    render(<UserInputBanner userInput={request(create)} onSubmit={onSubmit} onSkip={vi.fn()} />);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull();
    expect(screen.queryByPlaceholderText(/Other/)).toBeNull();
    const group = within(screen.getByRole('group', { name: 'Create Digest' }));
    // The desktop's order and weights, as a tool approval's (owner 2026-12-23): the approving choice first
    // and primary, the decline beside it; nothing takes the focus by itself.
    const choices = group.getAllByRole('button');
    expect(choices.map((button) => [labelOf(button), button.className])).toEqual([
      ['Create', 'ui-btn ui-btn--primary ui-btn--decision ask-approval-choice t-permission-decision t-permission-decision--primary'],
      ['Cancel', 'ui-btn ui-btn--decision ask-approval-choice t-permission-decision t-permission-decision--secondary'],
    ]);
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(choices[0], { detail: 1 });
    expect(onSubmit).toHaveBeenCalledWith([{ id: 'q1', question: QUESTION, answer: 'Create' }]);
    fireEvent.click(choices[1], { detail: 1 });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('says when it runs: every day without a strip, its zone only where it is not this computer’s, then the first run', () => {
    const week = { days: [0, 1, 2, 3, 4, 5, 6], time: '09:00', zone: ownZone };
    const daily = draw({ ...create, week });
    expect(daily.querySelector('.ask-approval-week')).toBeNull();
    expect(when(daily)).toBe('Every day 09:00First run today, in 3h52m');
    expect(when(draw({ ...create, week: { ...week, zone: OTHER_ZONE } }))).toBe(`Every day 09:00 ${OTHER_ZONE}First run today, in 3h52m`);
  });

  it('reads a schedule the strip cannot draw the same way, and an older card’s as it was stored', () => {
    const facts = (schedule: object, next = 'First run today 22:00, in 1h') => ({ ...create, week: undefined, facts: [{ icon: 'schedule', text: '', ...schedule }, { icon: 'next', text: next }, ...create.facts!.slice(1)] }) as UserInputApproval;
    const every = draw(facts({ text: 'Every 2 hours' }));
    expect(when(every)).toBe('Every 2 hoursFirst run today 22:00, in 1h');
    expect([...every.querySelectorAll('.ask-approval-fact')].map((fact) => fact.textContent)).toEqual(['Trust runs tools without asking', 'Research']);
    expect(when(draw(facts({ strong: 'Cron 0 9 1 * *', text: ownZone })))).toBe('Cron 0 9 1 * *First run today 22:00, in 1h');
    expect(when(draw(facts({ strong: 'Cron 0 9 1 * *', text: OTHER_ZONE })))).toBe(`Cron 0 9 1 * * ${OTHER_ZONE}First run today 22:00, in 1h`);
    expect(when(draw(facts({ text: 'Cron 0 9 1 * * · Asia/Tokyo' })))).toContain('Cron 0 9 1 * * · Asia/Tokyo');
  });

  it('folds a job’s prompt to three lines with no blank ones, and opens the text as written; another approval’s keeps six', () => {
    const text = 'One.\n\nTwo.\n\n\nThree.\nFour.';
    const container = draw({ ...create, body: { text } });
    const value = () => container.querySelector<HTMLElement>('.ask-approval-text .ask-card-detail-value')!;
    expect([value().textContent, value().style.webkitLineClamp]).toEqual(['One.\nTwo.\nThree.\nFour.', '3']);
    fireEvent.click(within(container).getByRole('button', { name: 'Show all 7 lines' }));
    expect([value().textContent, value().style.webkitLineClamp]).toEqual([text, '']);
    const code = Array.from({ length: 8 }, (_, i) => (i === 1 ? '' : `line ${i}`)).join('\n');
    const tool = draw({ approve: 'Run it', decline: "Don't run", verb: 'Run', subject: 'run_command', body: { text: code, code: true } }).querySelector<HTMLElement>('.ask-approval-text .ask-card-detail-value')!;
    expect([tool.textContent, tool.style.webkitLineClamp]).toEqual([code, '6']);
  });

  it('draws what it approves: the week strip, the facts as chips, what runs unasked in the waiting tone, the prompt and why it asks', () => {
    const { container } = render(<UserInputBanner userInput={request(create)} onSubmit={vi.fn()} onSkip={vi.fn()} />);
    expect(container.querySelector('.ask-approval-title')?.textContent).toBe('Create Digest');
    expect(container.querySelector('.ask-approval-when .sr-only')?.textContent).toBe('Monday, Tuesday, Wednesday, Thursday, Friday at ');
    expect(container.querySelector('.ask-approval-clock')?.textContent).toMatch(/^18:30/);
    expect([...container.querySelectorAll('.ask-approval-week > [data-on]')].map((day) => day.textContent)).toEqual(['M', 'T', 'W', 'T', 'F']);
    const trust = screen.getByText('Trust').closest('.ask-approval-fact');
    expect(trust?.getAttribute('data-tone')).toBe('warn');
    // Plain words after the time, not a chip.
    expect(screen.getByText('First run today, in 3h52m').className).toBe('ask-approval-next');
    expect(screen.getByText('Summarize.')).toBeTruthy();
    expect(screen.getByText('This conversation read outside content')).toBeTruthy();
  });

  it('ignores a click that lands as a fresh card arrives', () => {
    // setupTests.ts turns the wait off; this test keeps the real one.
    approvalArm.ms = APPROVAL_ARM_MS;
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
    // Any other choice is the small words at the row's end, as a choice that lasts is on a tool approval.
    expect(screen.getAllByRole('button').map((button) => [labelOf(button), button.className])).toEqual([
      ['Send', 'ui-btn ui-btn--primary ui-btn--decision ask-approval-choice t-permission-decision t-permission-decision--primary'],
      ["Don't send", 'ui-btn ui-btn--decision ask-approval-choice t-permission-decision t-permission-decision--secondary'],
      ['Send, and stop asking for this conversation', 'ui-btn ui-btn--ghost ui-btn--decision ask-approval-choice t-permission-decision t-permission-decision--lasting'],
    ]);
  });

  it('on the phone draws the choices as the desktop does: the approving one first and primary, the decline, then any other as small words', () => {
    const width = window.innerWidth;
    const resize = (value: number) => act(() => {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value });
      window.dispatchEvent(new Event('resize'));
    });
    resize(390);
    try {
      render(<UserInputBanner userInput={request({ approve: 'Send', decline: "Don't send" }, {}, ['Send', 'Send, and stop asking for this conversation', "Don't send"])}
        onSubmit={vi.fn()} onSkip={vi.fn()} />);
      expect(screen.getAllByRole('button').map((button) => [labelOf(button), button.className])).toEqual([
        ['Send', 'ui-btn ui-btn--primary ui-btn--decision ask-approval-choice t-permission-decision t-permission-decision--primary'],
        ["Don't send", 'ui-btn ui-btn--decision ask-approval-choice t-permission-decision t-permission-decision--secondary'],
        ['Send, and stop asking for this conversation', 'ui-btn ui-btn--ghost ui-btn--decision ask-approval-choice t-permission-decision t-permission-decision--lasting'],
      ]);
      // Nothing takes the focus by itself (UX-AG-02).
      expect(document.activeElement).toBe(document.body);
    } finally {
      resize(width);
    }
  });

  it('read only: no buttons', () => {
    render(<UserInputBanner userInput={request(create)} readOnly onSubmit={vi.fn()} onSkip={vi.fn()} />);
    expect(screen.queryAllByRole('button')).toEqual([]);
  });

  it('the receipt names what it acted on; a decline takes the quiet mark', () => {
    const answered = (answer: string) => ({ ...request(create), resolved: true, answers: [{ id: 'q1', question: QUESTION, answer }] });
    const { container, unmount } = render(<ResolvedUserInput userInput={answered('Create')} />);
    expect(container.querySelector('.t-cb-row__q')?.textContent).toBe('Digest');
    expect(container.querySelector('.t-cb-row__a')?.textContent).toBe('Create');
    expect(container.querySelector('.work-row')!.getAttribute('data-mark')).toBe('done');
    unmount();
    const declined = render(<ResolvedUserInput userInput={answered('Cancel')} />);
    expect(declined.container.querySelector('.work-row')!.getAttribute('data-mark')).toBe('stopped');
  });
});
