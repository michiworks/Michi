import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SettingsPageLabelContext } from './settingsPhone';
import { SettingsNavRow, SettingsRow, SettingsSection } from './SettingsSection';

const repeats = (name: string) => screen.getByRole('region', { name }).hasAttribute('data-title-repeats');

describe('SettingsSection', () => {
  it('does not show a title that repeats the page’s, or its first row’s, and keeps it as the group’s name', () => {
    render(
      <SettingsPageLabelContext.Provider value="Notifications">
        <SettingsSection title="Notifications"><SettingsRow label="Sounds" /></SettingsSection>
        <SettingsSection title="Name"><SettingsRow label="Name" /></SettingsSection>
        <SettingsSection title="Check-ins"><SettingsRow label="Check-ins" /><SettingsRow label="Morning brief" /></SettingsSection>
        <SettingsSection title="Watching"><SettingsRow label="Email" /></SettingsSection>
      </SettingsPageLabelContext.Provider>,
    );
    expect(repeats('Notifications')).toBe(true);
    expect(repeats('Name')).toBe(true);
    // More rows after it: the name would still be read twice in a row.
    expect(repeats('Check-ins')).toBe(true);
    expect(repeats('Watching')).toBe(false);
  });

  it('shows every title outside a Settings page', () => {
    render(<SettingsSection title="Notifications"><SettingsRow label="Sounds" /></SettingsSection>);
    expect(repeats('Notifications')).toBe(false);
  });
});

it('omits a body when conditional children are all absent', () => {
  const { container } = render(<SettingsRow label="Agent Runs">{[false, false]}</SettingsRow>);
  expect(container.querySelector('.settings-row__body')).toBeNull();
});

it('keeps the dependent control and explains why it is disabled', () => {
  const { container } = render(<SettingsRow label="Watching" disabled reason="Needs Agent Runs" status="On"
    control={<input defaultValue="2 minutes" />} />);
  expect(container.querySelector('.settings-row')?.hasAttribute('data-disabled')).toBe(true);
  const control = screen.getByDisplayValue('2 minutes');
  expect(control.parentElement?.hasAttribute('inert')).toBe(true);
  expect(control.previousElementSibling).toBe(screen.getByText('On'));
  expect(screen.getByText('Needs Agent Runs')).toBeTruthy();
});

it('opens through a native keyboard-activatable button and keeps its tip independent', () => {
  const onOpen = vi.fn();
  render(<SettingsNavRow label="Library" tip="Open saved skills" value="3 skills" onOpen={onOpen} />);
  const button = screen.getByRole('button', { name: 'Library' });
  expect(button.tagName).toBe('BUTTON');
  button.focus();
  expect(document.activeElement).toBe(button);
  fireEvent.click(screen.getByRole('button', { name: 'More about this setting' }));
  expect(onOpen).not.toHaveBeenCalled();
  fireEvent.click(button);
  expect(onOpen).toHaveBeenCalledTimes(1);
});
