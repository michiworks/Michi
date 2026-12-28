import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KeybindingOverrides } from 'michi-shared';
import { getElectron } from '../../../../lib/electronBridge';
import { resetCompanionStoreForTests } from '../../../../state/companion/companionStore';
import { companionSnapshot } from '../../../../test/companionFixtures';
import { PREFS_KEY, PrefsProvider, usePrefsContext, type Prefs } from '../../../../state/prefs';
import { resolveKeymap } from '../../../../state/keymap';
import { dictationShortcutConflict, ShortcutsPane } from './ShortcutsPane';

vi.mock('../../../../lib/platform', async (original) => ({ ...await original<typeof import('../../../../lib/platform')>(), IS_MAC: true }));
vi.mock('../../../../lib/electronBridge', () => ({ getElectron: vi.fn(() => null) }));

beforeEach(() => {
  localStorage.clear();
  vi.mocked(getElectron).mockReturnValue(null);
});

afterEach(() => resetCompanionStoreForTests());

function nameAgent(displayName: string) {
  const snapshot = companionSnapshot();
  resetCompanionStoreForTests({ snapshot: { ...snapshot, settings: { ...snapshot.settings, displayName } } });
}

const row = (label: string) => screen.getByText(label, { exact: true }).closest('.settings-row')! as HTMLElement;
const keysOf = (label: string) => {
  const keys = row(label).querySelector('.settings-shortcut-row__keys')!;
  return keys.tagName === 'BUTTON' ? keys.textContent : keys.getAttribute('aria-label');
};
const keyButton = (label: string) => within(row(label)).getByRole('button', { name: /shortcut|Press keys/ });

function PrefsProbe() {
  return <output data-testid="keybindings">{JSON.stringify(usePrefsContext()?.prefs.keybindings)}</output>;
}

function mount(prefs: Partial<Prefs> = {}) {
  localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  render(<PrefsProvider><ShortcutsPane /><PrefsProbe /></PrefsProvider>);
}

const overrides = (): KeybindingOverrides => JSON.parse(screen.getByTestId('keybindings').textContent!);
function record(label: string, key: string) {
  fireEvent.click(keyButton(label));
  fireEvent.keyDown(keyButton(label), { key: key.toLowerCase(), code: `Key${key}`, metaKey: true });
}

describe('Settings › Keyboard shortcuts', () => {
  it('lists ⌘J and ⇧⌘J by the agent’s name, and follows a rename', () => {
    render(<ShortcutsPane />);
    // Before a snapshot the agent has its default name.
    expect(keysOf('Open Michi')).toMatch(/^(⌘J|Ctrl\+J)$/);
    expect(keysOf('Michi: Today')).toMatch(/^(⇧⌘J|Ctrl\+Shift\+J)$/);
    act(() => nameAgent('Robin'));
    expect(screen.getByText('Open Robin')).toBeTruthy();
    expect(screen.getByText('Robin: Today')).toBeTruthy();
  });

  it('keeps slash commands, which are typed rather than pressed, in a group of their own', () => {
    render(<ShortcutsPane />);
    expect(screen.getByText('Fan out into branches').closest('.settings-section')!.querySelector('.settings-section__title')!.textContent).toBe('Slash commands');
    expect(keysOf('Close palette')).toBe('Esc');
  });

  it('says what Enter and Shift+Enter do in the composer’s blocks', () => {
    render(<ShortcutsPane />);
    expect(keysOf('Send message')).toMatch(/^(↵|Enter)$/);
    expect(keysOf('New line; continues a list, quote or code block')).toMatch(/^(⇧↵|Shift\+Enter)$/);
    expect(keysOf('New line in a code block')).toMatch(/^(↵|Enter)$/);
  });

  it('records a free key and resets it, with focus kept on the recorder', () => {
    mount();
    record('Map', 'G');
    expect(overrides()).toEqual({ 'nav.map': 'Mod+G' });
    expect(keyButton('Map').textContent).toBe('⌘G');
    expect(screen.getByText('1 changed')).toBeTruthy();
    fireEvent.click(within(row('Map')).getByRole('button', { name: 'Reset to ⌘M' }));
    expect(overrides()).toEqual({});
    expect(keyButton('Map').textContent).toBe('⌘M');
    expect(document.activeElement).toBe(keyButton('Map'));
    expect(screen.queryByText('1 changed')).toBeNull();
  });

  it('asks before replacing a held key, then reset takes the default back', () => {
    mount();
    record('Workspaces', 'M');
    expect(overrides()).toEqual({});
    expect(within(row('Workspaces')).getByRole('status').textContent).toContain('Map');
    fireEvent.click(screen.getByRole('button', { name: 'Replace' }));
    expect(overrides()).toEqual({ 'nav.workspaces': 'Mod+M', 'nav.map': null });
    expect(keyButton('Map').textContent).toBe('Add');
    expect(document.activeElement).toBe(keyButton('Workspaces'));
    fireEvent.click(within(row('Map')).getByRole('button', { name: 'Reset to ⌘M' }));
    expect(overrides()).toEqual({ 'nav.workspaces': null });
    expect(keyButton('Map').textContent).toBe('⌘M');
    expect(keyButton('Workspaces').textContent).toBe('Add');
    fireEvent.click(screen.getByRole('button', { name: 'Reset all' }));
    expect(overrides()).toEqual({});
    expect(keyButton('Workspaces').textContent).toBe('⌘O');
    expect(screen.queryByRole('button', { name: 'Reset all' })).toBeNull();
  });

  it('adds a key to an unbound command and resets it to no key', () => {
    mount();
    expect(keyButton('Map as doc').textContent).toBe('Add');
    record('Map as doc', 'G');
    expect(overrides()).toEqual({ 'nav.branches': 'Mod+G' });
    fireEvent.click(within(row('Map as doc')).getByRole('button', { name: 'Reset to no key' }));
    expect(overrides()).toEqual({});
    expect(keyButton('Map as doc').textContent).toBe('Add');
    expect(document.activeElement).toBe(keyButton('Map as doc'));
  });

  it('refuses reserved keys and clears the reason on the next recording', () => {
    mount();
    record('Map', 'C');
    expect(within(row('Map')).getByRole('alert').textContent).toContain('Copy');
    expect(overrides()).toEqual({});
    expect(keyButton('Map').textContent).toBe('⌘M');
    fireEvent.click(keyButton('Map'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('ignores modifiers, repeats and IME, and cancels on Escape or blur', () => {
    mount();
    fireEvent.click(keyButton('Map'));
    const button = keyButton('Map');
    fireEvent.keyDown(button, { key: 'Meta', code: 'MetaLeft', metaKey: true });
    fireEvent.keyDown(button, { key: 'g', code: 'KeyG', metaKey: true, repeat: true });
    fireEvent.keyDown(button, { key: 'g', code: 'KeyG', metaKey: true, isComposing: true });
    expect(button.textContent).toBe('Press keys…');
    expect(overrides()).toEqual({});
    fireEvent.keyDown(button, { key: 'Escape', code: 'Escape' });
    expect(button.textContent).toBe('⌘M');
    fireEvent.click(button);
    fireEvent.blur(button);
    expect(button.textContent).toBe('⌘M');
    record('Workspaces', 'M');
    fireEvent.keyDown(keyButton('Workspaces'), { key: 'Escape', code: 'Escape' });
    expect(screen.queryByRole('button', { name: 'Replace' })).toBeNull();
    expect(overrides()).toEqual({});
  });

  it('marks browser-owned keys only outside the desktop app', () => {
    const view = render(<ShortcutsPane />);
    expect(within(row('New pane')).getByText('A browser tab keeps this key')).toBeTruthy();
    view.unmount();
    vi.mocked(getElectron).mockReturnValue({} as NonNullable<ReturnType<typeof getElectron>>);
    render(<ShortcutsPane />);
    expect(screen.queryByText('A browser tab keeps this key')).toBeNull();
  });

  it('refuses the current Dictate chord when assigning a command', () => {
    mount({ dictationShortcut: { key: 'Meta+KeyG', mode: 'hold' } });
    record('Map', 'G');
    expect(within(row('Map')).getByRole('alert').textContent).toContain('Dictate');
    expect(overrides()).toEqual({});
  });
});


describe('Dictate settings', () => {
  it.each([
    ['Meta+KeyK', 'Open command palette'], ['Meta+Shift+KeyH', 'Home'], ['Alt+Enter', 'Steer'],
    ['Ctrl+Tab', 'Cycle'], ['Ctrl+Space', 'input sources'], ['Ctrl+Alt+Space', 'input sources'],
    ['Enter', 'Send message'], ['Escape', 'reserved'], ['Tab', 'reserved'], ['Space', 'reserved'],
    ['KeyV', 'modifier'], ['Digit8', 'modifier'],
  ])('explains why %s is unavailable', (key, reason) => {
    expect(dictationShortcutConflict(key, resolveKeymap({}), 'Michi')).toContain(reason);
  });

  it('checks the current keymap when recording Dictate, including a renamed command', () => {
    mount({ keybindings: { 'companion.ask': 'Mod+G' } });
    act(() => nameAgent('Robin'));
    fireEvent.click(screen.getByRole('button', { name: /Record dictation shortcut/ }));
    fireEvent.keyDown(screen.getByRole('button', { name: 'Press keys…' }), { code: 'KeyG', metaKey: true });
    expect(screen.getByRole('alert').textContent).toContain('Open Robin');
    expect(dictationShortcutConflict('Meta+KeyJ', resolveKeymap({ 'companion.ask': 'Mod+G' }), 'Robin')).toBeNull();
  });

  it('records chords or a modifier alone, rejects conflicts, cancels and resets both preferences', () => {
    render(<PrefsProvider><ShortcutsPane /></PrefsProvider>);
    const recorder = () => screen.getByRole('button', { name: /Record dictation shortcut/ });
    const reset = screen.getByRole('button', { name: 'Reset' }) as HTMLButtonElement;
    expect(reset.disabled).toBe(true);
    fireEvent.click(recorder());
    fireEvent.keyDown(screen.getByRole('button', { name: 'Press keys…' }), { code: 'KeyK', metaKey: true });
    expect(screen.getByRole('alert').textContent).toContain('Open command palette');
    expect(reset.disabled).toBe(true);
    fireEvent.click(recorder());
    fireEvent.keyDown(screen.getByText('Press keys…'), { code: 'Escape' });
    expect(recorder().textContent).toContain('Right');
    fireEvent.click(recorder());
    fireEvent.keyDown(screen.getByText('Press keys…'), { code: 'Period', metaKey: true, shiftKey: true });
    expect(recorder().textContent).toContain('.');
    fireEvent.click(recorder());
    fireEvent.keyDown(screen.getByText('Press keys…'), { code: 'AltLeft', altKey: true });
    fireEvent.keyUp(screen.getByText('Press keys…'), { code: 'AltLeft' });
    expect(recorder().textContent).toContain('Left');
    fireEvent.click(screen.getByRole('radio', { name: 'Toggle' }));
    expect((screen.getByRole('radio', { name: 'Toggle' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(reset);
    expect(reset.disabled).toBe(true);
    expect(recorder().textContent).toContain('Right');
    expect((screen.getByRole('radio', { name: 'Hold' }) as HTMLInputElement).checked).toBe(true);
  });
});
