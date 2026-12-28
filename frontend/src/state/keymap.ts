import { useMemo } from 'react';
import { parseChord, type Chord, type KeybindingOverrides } from 'michi-shared';
import { normalizeChord } from '../lib/chord';
import { IS_MAC } from '../lib/platform';
import { usePrefsContext } from './prefs';

/**
 * Michi's keymap: every command a key can run, its default chord, and the
 * user's changes (prefs.keybindings, kept only where they differ, as
 * VS Code's keybindings.json). The shell's key handler, ⌘K, Settings ›
 * Keyboard shortcuts, the desktop app's chord forwarding and every tooltip
 * read keys from here, so a key is written once.
 *
 * One command has one key and one key runs one command (UX-IN-06). A command
 * whose key the user took away maps to null. Irreversible commands are not
 * here (AF-08), nor Merge, jumping to what waits longest (§4) and Bots (owner
 * 2026-12-18). Typing keys (↵, ⇧↵), list keys (↑↓, Esc, Space) and ⌘Z are not
 * commands of the keymap; Dictate has its own setting (prefs.dictationShortcut).
 */

export type KeymapGroup = 'navigation' | 'panes' | 'threads' | 'agent';

/** Where the desktop app hands the chord back from (electron/paneShortcuts.ts): a focused Browser pane, or an iframe. */
export type ChordForward = 'browser' | 'frame';

export interface KeymapCommand {
  id: string;
  group: KeymapGroup;
  /** The label, with `{agent}` for the agent's name. */
  label: string;
  /** Null: no key until the user gives it one. */
  default: Chord | null;
  /** Only when the Profile page is built in (VITE_MICHI_PROFILE_PAGE). */
  profile?: true;
  forward?: readonly ChordForward[];
}

/** Every command, in the order Settings lists them in each group. */
export const KEYMAP_COMMANDS = [
  // Navigation
  { id: 'palette.toggle', group: 'navigation', label: 'Open command palette', default: 'Mod+K', forward: ['frame'] },
  { id: 'nav.home', group: 'navigation', label: 'Home', default: 'Shift+Mod+H' },
  { id: 'nav.dashboard', group: 'navigation', label: 'Dashboard', default: 'Mod+1' },
  { id: 'nav.map', group: 'navigation', label: 'Map', default: 'Mod+M' },
  { id: 'nav.branches', group: 'navigation', label: 'Map as doc', default: null },
  { id: 'nav.workspaces', group: 'navigation', label: 'Workspaces', default: 'Mod+O' },
  { id: 'nav.spaces', group: 'navigation', label: 'Pages', default: null },
  { id: 'nav.all-tasks', group: 'navigation', label: 'All tasks', default: null },
  { id: 'nav.scheduled', group: 'navigation', label: 'Scheduled jobs', default: null },
  { id: 'nav.trash', group: 'navigation', label: 'Trash', default: null },
  { id: 'nav.archived', group: 'navigation', label: 'Archived', default: null },
  { id: 'skills.open', group: 'navigation', label: 'Open Skills', default: null },
  { id: 'nav.profile', group: 'navigation', label: 'Profile', default: 'Mod+P', profile: true },
  { id: 'nav.settings', group: 'navigation', label: 'Settings', default: 'Mod+,', forward: ['browser', 'frame'] },
  { id: 'nav.back', group: 'navigation', label: 'Back', default: 'Mod+[' },
  { id: 'nav.forward', group: 'navigation', label: 'Forward', default: 'Mod+]' },
  { id: 'sidebar.toggle', group: 'navigation', label: 'Show or hide the sidebar', default: 'Mod+B' },
  { id: 'sidebar.lens', group: 'navigation', label: 'Switch the sidebar between Activity and Structure', default: 'Alt+Mod+U' },
  { id: 'artifacts.toggle', group: 'navigation', label: 'Artifacts', default: 'Shift+Mod+A' },
  // Panes
  { id: 'pane.new', group: 'panes', label: 'New pane', default: 'Mod+T', forward: ['browser'] },
  { id: 'branch.blank', group: 'panes', label: 'New blank branch from focused pane', default: 'Shift+Mod+T' },
  { id: 'pane.close', group: 'panes', label: 'Close focused pane', default: 'Mod+W', forward: ['browser'] },
  { id: 'pane.reopen', group: 'panes', label: 'Open next chat not yet in a pane', default: 'Mod+\\' },
  { id: 'pane.next', group: 'panes', label: 'Cycle to next pane', default: 'Ctrl+Tab', forward: ['browser'] },
  { id: 'pane.previous', group: 'panes', label: 'Cycle to previous pane', default: 'Ctrl+Shift+Tab', forward: ['browser'] },
  { id: 'pane.zoom', group: 'panes', label: 'Zoom focused pane', default: 'Shift+Mod+Enter' },
  { id: 'pane.find', group: 'panes', label: 'Find in focused pane', default: 'Mod+F' },
  { id: 'action.terminal', group: 'panes', label: 'Open terminal', default: 'Ctrl+`' },
  // Threads
  { id: 'thread.new', group: 'threads', label: 'New thread', default: 'Mod+N', forward: ['browser'] },
  { id: 'thread.new-temporary', group: 'threads', label: 'New temporary chat', default: null },
  { id: 'chat.stop', group: 'threads', label: 'Stop reply', default: null },
  { id: 'thread.archive', group: 'threads', label: 'Archive current thread', default: null },
  // The agent
  { id: 'companion.ask', group: 'agent', label: 'Open {agent}', default: 'Mod+J', forward: ['browser', 'frame'] },
  { id: 'companion.today', group: 'agent', label: '{agent}: Today', default: 'Shift+Mod+J', forward: ['frame'] },
  { id: 'companion.new', group: 'agent', label: '{agent}: New conversation', default: null },
  { id: 'companion.check', group: 'agent', label: '{agent}: Check now', default: null },
  { id: 'companion.settings', group: 'agent', label: '{agent}: Settings', default: null },
] as const satisfies readonly KeymapCommand[];

export type KeymapCommandId = (typeof KEYMAP_COMMANDS)[number]['id'];

const COMMANDS_BY_ID: ReadonlyMap<string, KeymapCommand> = new Map(KEYMAP_COMMANDS.map((command) => [command.id, command]));

export function keymapCommand(id: string): KeymapCommand | undefined { return COMMANDS_BY_ID.get(id); }

export function isKeymapCommandId(id: string): id is KeymapCommandId { return COMMANDS_BY_ID.has(id); }

export function keymapLabel(command: Pick<KeymapCommand, 'label'>, agent: string): string {
  return command.label.replaceAll('{agent}', agent);
}

export interface ResolvedKeymap {
  /** The command's key now, or null. */
  chordOf(id: KeymapCommandId): Chord | null;
  /** The command a chord runs now, or null. */
  commandOf(chord: Chord): KeymapCommandId | null;
  /** Whether the user changed this command's key. */
  changed(id: KeymapCommandId): boolean;
  /** How many commands the user changed. */
  changedCount: number;
}

/**
 * Defaults with the user's changes on top. A changed command keeps its key;
 * a default that clashes with one loses its own (VS Code: user rules after
 * defaults win), so an update that gives a default the key the user chose
 * never takes it from them. Ids this window does not know are left alone.
 */
export function resolveKeymap(overrides: KeybindingOverrides): ResolvedKeymap {
  const byId = new Map<KeymapCommandId, Chord | null>();
  const byChord = new Map<Chord, KeymapCommandId>();
  const changedIds = new Set<KeymapCommandId>();
  for (const command of KEYMAP_COMMANDS) {
    if (!Object.hasOwn(overrides, command.id)) continue;
    const chord = overrides[command.id] === null ? null : normalizeChord(overrides[command.id]);
    if (overrides[command.id] !== null && !chord) continue;
    changedIds.add(command.id);
    if (chord && byChord.has(chord)) { byId.set(command.id, null); continue; }
    byId.set(command.id, chord);
    if (chord) byChord.set(chord, command.id);
  }
  for (const command of KEYMAP_COMMANDS) {
    if (changedIds.has(command.id)) continue;
    const chord = command.default ? normalizeChord(command.default) : null;
    const free = chord && !byChord.has(chord) ? chord : null;
    byId.set(command.id, free);
    if (free) byChord.set(free, command.id);
  }
  return {
    chordOf: (id) => byId.get(id) ?? null,
    commandOf: (chord) => { const normal = normalizeChord(chord); return normal ? byChord.get(normal) ?? null : null; },
    changed: (id) => changedIds.has(id),
    changedCount: changedIds.size,
  };
}

export const DEFAULT_KEYMAP = resolveKeymap({});

export interface Assignment {
  overrides: KeybindingOverrides;
  /** The command that had the key and now has none (Replace). */
  replaced: KeymapCommandId | null;
}

/**
 * Gives a command a key (or none), taking it from the command that had it,
 * which is then left without one. Setting a command back to its default drops
 * the change; so does a command that loses its key while its default is none.
 * Reset is `assignChord(…, id, default)`: Replace applies there too.
 */
export function assignChord(overrides: KeybindingOverrides, id: KeymapCommandId, chord: Chord | null): Assignment {
  const current = resolveKeymap(overrides);
  const normal = chord === null ? null : normalizeChord(chord);
  if (chord !== null && !normal) throw new Error(`not a chord: ${chord}`);
  const holder = normal ? current.commandOf(normal) : null;
  const next: Record<string, Chord | null> = { ...overrides };
  const set = (target: KeymapCommandId, value: Chord | null) => {
    const fallback = keymapCommand(target)?.default ?? null;
    if ((fallback === null ? null : normalizeChord(fallback)) === value) delete next[target];
    else next[target] = value;
  };
  set(id, normal);
  const replaced = holder && holder !== id ? holder : null;
  if (replaced) set(replaced, null);
  return { overrides: next, replaced };
}

const chord = (text: string) => normalizeChord(text)!;

/** Keys the system or the browser's text editing has, refused with whose they are. */
const RESERVED: ReadonlyArray<readonly [Chord, string]> = [
  ...(IS_MAC
    ? [
        ['Mod+Q', 'Quit'], ['Mod+H', 'Hide Michi'], ['Alt+Mod+H', 'Hide others'], ['Mod+Tab', 'Switch apps'], ['Shift+Mod+Tab', 'Switch apps'],
        ['Mod+`', 'Switch windows'], ['Mod+Space', 'Spotlight'], ['Alt+Mod+Space', 'Spotlight'], ['Ctrl+Space', 'Switch input sources'],
        ['Ctrl+Alt+Space', 'Switch input sources'], ['Ctrl+Mod+Space', 'Emoji & Symbols'], ['Ctrl+Mod+Q', 'Lock Screen'], ['Ctrl+Mod+F', 'Full screen'],
        ['Shift+Mod+3', 'Screenshot'], ['Shift+Mod+4', 'Screenshot'], ['Shift+Mod+5', 'Screenshot'], ['Alt+Mod+Escape', 'Force Quit'],
        ['Shift+Mod+N', 'New Window'], ['Shift+Mod+W', 'Close Window'],
      ] as const
    : [['Mod+Space', 'Switch input sources'], ['Alt+Tab', 'Switch windows'], ['Alt+F4', 'Close window'], ['Shift+Mod+N', 'New Window']] as const),
  ['Mod+C', 'Copy'], ['Mod+X', 'Cut'], ['Mod+V', 'Paste'], ['Shift+Mod+V', 'Paste'], ['Alt+Shift+Mod+V', 'Paste and match style'], ['Mod+A', 'Select all'],
  ['Mod+Z', 'Undo'], ['Shift+Mod+Z', 'Redo'], ['Mod+Y', 'Redo'],
  ['Shift+Mod+S', 'Strikethrough in text fields'], ['Shift+Mod+X', 'Strikethrough in text fields'],
].map(([text, owner]) => [chord(text), owner] as const);
const RESERVED_BY_CHORD: ReadonlyMap<Chord, string> = new Map(RESERVED);

/**
 * Why a chord cannot be recorded for this command, or null. A chord holds ⌘
 * (Ctrl off a Mac) or the Mac's ⌃: alone, a key or ⇧ or ⌥ with it types text.
 * Keys a text field uses are refused too, except a command's own default
 * (⌘B for the sidebar), which keeps working outside text fields.
 */
export function reservedChord(value: Chord, forCommand?: KeymapCommandId): string | null {
  const normal = normalizeChord(value);
  const parsed = normal ? parseChord(normal) : null;
  if (!normal || !parsed) return 'Not a key';
  if (!parsed.modifiers.includes('Mod') && !parsed.modifiers.includes('Ctrl')) return IS_MAC ? 'Hold ⌘ or ⌃ with the key' : 'Hold Ctrl with the key';
  const owner = RESERVED_BY_CHORD.get(normal);
  if (owner) return owner;
  const ownDefault = forCommand ? keymapCommand(forCommand)?.default : null;
  if (textFieldOwns(normal) && !(ownDefault && normalizeChord(ownDefault) === normal)) return 'Text fields use it';
  return null;
}

const TEXT_FIELD_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Backspace', 'Delete']);
/** The Mac's ⌃ keys text fields use (Emacs bindings: ⌃A line start, ⌃K kill, ⌃T transpose, …). */
const MAC_CTRL_TEXT_KEYS = new Set(['A', 'B', 'D', 'E', 'F', 'H', 'K', 'N', 'O', 'P', 'T', 'V', 'Y']);
const MOD_TEXT_KEYS = new Set(['A', 'B', 'C', 'E', 'I', 'U', 'V', 'X', 'Y', 'Z']);
/** ⇧⌘Z redo, ⇧⌘V paste as text, ⇧⌘S and ⇧⌘X strikethrough. */
const SHIFT_MOD_TEXT_KEYS = new Set(['S', 'V', 'X', 'Z']);

/**
 * Whether a text field keeps this chord while it has focus: moving and
 * deleting, clipboard, undo, formatting (⌘B bold in the composer and Pages),
 * and the Mac's ⌃ editing keys. Every other bound chord runs from any focus.
 */
export function textFieldOwns(value: Chord): boolean {
  const parsed = parseChord(normalizeChord(value));
  if (!parsed) return false;
  if (TEXT_FIELD_KEYS.has(parsed.key)) return true;
  const mods = parsed.modifiers;
  if (IS_MAC && mods.length === 1 && mods[0] === 'Ctrl' && MAC_CTRL_TEXT_KEYS.has(parsed.key)) return true;
  const held = mods.join('+');
  return (held === 'Mod' && MOD_TEXT_KEYS.has(parsed.key)) || (held === 'Shift+Mod' && SHIFT_MOD_TEXT_KEYS.has(parsed.key));
}

/** Chords a browser tab keeps for itself: in Michi open in a browser they never reach the page. */
const BROWSER_OWNED = new Set(['Mod+T', 'Mod+N', 'Mod+W', 'Shift+Mod+T', 'Shift+Mod+N', 'Shift+Mod+W', 'Mod+Q', 'Ctrl+Tab', 'Ctrl+Shift+Tab', 'Mod+Tab', 'Shift+Mod+Tab']
  .map((text) => normalizeChord(text)!));

export function browserOwns(value: Chord): boolean {
  const normal = normalizeChord(value);
  return !!normal && BROWSER_OWNED.has(normal);
}

/** The keymap with this user's changes, for any component under PrefsProvider. */
export function useKeymap(): ResolvedKeymap {
  const overrides = usePrefsContext()?.prefs.keybindings;
  return useMemo(() => (overrides ? resolveKeymap(overrides) : DEFAULT_KEYMAP), [overrides]);
}
