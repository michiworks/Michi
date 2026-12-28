import { CHAT_SETTINGS_CHANGED_EVENT } from 'michi-shared';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PREFS, PREFS_KEY, PrefsProvider, usePrefs, type Prefs } from './prefs';

const api = vi.hoisted(() => ({ fetchPrefs: vi.fn(), savePrefs: vi.fn() }));
vi.mock('../services/api', () => api);

// GET /prefs always carries the backend's permission settings.
const PERMISSIONS = { globalPermissions: false, permissionMode: 'ask', permissionApproveForMe: false, bypassPermissions: false };

let current: Prefs | undefined;
let setPref: ReturnType<typeof usePrefs>['setPref'];
let saveServerPref: ReturnType<typeof usePrefs>['saveServerPref'];
let saveServerText: ReturnType<typeof usePrefs>['saveServerText'];
function Probe() {
  const context = usePrefs();
  current = context.prefs;
  setPref = context.setPref;
  saveServerPref = context.saveServerPref;
  saveServerText = context.saveServerText;
  return null;
}
const mount = () => render(<PrefsProvider><Probe /></PrefsProvider>);
const answered = () => act(async () => {});
const debounce = (ms = 500) => act(async () => { vi.advanceTimersByTime(ms); });
const stored = () => localStorage.getItem(PREFS_KEY);

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  current = undefined;
  api.savePrefs.mockResolvedValue({ conflicts: {} });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("a browser without its own prefs (a new port, the phone's tunnel)", () => {
  it('drops the retired Code blocks, Code wrap, Corner radius and Sidebar row style values a backend still holds', async () => {
    api.fetchPrefs.mockResolvedValue({ codeBlockStyle: 'hairline', codeWrap: true, cornerRadius: 8, sidebarRowStyle: 'classic', trashTTLDays: 0 });
    await act(async () => { mount(); });
    expect(current).toMatchObject({ trashTTLDays: 0 });
    for (const key of ['codeBlockStyle', 'codeWrap', 'cornerRadius', 'sidebarRowStyle']) expect(current).not.toHaveProperty(key);
  });

  it('drops the retired Pane dividers value, and the terminalRules it came from, that a backend still holds', async () => {
    api.fetchPrefs.mockResolvedValue({ paneRules: false, terminalRules: { panes: false }, trashTTLDays: 0 });
    await act(async () => { mount(); });
    expect(current).toMatchObject({ trashTTLDays: 0 });
    for (const key of ['paneRules', 'terminalRules']) expect(current).not.toHaveProperty(key);
  });

  it('drops the retired Digest switch that a backend still holds', async () => {
    api.fetchPrefs.mockResolvedValue({ digestEnabled: true, trashTTLDays: 0 });
    await act(async () => { mount(); });
    expect(current).toMatchObject({ trashTTLDays: 0 });
    expect(current).not.toHaveProperty('digestEnabled');
  });

  it("starts from the backend's Settings, trash retention included", async () => {
    api.fetchPrefs.mockResolvedValue({ trashTTLDays: 0, paneWidthMode: 'fixed', focusDim: 8, homeRecommendations: false });
    await act(async () => { mount(); });
    expect(current).toMatchObject({ trashTTLDays: 0, paneWidthMode: 'fixed', focusDim: 8, homeRecommendations: false });
  });

  it('saves nothing before the backend answers, so a slow answer is not overwritten with defaults', async () => {
    vi.useFakeTimers();
    let answer!: (prefs: Record<string, unknown>) => void;
    api.fetchPrefs.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    mount();
    await debounce(2000);
    window.dispatchEvent(new Event('beforeunload'));
    expect(api.savePrefs).not.toHaveBeenCalled();
    expect(stored()).toBeNull();

    await act(async () => { answer({ trashTTLDays: 0, ...PERMISSIONS }); });
    await debounce();
    expect(JSON.parse(stored()!).trashTTLDays).toBe(0);
    expect(api.savePrefs).not.toHaveBeenCalled();
  });

  it('keeps a change made while the backend has not answered, and sends it once it has', async () => {
    vi.useFakeTimers();
    let answer!: (prefs: Record<string, unknown>) => void;
    api.fetchPrefs.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    mount();
    act(() => setPref('trashTTLDays', 90));
    await debounce();
    expect(JSON.parse(stored()!).trashTTLDays).toBe(90);
    expect(api.savePrefs).not.toHaveBeenCalled();

    await act(async () => { answer({ trashTTLDays: 0, focusDim: 8, ...PERMISSIONS }); });
    await debounce();
    expect(current).toMatchObject({ trashTTLDays: 90, focusDim: 8 });
    expect(api.savePrefs.mock.calls).toEqual([[{ edits: { trashTTLDays: 90 }, base: { trashTTLDays: 0 } }]]);
  });

  it('sends no defaults when the backend cannot be read, and keeps no copy, so the next load reads it again', async () => {
    vi.useFakeTimers();
    api.fetchPrefs.mockResolvedValue(null);
    const view = mount();
    await answered();
    await debounce(2000);
    window.dispatchEvent(new Event('beforeunload'));
    expect(api.savePrefs).not.toHaveBeenCalled();
    expect(stored()).toBeNull();
    view.unmount();

    api.fetchPrefs.mockResolvedValue({ trashTTLDays: 0, ...PERMISSIONS });
    mount();
    await answered();
    expect(current?.trashTTLDays).toBe(0);
  });

  it('still saves what the user changes there, sending only that', async () => {
    vi.useFakeTimers();
    api.fetchPrefs.mockResolvedValue(null);
    mount();
    await answered();
    act(() => setPref('trashTTLDays', 90));
    await debounce();
    expect(api.savePrefs.mock.calls).toEqual([[{ edits: { trashTTLDays: 90 }, base: { trashTTLDays: 30 } }]]);
    expect(JSON.parse(stored()!).trashTTLDays).toBe(90);
  });
});

describe("a browser with its own prefs, which only caches the backend's", () => {
  it("takes the backend's Settings over its copy, trash retention included, and keeps its per-device prefs", async () => {
    vi.useFakeTimers();
    localStorage.setItem(PREFS_KEY, JSON.stringify({ ...DEFAULT_PREFS, trashTTLDays: 30, terminalPalette: 'bone', reduceMotion: true, sidebarCollapsed: true }));
    api.fetchPrefs.mockResolvedValue({ trashTTLDays: 0, terminalPalette: 'monokai', ...PERMISSIONS });
    mount();
    await answered();
    await debounce();
    expect(current).toMatchObject({ trashTTLDays: 0, terminalPalette: 'monokai', reduceMotion: true, sidebarCollapsed: true });
    expect(JSON.parse(stored()!)).toMatchObject({ trashTTLDays: 0, terminalPalette: 'monokai' });
    expect(api.savePrefs).not.toHaveBeenCalled();
  });

  it('gives the backend the server prefs it lacks from its copy, but not untouched defaults', async () => {
    vi.useFakeTimers();
    localStorage.setItem(PREFS_KEY, JSON.stringify({ ...DEFAULT_PREFS, trashTTLDays: 0, paneWidthMode: 'fixed', terminalPalette: 'bone' }));
    api.fetchPrefs.mockResolvedValue({ terminalPalette: 'monokai', ...PERMISSIONS });
    mount();
    await answered();
    await debounce();
    // Seeds: written only while the backend still lacks them.
    expect(api.savePrefs.mock.calls).toEqual([[{ seeds: { trashTTLDays: 0, paneWidthMode: 'fixed' } }]]);
    expect(current).toMatchObject({ trashTTLDays: 0, paneWidthMode: 'fixed', terminalPalette: 'monokai' });
  });

  it('sends a cached value changed here before it went to the backend as the change it is', async () => {
    vi.useFakeTimers();
    localStorage.setItem(PREFS_KEY, JSON.stringify({ ...DEFAULT_PREFS, trashTTLDays: 0 }));
    api.fetchPrefs.mockResolvedValue({ ...PERMISSIONS });
    mount();
    await answered();
    act(() => setPref('trashTTLDays', 90));
    await debounce();
    expect(api.savePrefs.mock.calls).toEqual([[{ edits: { trashTTLDays: 90 }, base: { trashTTLDays: 30 } }]]);
  });

  it('keeps a change made before the backend answers, and sends it', async () => {
    vi.useFakeTimers();
    localStorage.setItem(PREFS_KEY, JSON.stringify({ ...DEFAULT_PREFS, trashTTLDays: 30 }));
    let answer!: (prefs: Record<string, unknown>) => void;
    api.fetchPrefs.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    mount();
    act(() => setPref('trashTTLDays', 90));
    await act(async () => { answer({ trashTTLDays: 0, terminalPalette: 'monokai', ...PERMISSIONS }); });
    await debounce();
    expect(current).toMatchObject({ trashTTLDays: 90, terminalPalette: 'monokai' });
    expect(api.savePrefs.mock.calls).toEqual([[{ edits: { trashTTLDays: 90 }, base: { trashTTLDays: 0 } }]]);
  });

  it('keeps using its copy when the backend cannot be read', async () => {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ trashTTLDays: 0, terminalPalette: 'bone' }));
    api.fetchPrefs.mockResolvedValue(null);
    await act(async () => { mount(); });
    expect(current).toMatchObject({ trashTTLDays: 0, terminalPalette: 'bone' });
  });
});

describe('saving to the backend', () => {
  it('sends only the server prefs that changed', async () => {
    vi.useFakeTimers();
    api.fetchPrefs.mockResolvedValue({ trashTTLDays: 0, terminalPalette: 'bone', ...PERMISSIONS });
    mount();
    await answered();
    act(() => { setPref('trashTTLDays', 90); setPref('sidebarCollapsed', true); });
    await debounce();
    expect(api.savePrefs.mock.calls).toEqual([[{ edits: { trashTTLDays: 90 }, base: { trashTTLDays: 0 } }]]);
    expect(JSON.parse(stored()!)).toMatchObject({ trashTTLDays: 90, sidebarCollapsed: true, terminalPalette: 'bone' });
  });

  it('sends a change again with the next one when its save failed, as an automatic resend', async () => {
    vi.useFakeTimers();
    api.fetchPrefs.mockResolvedValue({ ...PERMISSIONS });
    api.savePrefs.mockResolvedValueOnce(null);
    mount();
    await answered();
    act(() => setPref('trashTTLDays', 90));
    await debounce();
    act(() => setPref('focusDim', 8));
    await debounce();
    expect(api.savePrefs.mock.calls).toEqual([
      [{ edits: { trashTTLDays: 90 }, base: { trashTTLDays: 30 } }],
      [{ edits: { focusDim: 8 }, auto: { trashTTLDays: 90 }, base: { trashTTLDays: 30, focusDim: 20 } }],
    ]);
  });

  it('shows what the backend holds when a resend or a seed was not taken, and does not send it again', async () => {
    vi.useFakeTimers();
    localStorage.setItem(PREFS_KEY, JSON.stringify({ ...DEFAULT_PREFS, paneWidthMode: 'fixed' }));
    api.fetchPrefs.mockResolvedValue({ ...PERMISSIONS });
    api.savePrefs.mockResolvedValueOnce(null);
    mount();
    await answered();
    act(() => setPref('trashTTLDays', 90));
    await debounce();
    // Meanwhile another window set both.
    api.savePrefs.mockResolvedValueOnce({ conflicts: { trashTTLDays: 7, paneWidthMode: 'half' } });
    act(() => setPref('focusDim', 8));
    await debounce();
    expect(api.savePrefs.mock.calls[1]).toEqual([
      { edits: { focusDim: 8 }, auto: { trashTTLDays: 90 }, seeds: { paneWidthMode: 'fixed' }, base: { trashTTLDays: 30, focusDim: 20 } },
    ]);
    expect(current).toMatchObject({ trashTTLDays: 7, paneWidthMode: 'half', focusDim: 8 });
    await debounce();
    expect(api.savePrefs).toHaveBeenCalledTimes(2);
  });

  it('keeps a change made here after a save that was not taken', async () => {
    vi.useFakeTimers();
    api.fetchPrefs.mockResolvedValue({ ...PERMISSIONS });
    let answer!: (outcome: unknown) => void;
    api.savePrefs.mockResolvedValueOnce(null).mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    mount();
    await answered();
    act(() => setPref('trashTTLDays', 90));
    await debounce();
    act(() => setPref('focusDim', 8));
    await debounce();
    act(() => setPref('trashTTLDays', 60));
    await act(async () => { answer({ conflicts: { trashTTLDays: 7 } }); });
    expect(current?.trashTTLDays).toBe(60);
    await debounce();
    expect(api.savePrefs.mock.calls[2]).toEqual([{ edits: { trashTTLDays: 60 }, base: { trashTTLDays: 7 } }]);
  });

  it('shows a pref saved at once only after the backend took it, and does not send it again', async () => {
    vi.useFakeTimers();
    api.fetchPrefs.mockResolvedValue({ ...PERMISSIONS });
    mount();
    await answered();
    api.savePrefs.mockResolvedValueOnce(null);
    await act(async () => { expect(await saveServerPref('enableAgentRuns', true)).toBe(false); });
    expect(current?.enableAgentRuns).toBe(false);
    await act(async () => { expect(await saveServerPref('enableAgentRuns', true)).toBe(true); });
    expect(current?.enableAgentRuns).toBe(true);
    await debounce();
    const write = { edits: { enableAgentRuns: true }, base: { enableAgentRuns: false } };
    expect(api.savePrefs.mock.calls).toEqual([[write], [write]]);
  });

  it('shows a text saved elsewhere instead of overwriting it, and replaces it on the next save', async () => {
    vi.useFakeTimers();
    api.fetchPrefs.mockResolvedValue({ userInstructions: 'Reply in Chinese.', ...PERMISSIONS });
    mount();
    await answered();
    api.savePrefs.mockResolvedValueOnce({ conflicts: { userInstructions: 'Lead with the conclusion.' } });
    await act(async () => { expect(await saveServerText('userInstructions', 'Be brief.')).toBe('changed'); });
    expect(current?.userInstructions).toBe('Lead with the conclusion.');
    await act(async () => { expect(await saveServerText('userInstructions', 'Be brief.')).toBe('saved'); });
    expect(current?.userInstructions).toBe('Be brief.');
    expect(api.savePrefs.mock.calls).toEqual([
      [{ edits: { userInstructions: 'Be brief.' }, base: { userInstructions: 'Reply in Chinese.' } }],
      [{ edits: { userInstructions: 'Be brief.' }, base: { userInstructions: 'Lead with the conclusion.' } }],
    ]);
    await debounce();
    expect(api.savePrefs).toHaveBeenCalledTimes(2);
  });
});

it('applies an agent text-size change in an open window and keeps a pending manual edit', async () => {
  vi.useFakeTimers();
  api.fetchPrefs.mockResolvedValue({ messageFontSize: 16, ...PERMISSIONS });
  await act(async () => { mount(); });
  api.fetchPrefs.mockResolvedValue({ messageFontSize: 18, ...PERMISSIONS });
  await act(async () => { window.dispatchEvent(new Event(CHAT_SETTINGS_CHANGED_EVENT)); });
  expect(current?.messageFontSize).toBe(18);
  expect(document.documentElement.style.getPropertyValue('--message-body-size-base')).toBe('18px');
  await debounce();
  expect(api.savePrefs).not.toHaveBeenCalled();
  act(() => setPref('messageFontSize', 14));
  api.fetchPrefs.mockResolvedValue({ messageFontSize: 15, ...PERMISSIONS });
  await act(async () => { window.dispatchEvent(new Event(CHAT_SETTINGS_CHANGED_EVENT)); });
  expect(current?.messageFontSize).toBe(14);
  await debounce();
  expect(api.savePrefs).toHaveBeenCalledWith({ edits: { messageFontSize: 14 }, base: { messageFontSize: 15 } });
});

it('re-reads an agent change delivered while initial preference hydration was pending', async () => {
  let firstAnswer!: (prefs: Record<string, unknown>) => void;
  api.fetchPrefs.mockReturnValueOnce(new Promise(resolve => { firstAnswer = resolve; }));
  api.fetchPrefs.mockResolvedValue({ messageFontSize: 18, ...PERMISSIONS });
  mount();
  act(() => { window.dispatchEvent(new Event(CHAT_SETTINGS_CHANGED_EVENT)); });
  await act(async () => { firstAnswer({ messageFontSize: 16, ...PERMISSIONS }); });
  expect(current?.messageFontSize).toBe(18);
  expect(api.savePrefs).not.toHaveBeenCalled();
});

describe('server prefs changed outside this window (another machine\'s settings merged in)', () => {
  const told = () => act(async () => { window.dispatchEvent(new Event(CHAT_SETTINGS_CHANGED_EVENT)); });

  it('takes every one this window has not changed, and sends none back', async () => {
    vi.useFakeTimers();
    api.fetchPrefs.mockResolvedValue({ terminalPalette: 'slate', userInstructions: 'Reply in Chinese.', focusDim: 8, ...PERMISSIONS });
    mount();
    await answered();
    api.fetchPrefs.mockResolvedValue({ terminalPalette: 'bone', userInstructions: 'Lead with the conclusion.', focusDim: 8, ...PERMISSIONS });
    await told();
    expect(current).toMatchObject({ terminalPalette: 'bone', userInstructions: 'Lead with the conclusion.', focusDim: 8 });
    expect(document.documentElement.getAttribute('data-terminal-palette')).toBe('bone');
    await debounce();
    expect(api.savePrefs).not.toHaveBeenCalled();
  });

  it('keeps a change made here and not saved yet, and sends it over the value now held', async () => {
    vi.useFakeTimers();
    api.fetchPrefs.mockResolvedValue({ terminalPalette: 'slate', userInstructions: 'Reply in Chinese.', ...PERMISSIONS });
    mount();
    await answered();
    act(() => setPref('terminalPalette', 'monokai'));
    api.fetchPrefs.mockResolvedValue({ terminalPalette: 'bone', userInstructions: 'Lead with the conclusion.', ...PERMISSIONS });
    await told();
    expect(current).toMatchObject({ terminalPalette: 'monokai', userInstructions: 'Lead with the conclusion.' });
    await debounce();
    expect(api.savePrefs.mock.calls).toEqual([[{ edits: { terminalPalette: 'monokai' }, base: { terminalPalette: 'bone' } }]]);
  });

  it('takes the held value over one whose save did not get through, and does not send that again', async () => {
    vi.useFakeTimers();
    api.fetchPrefs.mockResolvedValue({ focusDim: 20, ...PERMISSIONS });
    api.savePrefs.mockResolvedValueOnce(null);
    mount();
    await answered();
    act(() => setPref('focusDim', 8));
    await debounce();
    api.fetchPrefs.mockResolvedValue({ focusDim: 12, ...PERMISSIONS });
    await told();
    expect(current?.focusDim).toBe(12);
    act(() => setPref('trashTTLDays', 90));
    await debounce();
    expect(api.savePrefs.mock.calls[1]).toEqual([{ edits: { trashTTLDays: 90 }, base: { trashTTLDays: 30 } }]);
  });

  it('reads again when a save of this window settled while it was reading', async () => {
    vi.useFakeTimers();
    api.fetchPrefs.mockResolvedValue({ terminalPalette: 'slate', ...PERMISSIONS });
    mount();
    await answered();
    let answer!: (prefs: Record<string, unknown>) => void;
    api.fetchPrefs.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    act(() => setPref('terminalPalette', 'bone'));
    act(() => { window.dispatchEvent(new Event(CHAT_SETTINGS_CHANGED_EVENT)); });
    await debounce();
    expect(api.savePrefs).toHaveBeenCalledTimes(1);
    // The answer from before the save landed, then what the backend holds now.
    api.fetchPrefs.mockResolvedValue({ terminalPalette: 'bone', ...PERMISSIONS });
    await act(async () => { answer({ terminalPalette: 'slate', ...PERMISSIONS }); });
    expect(current?.terminalPalette).toBe('bone');
    expect(api.fetchPrefs).toHaveBeenCalledTimes(3);
  });
});

it('applies a newly agent-writable composer size live without resaving it', async () => {
  vi.useFakeTimers();
  api.fetchPrefs.mockResolvedValue({ composerFontSize: 14.5, ...PERMISSIONS });
  await act(async () => { mount(); });
  api.fetchPrefs.mockResolvedValue({ composerFontSize: 18, ...PERMISSIONS });
  await act(async () => { window.dispatchEvent(new Event(CHAT_SETTINGS_CHANGED_EVENT)); });
  expect(current?.composerFontSize).toBe(18);
  expect(document.documentElement.style.getPropertyValue('--composer-body-size')).toBe('18px');
  await debounce();
  expect(api.savePrefs).not.toHaveBeenCalled();
});
