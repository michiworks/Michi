import { describe, expect, it, vi } from 'vitest';
import { KEYMAP_COMMANDS, resolveKeymap, type KeymapCommandId } from '../../state/keymap';
import { CAPTURE_COMMANDS, dispatchShellCommand, shellCommandForEvent } from './shellKeymap';
import { replayShellChord } from '../../lib/electronBridge';

vi.mock('../../lib/platform', () => ({ IS_MAC: true }));

// Literal defaults and destinations, independent of the registry's spellings.
const defaults: Array<[KeymapCommandId, string, KeyboardEventInit]> = [
  ['palette.toggle', 'k', {}], ['nav.home', 'h', { shiftKey: true }],
  ['nav.dashboard', '1', {}], ['nav.map', 'm', {}],
  ['nav.workspaces', 'o', {}], ['nav.profile', 'p', {}], ['nav.settings', ',', {}],
  ['nav.back', '[', {}], ['nav.forward', ']', {}], ['sidebar.toggle', 'b', {}],
  ['sidebar.lens', 'u', { altKey: true }], ['artifacts.toggle', 'a', { shiftKey: true }],
  ['pane.new', 't', {}], ['branch.blank', 't', { shiftKey: true }], ['pane.close', 'w', {}],
  ['pane.reopen', '\\', {}], ['pane.next', 'Tab', { metaKey: false, ctrlKey: true }],
  ['pane.previous', 'Tab', { metaKey: false, ctrlKey: true, shiftKey: true }],
  ['pane.zoom', 'Enter', { shiftKey: true }], ['pane.find', 'f', {}],
  ['action.terminal', '`', { metaKey: false, ctrlKey: true }], ['thread.new', 'n', {}],
  ['companion.ask', 'j', {}], ['companion.today', 'j', { shiftKey: true }],
];
const keymap = resolveKeymap({});
const press = (key: string, init: KeyboardEventInit = {}) => new KeyboardEvent('keydown', { key, metaKey: true, ...init });

describe('shell keymap dispatch', () => {
  it('covers every command with a default', () => {
    expect(defaults.map(([id]) => id).sort()).toEqual(KEYMAP_COMMANDS.filter(c => c.default).map(c => c.id).sort());
  });
  it.each(defaults)('%s reaches its handler once, in the existing phase', (id, key, init) => {
    const handler = vi.fn();
    const phase = CAPTURE_COMMANDS.has(id) ? 'capture' : 'bubble';
    expect(dispatchShellCommand(press(key, init), keymap, null, phase, { [id]: handler })).toBe(true);
    expect(dispatchShellCommand(press(key, init), keymap, null, phase === 'capture' ? 'bubble' : 'capture', { [id]: handler })).toBe(false);
    expect(handler).toHaveBeenCalledOnce();
  });
  it('rebinds Map and drops the old key', () => {
    const changed = resolveKeymap({ 'nav.map': 'Mod+G' });
    expect(shellCommandForEvent(press('g'), changed, null)).toBe('nav.map');
    expect(shellCommandForEvent(press('m'), changed, null)).toBeNull();
  });
  it.each(['input', 'textarea', 'select', 'div'])('allows navigation from %s but leaves formatting and Mac Ctrl editing alone', (tag) => {
    const field = document.createElement(tag);
    if (tag === 'div') Object.defineProperty(field, 'isContentEditable', { value: true });
    expect(shellCommandForEvent(press('m'), keymap, field)).toBe('nav.map');
    expect(shellCommandForEvent(press('b'), keymap, field)).toBeNull();
    expect(shellCommandForEvent(press('k', { metaKey: false, ctrlKey: true }), keymap, field)).toBeNull();
  });
  it('in a terminal runs only the commands that always ran there, and leaves the Mac ⌃ keys to the shell', () => {
    const terminal = document.createElement('div');
    terminal.className = 'xterm';
    const field = document.createElement('textarea');
    terminal.append(field);
    expect(shellCommandForEvent(press('m'), keymap, field)).toBeNull();
    expect(shellCommandForEvent(press('k'), keymap, field)).toBe('palette.toggle');
    expect(shellCommandForEvent(press('k', { metaKey: false, ctrlKey: true }), keymap, field)).toBeNull();
    expect(shellCommandForEvent(press('w', { metaKey: false, ctrlKey: true }), keymap, field)).toBeNull();
    expect(shellCommandForEvent(press('n', { metaKey: false, ctrlKey: true }), keymap, field)).toBeNull();
    expect(shellCommandForEvent(press('`', { code: 'Backquote', metaKey: false, ctrlKey: true }), keymap, field)).toBeNull();
    expect(shellCommandForEvent(press('w'), keymap, field)).toBe('pane.close');
    expect(shellCommandForEvent(press('k', { keyCode: 229 }), keymap, field)).toBeNull();
  });
  it('does not treat the Mac Control key as Mod outside the terminal', () => {
    expect(shellCommandForEvent(press('k', { metaKey: false, ctrlKey: true }), keymap, null)).toBeNull();
    expect(shellCommandForEvent(press('m', { metaKey: false, ctrlKey: true }), keymap, null)).toBeNull();
  });
  it('does not give retired aliases a second key, but permits assigning them explicitly', () => {
    expect(shellCommandForEvent(press('f', { shiftKey: true }), keymap, null)).toBeNull();
    expect(shellCommandForEvent(press(';'), keymap, null)).toBeNull();
    expect(shellCommandForEvent(press(';'), resolveKeymap({ 'artifacts.toggle': 'Mod+;' }), null)).toBe('artifacts.toggle');
  });
  it('uses replayed desktop events without a code', () => {
    const seen: Array<KeymapCommandId | null> = [];
    const listen = (event: KeyboardEvent) => { seen.push(shellCommandForEvent(event, keymap, null)); };
    window.addEventListener('keydown', listen);
    try {
      replayShellChord({ key: 'J', meta: true, control: false, shift: true, alt: false });
      replayShellChord({ key: 'Tab', meta: false, control: true, shift: false, alt: false });
    } finally { window.removeEventListener('keydown', listen); }
    expect(seen).toEqual(['companion.today', 'pane.next']);
  });
});
