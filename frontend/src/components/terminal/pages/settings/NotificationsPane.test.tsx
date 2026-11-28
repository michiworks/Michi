import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BackgroundServiceStatus, DesktopResidency, DesktopResidencyPatch } from 'michi-shared';
import { resetCompanionStoreForTests } from '../../../../state/companion/companionStore';
import { companionSnapshot } from '../../../../test/companionFixtures';
import { NotificationsPane } from './NotificationsPane';
import { HIDE_DOCK_LABEL, KEEP_RUNNING_LABEL, OPEN_AT_LOGIN_LABEL, TRAY_LABEL, TRAY_SECTION_TITLE } from './residencyCopy';
import { SettingsLayoutContext, SettingsOpenContext } from './settingsPhone';

const mocks = vi.hoisted(() => ({ setPref: vi.fn() }));
vi.mock('../../../../state/prefs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../state/prefs')>();
  return { ...actual, usePrefs: () => ({ prefs: { ...actual.DEFAULT_PREFS, notifications: 'approval-only' as const }, setPref: mocks.setPref }) };
});

const setting = (supported: boolean, enabled: boolean) => ({ supported, enabled });

/** A desktop bridge with the residency calls and the background service, as Electron main answers them. */
function desktop(residency: DesktopResidency, service: BackgroundServiceStatus | null) {
  let current = residency;
  let status = service;
  const bridge = {
    chooseFolder: vi.fn(), saveMarkdown: vi.fn(),
    getResidency: vi.fn(async () => current),
    setResidency: vi.fn(async (patch: DesktopResidencyPatch) => {
      current = {
        ...current,
        tray: patch.tray === undefined ? current.tray : { ...current.tray, enabled: patch.tray },
        hideDock: patch.hideDock === undefined ? current.hideDock : { ...current.hideDock, enabled: patch.hideDock },
        openAtLogin: patch.openAtLogin === undefined ? current.openAtLogin : { ...current.openAtLogin, enabled: patch.openAtLogin },
      };
      return current;
    }),
    ...(status ? {
      getBackgroundServiceStatus: vi.fn(async () => status!),
      setBackgroundServiceEnabled: vi.fn(async (enabled: boolean) => { status = { ...status!, enabled, running: enabled }; return status; }),
    } : {}),
  };
  (window as unknown as { electron?: unknown }).electron = bridge;
  return bridge;
}

const MAC: DesktopResidency = { tray: setting(true, true), hideDock: setting(true, false), openAtLogin: setting(false, false) };
const SERVICE: BackgroundServiceStatus = { supported: true, enabled: false, running: false, port: null };
const section = (name: string) => screen.getByRole('region', { name });

beforeEach(() => {
  mocks.setPref.mockReset();
  const snapshot = companionSnapshot();
  resetCompanionStoreForTests({ snapshot: { ...snapshot, settings: { ...snapshot.settings, displayName: 'Robin' } } });
});
afterEach(() => {
  delete (window as unknown as { electron?: unknown }).electron;
  resetCompanionStoreForTests();
});

describe('Settings › Notifications', () => {
  it('sets the one level for every notification, Robin\'s included, from one select with what each level means behind its “?”', () => {
    const open = vi.fn();
    render(<SettingsOpenContext.Provider value={open}><NotificationsPane /></SettingsOpenContext.Provider>);
    const chat = section('Notifications');
    const level = within(chat).getByRole('combobox', { name: 'Notify me' }) as HTMLSelectElement;
    expect(level.value).toBe('approval-only');
    expect(Array.from(level.options).map((option) => option.textContent)).toEqual(['All', 'Only when something needs me', 'Off']);
    fireEvent.change(level, { target: { value: 'all' } });
    expect(mocks.setPref).toHaveBeenCalledWith('notifications', 'all');
    const tips = within(chat).getAllByRole('button', { name: 'More about this setting' });
    fireEvent.click(tips[0]!);
    expect(chat.textContent).toContain('One level for every notification: your conversations, Robin, scheduled jobs and agent runs, windows open or closed. '
      + 'All: also when a conversation or a scheduled job with Notify finishes, and Michi’s updates. '
      + 'Only when something needs me: approvals, questions, what needs you in Today, and a task of yours that failed.');
    // Sounds, named as Settings search names it.
    expect(within(chat).getByRole('switch', { name: 'Notification sounds' })).toBeTruthy();
    expect(within(chat).getByText('Sounds')).toBeTruthy();
    expect(open).not.toHaveBeenCalled();
  });

  it('says the section is the desktop app’s outside it, and leaves it out on a phone', () => {
    const view = render(<NotificationsPane />);
    expect(within(section(TRAY_SECTION_TITLE)).getByText('Available in the Michi desktop app.')).toBeTruthy();
    view.unmount();
    render(<SettingsLayoutContext.Provider value="phone"><NotificationsPane /></SettingsLayoutContext.Provider>);
    expect(screen.queryByRole('region', { name: TRAY_SECTION_TITLE })).toBeNull();
  });

  it('keeps Michi in the menu bar and hides the Dock only while it does; Keep Michi running after you quit is on Settings › Machines', async () => {
    const bridge = desktop(MAC, SERVICE);
    render(<NotificationsPane />);
    const closed = section(TRAY_SECTION_TITLE);
    const tray = await within(closed).findByRole('switch', { name: TRAY_LABEL });
    expect(tray.getAttribute('aria-checked')).toBe('true');
    const dock = within(closed).getByRole('switch', { name: HIDE_DOCK_LABEL });
    expect(dock.getAttribute('aria-checked')).toBe('false');
    expect(dock).toHaveProperty('disabled', false);
    // Open at login is a Windows setting.
    expect(within(closed).queryByText(OPEN_AT_LOGIN_LABEL)).toBeNull();

    fireEvent.click(tray);
    await waitFor(() => expect(bridge.setResidency).toHaveBeenCalledWith({ tray: false }));
    await waitFor(() => expect(within(closed).getByRole('switch', { name: HIDE_DOCK_LABEL })).toHaveProperty('disabled', true));
    expect(closed.textContent).toContain(`Needs “${TRAY_LABEL}”.`);
    expect(screen.queryByText(KEEP_RUNNING_LABEL)).toBeNull();
    expect(bridge.getBackgroundServiceStatus).not.toHaveBeenCalled();
  });

  it('offers Open at login where the install can, says why the icon can’t stay, and shows a failed change', async () => {
    const bridge = desktop({
      tray: setting(false, false), hideDock: setting(false, false), openAtLogin: setting(true, false), reason: 'Not available in a development build.',
    }, null);
    bridge.setResidency.mockRejectedValueOnce(new Error("Error invoking remote method 'desktop:setResidency': Error: Login items are managed by policy"));
    render(<NotificationsPane />);
    const closed = section(TRAY_SECTION_TITLE);
    const login = await within(closed).findByRole('switch', { name: OPEN_AT_LOGIN_LABEL });
    expect(closed.textContent).toContain('Not available in a development build.');
    expect(within(closed).queryByRole('switch', { name: TRAY_LABEL })).toBeNull();
    expect(within(closed).queryByText(HIDE_DOCK_LABEL)).toBeNull();
    await act(async () => { fireEvent.click(login); });
    expect(bridge.setResidency).toHaveBeenCalledWith({ openAtLogin: true });
    expect((await within(closed).findByRole('alert')).textContent).toBe('Login items are managed by policy');
  });
});
