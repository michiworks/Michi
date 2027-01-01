import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import PermissionBanner from './PermissionBanner';

const layout = vi.hoisted(() => ({ phone: false }));
vi.mock('../../hooks/usePhoneLayout', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../hooks/usePhoneLayout')>()),
  usePhoneLayout: () => layout.phone,
}));
afterEach(() => { layout.phone = false; });
const labels = () => screen.getAllByRole('button').map((button) => button.textContent);

describe('PermissionBanner source label', () => {
  // The banner reads no layout: the phone draws what the desktop draws (owner 2026-12-23).
  it.each([false, true])('draws Allow once as the one primary, Deny beside it, and the lasting choices as small words (phone=%s)', (phone) => {
    layout.phone = phone;
    render(<PermissionBanner permission={{ title: 'Bash', options: [
      { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
      { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
      { optionId: 'always', kind: 'allow_always', name: 'Always' },
      { optionId: 'trust', kind: 'allow_session', name: 'Trust' },
    ] }} onRespond={vi.fn()} />);
    expect(labels()).toEqual(['Allow once', 'Deny', 'Always allow this tool in this chat', 'Trust all tools for this session']);
    // Allow once comes first now, and still nothing takes focus by itself (UX-AG-02).
    expect(document.activeElement).toBe(document.body);
    const [once, deny, always, trust] = screen.getAllByRole('button');
    expect(once.className).toContain('ui-btn--primary');
    expect(deny.className).not.toContain('ui-btn--primary');
    expect([always, trust].every((button) => button.classList.contains('t-permission-decision--lasting') && button.classList.contains('ui-btn--ghost'))).toBe(true);
    // Always allow names its reach, so its line goes; Trust keeps its own.
    expect(screen.queryByText('Always allow covers this tool in this chat only.')).toBeNull();
    expect(always.hasAttribute('aria-describedby')).toBe(false);
    expect(trust.getAttribute('aria-describedby')).toBe(screen.getByText('Trust covers all tools until this session is recreated or its permissions change.').id);
  });

  it.each([false, true])('explains Trust before its buttons, which are the row\'s own children (phone=%s)', (phone) => {
    layout.phone = phone;
    render(<PermissionBanner permission={{ title: 'Bash', options: [
      { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
      { optionId: 'allow', kind: 'allow_session', name: 'Allow' },
    ] }} onRespond={vi.fn()} />);
    const explanation = screen.getByText('Trust covers all tools until this session is recreated or its permissions change.');
    const buttons = screen.getAllByRole('button');
    expect(explanation.compareDocumentPosition(buttons[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(buttons[1].getAttribute('aria-describedby')).toBe(explanation.id);
    // No groups: index.css lays the row out by each button's weight (.t-permission-choices > .t-permission-decision--*).
    expect(buttons.every((button) => button.parentElement?.className === 't-permission-choices')).toBe(true);
  });

  it('on the phone Always allow says its reach in its own words, as on the desktop: only Trust has a line', () => {
    layout.phone = true;
    render(<PermissionBanner permission={{ title: 'Bash', options: [
      { optionId: 'always', kind: 'allow_always', name: 'Always' },
      { optionId: 'trust', kind: 'allow_session', name: 'Trust' },
    ] }} onRespond={vi.fn()} />);
    expect(screen.queryByText('Always allow covers this tool in this chat only.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Always allow this tool in this chat' }).hasAttribute('aria-describedby')).toBe(false);
    expect(screen.getByText('Trust covers all tools until this session is recreated or its permissions change.')).toBeTruthy();
  });

  it.each([false, true])('preserves existing input focus when mounted (readOnly=%s)', (readOnly) => {
    const { rerender } = render(<><input aria-label="Message" />{null}</>);
    const input = screen.getByRole('textbox', { name: 'Message' });
    input.focus();
    rerender(<><input aria-label="Message" /><PermissionBanner
      permission={{ requestId: 1, title: 'Approve bash?', options: [
        { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
      ] }}
      onRespond={vi.fn()}
      readOnly={readOnly}
    /></>);
    expect(document.activeElement).toBe(input);
    expect(screen.getByRole('status').textContent).toContain('Approve bash?');
    if (readOnly) {
      expect(screen.queryByRole('button')).toBeNull();
      expect(screen.getByRole('status').textContent).toContain('Viewing only');
    } else {
      const allow = screen.getByRole('button', { name: 'Allow once' });
      expect(allow.tabIndex).toBe(0);
      allow.focus();
      expect(document.activeElement).toBe(allow);
    }
  });

  it('offers all four choices without approval shortcuts', () => {
    const onRespond = vi.fn();
    render(<PermissionBanner permission={{ requestId: 4, title: 'shell', options: [
      { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
      { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
      { optionId: 'tool', kind: 'allow_always', name: 'Always allow this tool' },
      { optionId: 'session', kind: 'allow_session', name: 'Trust all tools for this session' },
    ] }} onRespond={onRespond} />);
    for (const [name, id] of [['Deny', 'deny'], ['Allow once', 'once'], ['Always allow this tool in this chat', 'tool'], ['Trust all tools for this session', 'session']]) {
      fireEvent.click(screen.getByRole('button', { name }));
      expect(onRespond).toHaveBeenLastCalledWith(id);
    }
    onRespond.mockClear();
    fireEvent.keyDown(document, { key: 'Enter', metaKey: true });
    fireEvent.keyDown(document, { key: 'Enter', metaKey: true, shiftKey: true });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onRespond).not.toHaveBeenCalled();
  });

  it('does not allow tool trust when no stable tool identity is available', () => {
    const onRespond = vi.fn();
    render(<PermissionBanner permission={{ requestId: 4, title: 'Run command', options: [
      { optionId: 'tool', kind: 'allow_always', name: 'Always allow this tool', disabled: true },
    ] }} onRespond={onRespond} />);
    expect((screen.getByRole('button', { name: /^Always allow this tool/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Always allow this tool in this chat' }));
    expect(onRespond).not.toHaveBeenCalled();
  });
  it('names the answers of Michi\'s own prompts (Pi\'s follow-up approval), and keeps a runtime\'s by kind', () => {
    const onRespond = vi.fn();
    const { unmount } = render(<PermissionBanner permission={{ requestId: 5, title: 'Send a message to "Worker"?', source: 'michi_policy', options: [
      { optionId: 'reject_once', kind: 'reject_once', name: "Don't send" },
      { optionId: 'allow_once', kind: 'allow_once', name: 'Send' },
      { optionId: 'allow_always', kind: 'allow_always', name: 'Send, and stop asking for this conversation' },
    ] }} onRespond={onRespond} />);
    expect(labels()).toEqual(['Send', "Don't send", 'Send, and stop asking for this conversation']);
    fireEvent.click(screen.getByRole('button', { name: 'Send, and stop asking for this conversation' }));
    expect(onRespond).toHaveBeenLastCalledWith('allow_always');
    unmount();

    // Michi's ordinary tool approval: a name that is only the kind's label in other case reads as the label.
    const ordinary = render(<PermissionBanner permission={{ requestId: 6, title: 'shell', source: 'michi_policy', options: [
      { optionId: 'reject_once', kind: 'reject_once', name: 'Deny' },
      { optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' },
    ] }} onRespond={vi.fn()} />);
    expect(labels()).toEqual(['Allow once', 'Deny']);
    ordinary.unmount();

    // A runtime's own names stay by kind.
    render(<PermissionBanner permission={{ requestId: 7, title: 'Approve bash?', source: 'codex_approval', options: [
      { optionId: 'no', kind: 'reject_once', name: 'No, and tell Codex what to do differently' },
      { optionId: 'yes', kind: 'allow_once', name: 'Yes' },
    ] }} onRespond={vi.fn()} />);
    expect(labels()).toEqual(['Allow once', 'Deny']);
  });

  it('on the phone keeps the desktop\'s order, words and weights, whatever order the runtime sent', () => {
    layout.phone = true;
    render(<PermissionBanner permission={{ requestId: 8, title: 'shell', options: [
      { optionId: 'never', kind: 'reject_always', name: 'Never' },
      { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
      { optionId: 'tool', kind: 'allow_always', name: 'Always allow this tool' },
      { optionId: 'once', kind: 'allow_once', name: 'Allow once' },
    ] }} onRespond={vi.fn()} />);
    expect(screen.getAllByRole('button').map((button) => [button.textContent, button.className])).toEqual([
      ['Allow once', 'ui-btn ui-btn--primary ui-btn--decision t-permission-decision t-permission-decision--primary'],
      ['Deny', 'ui-btn ui-btn--decision t-permission-decision t-permission-decision--secondary'],
      ['Never allow', 'ui-btn ui-btn--ghost ui-btn--decision t-permission-decision t-permission-decision--lasting'],
      ['Always allow this tool in this chat', 'ui-btn ui-btn--ghost ui-btn--decision t-permission-decision t-permission-decision--lasting'],
    ]);
    // Still nothing takes the focus by itself (UX-AG-02).
    expect(document.activeElement).toBe(document.body);
  });

  it('renders Codex approval source', () => {
    render(
      <PermissionBanner
        permission={{
          requestId: 1,
          title: 'Approve bash?',
          options: [{ optionId: 'allow_once', name: 'Allow', kind: 'allow_once' }],
          source: 'codex_approval',
        }}
        onRespond={vi.fn()}
      />,
    );
    expect(screen.getByTestId('permission-source').textContent).toBe('Codex approval');
  });

  it('heads the request with no mark, read as Waiting for you once', () => {
    render(<PermissionBanner permission={{ title: 'Push the branch', options: [{ optionId: 'once', kind: 'allow_once', name: 'Allow once' }] }} onRespond={vi.fn()} />);
    const head = screen.getByRole('status');
    expect(head.querySelector('svg')).toBeNull();
    expect(head.textContent!.match(/Waiting for you/g)).toHaveLength(1);
  });
});
