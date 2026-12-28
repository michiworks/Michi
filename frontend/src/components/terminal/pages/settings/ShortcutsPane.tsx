import { useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { Chord } from 'michi-shared';
import { Segmented } from '../../../ui/Segmented';
import { HoverTip } from '../../../ui/Popover';
import { DEFAULT_DICTATION_SHORTCUT, eventModifiers, formatDictationShortcut, modifierForCode, parseDictationShortcut, shortcutFromEvent, type DictationShortcut } from '../../../../lib/dictationShortcut';
import { chordFromEvent, chordParts, formatChord } from '../../../../lib/chord';
import { getElectron } from '../../../../lib/electronBridge';
import { isImeComposing } from '../../../../lib/ime';
import { kbd } from '../../../../lib/platform';
import { useCompanionName } from '../../../../state/companion/companionName';
import { PROFILE_PAGE_ENABLED } from '../../../../state/featureFlags';
import { KEYMAP_COMMANDS, assignChord, browserOwns, keymapCommand, keymapLabel, reservedChord, useKeymap, type KeymapCommand, type KeymapCommandId, type ResolvedKeymap } from '../../../../state/keymap';
import { usePrefsContext } from '../../../../state/prefs';
import { AlertCircleIcon, GlobeIcon, LockIcon, RefreshIcon } from '../../icons';
import { SettingsRow, SettingsSection } from './SettingsSection';

type Binding = { keys: string; label: string; chord?: Chord };
type Group = { title: string; bindings: Binding[] };
const KEYMAP_GROUPS = ['navigation', 'panes', 'threads', 'agent'] as const;
const GROUP_TITLES = { navigation: 'Navigation', panes: 'Panes', threads: 'Threads' };

const FIXED_GROUPS: Group[] = [
  {
    title: 'Composer',
    bindings: [
      { keys: kbd('enter'), chord: 'Enter', label: 'Send message' },
      { keys: kbd('shift', 'enter'), chord: 'Shift+Enter', label: 'New line; continues a list, quote or code block' },
      { keys: kbd('enter'), label: 'New line in a code block' },
      { keys: kbd('alt', 'enter'), chord: 'Alt+Enter', label: 'Steer queued messages into the running reply' },
      { keys: kbd('mod', 'enter'), chord: 'Mod+Enter', label: 'Send as a new branch' },
    ],
  },
  {
    title: 'Command palette',
    bindings: [
      { keys: '↑ ↓', label: 'Move highlight' },
      { keys: kbd('enter'), label: 'Run selected command' },
      { keys: 'Esc', label: 'Close palette' },
    ],
  },
  {
    // Typed in the composer, not pressed: kept apart from the shortcuts.
    title: 'Slash commands',
    bindings: [
      { keys: '/fanout a; b; c', label: 'Fan out into branches' },
      { keys: '/btw <msg>', label: 'Branch with this message' },
    ],
  },
];

function visibleInBuild(command: KeymapCommand): boolean {
  return !command.profile || PROFILE_PAGE_ENABLED;
}

/** Settings search uses the same labels, groups and build flags as the page. */
export function shortcutGroups(name: string): Group[] {
  return [
    ...KEYMAP_GROUPS.map(group => ({
      title: group === 'agent' ? name : GROUP_TITLES[group],
      bindings: KEYMAP_COMMANDS.filter(command => command.group === group && visibleInBuild(command)).map(command => ({
        label: keymapLabel(command, name), keys: command.default ? formatChord(command.default) : '',
      })),
    })),
    ...FIXED_GROUPS,
  ];
}

function KeyCaps({ parts }: { parts: string[] }) {
  return parts.map((part, index) => <kbd key={`${index}-${part}`}>{part}</kbd>);
}

function displayParts(display: string): string[] {
  return display.startsWith('/') ? [display] : display.match(/[⌃⌥⇧⌘]|[^+ ⌃⌥⇧⌘]+/gu) ?? [];
}

/** Dictate stores physical codes; resolve them with the keymap's layout conversion. */
function dictationChord(key: string): Chord | null {
  const parts = key.split('+');
  return chordFromEvent(new KeyboardEvent('keydown', {
    code: parts.pop(), metaKey: parts.includes('Meta'), ctrlKey: parts.includes('Ctrl'),
    altKey: parts.includes('Alt'), shiftKey: parts.includes('Shift'),
  }));
}

export function dictationShortcutConflict(key: string, keymap: ResolvedKeymap, name: string): string | null {
  const display = formatDictationShortcut(key);
  if (key === 'Ctrl+Space' || key === 'Ctrl+Alt+Space') return `${display} switches input sources.`;
  const chord = dictationChord(key);
  const holder = chord && keymap.commandOf(chord);
  const command = holder && keymapCommand(holder);
  if (command) return `${display} is already used for “${keymapLabel(command, name)}”.`;
  const composer = chord && FIXED_GROUPS[0].bindings.find(binding => binding.chord === chord);
  if (composer) return `${display} is already used for “${composer.label}”.`;
  if (['Space', 'Enter', 'Escape', 'Tab'].includes(key)) return `${display} is reserved for typing or navigation.`;
  return parseDictationShortcut(key) ? null : 'Choose a modifier alone or hold a modifier with another key.';
}

function DictateRow({ keymap, name }: { keymap: ResolvedKeymap; name: string }) {
  const context = usePrefsContext();
  const shortcut = context?.prefs.dictationShortcut ?? DEFAULT_DICTATION_SHORTCUT;
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState('');
  const single = useRef<string | null>(null);
  const display = formatDictationShortcut(shortcut.key);
  const save = (value: DictationShortcut) => {
    setError('');
    context?.setPref('dictationShortcut', value);
  };
  const finish = (key: string) => {
    setRecording(false);
    const conflict = dictationShortcutConflict(key, keymap, name);
    if (conflict) setError(conflict);
    else save({ ...shortcut, key });
  };
  const record = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (!recording) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat || isImeComposing(event)) return;
    if (event.code === 'Escape') { setRecording(false); return; }
    if (event.type === 'keyup') {
      if (single.current === event.code) finish(event.code);
    } else if (modifierForCode(event.code)) {
      single.current = eventModifiers(event.nativeEvent).length <= 1 ? event.code : null;
    } else finish(shortcutFromEvent(event.nativeEvent));
  };
  return <SettingsRow label="Dictate" control={<div className="settings-dictation-controls">
    <button type="button" className="t-text-btn settings-shortcut-row__keys"
      aria-label={recording ? 'Press keys…' : `Record dictation shortcut (${display})`} data-dictation-recording={recording || undefined}
      onClick={event => { event.currentTarget.focus(); single.current = null; setError(''); setRecording(true); }} onBlur={() => setRecording(false)}
      onKeyDown={record} onKeyUp={record}>
      {recording ? 'Press keys…' : <KeyCaps parts={displayParts(display)} />}
    </button>
    <Segmented<DictationShortcut['mode']> label="Dictation shortcut mode" opts={[{ label: 'Hold', value: 'hold' }, { label: 'Toggle', value: 'toggle' }]}
      value={shortcut.mode} onChange={mode => save({ ...shortcut, mode })} />
    <button type="button" className="t-text-btn" disabled={shortcut.key === DEFAULT_DICTATION_SHORTCUT.key && shortcut.mode === DEFAULT_DICTATION_SHORTCUT.mode}
      onClick={() => save(DEFAULT_DICTATION_SHORTCUT)}>Reset</button>
  </div>}>
    {error && <p className="settings-row__note" role="alert">{error}</p>}
  </SettingsRow>;
}

type RecordingResult = { chord: Chord; reason: string } | { chord: Chord; holder: KeymapCommandId };

function KeymapRow({ command, keymap, name }: { command: KeymapCommand & { id: KeymapCommandId }; keymap: ResolvedKeymap; name: string }) {
  const context = usePrefsContext();
  const button = useRef<HTMLButtonElement>(null);
  const [recording, setRecording] = useState(false);
  const [result, setResult] = useState<RecordingResult | null>(null);
  const label = keymapLabel(command, name);
  const chord = keymap.chordOf(command.id);
  const save = (value: Chord | null) => {
    context?.setPref('keybindings', assignChord(context.prefs.keybindings, command.id, value).overrides);
    setResult(null);
    setRecording(false);
    button.current?.focus();
  };
  const cancel = (event: ReactKeyboardEvent) => {
    if (event.key !== 'Escape' && event.code !== 'Escape') return false;
    event.preventDefault();
    event.stopPropagation();
    setRecording(false);
    setResult(null);
    button.current?.focus();
    return true;
  };
  const record = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (!recording && !result) return;
    event.stopPropagation();
    if (event.repeat || isImeComposing(event)) return;
    if (cancel(event) || !recording) return;
    event.preventDefault();
    const next = chordFromEvent(event.nativeEvent);
    if (!next) return;
    setRecording(false);
    const dictate = context?.prefs.dictationShortcut ?? DEFAULT_DICTATION_SHORTCUT;
    const reason = next === dictationChord(dictate.key) ? 'Dictate' : reservedChord(next, command.id);
    if (reason) { setResult({ chord: next, reason }); return; }
    const holder = keymap.commandOf(next);
    if (holder && holder !== command.id) { setResult({ chord: next, holder }); return; }
    save(next);
  };
  return <SettingsRow className="settings-shortcut-row"
    label={<>{keymap.changed(command.id) && <span className="settings-shortcut-row__changed" aria-label="Changed" />}{label}</>}
    control={<div className="settings-shortcut-row__controls">
      <button ref={button} type="button" className="t-text-btn settings-shortcut-row__keys settings-shortcut-row__record"
        aria-label={recording ? `Press keys… for ${label}` : `Record shortcut for ${label} (${chord ? formatChord(chord) : 'no key'})`}
        data-recording={recording || undefined} data-empty={!chord || undefined}
        onClick={() => { button.current?.focus(); setResult(null); setRecording(true); }}
        onBlur={() => setRecording(false)} onKeyDown={record}>
        {recording ? 'Press keys…' : chord ? <KeyCaps parts={chordParts(chord)} /> : 'Add'}
      </button>
      {keymap.changed(command.id) && <HoverTip label={`Reset to ${command.default ? formatChord(command.default) : 'no key'}`}>
        <button type="button" className="t-icon-btn"
          aria-label={`Reset to ${command.default ? formatChord(command.default) : 'no key'}`} onClick={() => save(command.default)}>
          <RefreshIcon size={14} />
        </button>
      </HoverTip>}
    </div>}>
    {result && <div className="settings-shortcut-row__message" role={'reason' in result ? 'alert' : 'status'}
      onKeyDown={event => { cancel(event); }}>
      {'reason' in result ? <LockIcon size={14} /> : <AlertCircleIcon size={14} />}
      <span className="settings-shortcut-row__keys"><KeyCaps parts={chordParts(result.chord)} /></span>
      {'reason' in result ? result.reason : <>
        {keymapLabel(keymapCommand(result.holder)!, name)}
        <button type="button" className="t-text-btn" onClick={() => save(result.chord)}>Replace</button>
        <kbd>Esc</kbd>
      </>}
    </div>}
    {chord && !getElectron() && browserOwns(chord) && <div className="settings-shortcut-row__message">
      <GlobeIcon size={14} /> A browser tab keeps this key
    </div>}
  </SettingsRow>;
}

export function ShortcutsPane() {
  const name = useCompanionName();
  const context = usePrefsContext();
  const keymap = useKeymap();
  return (
    <>
      {keymap.changedCount > 0 && <div className="settings-shortcuts-changes">
        <span>{keymap.changedCount} changed</span>
        <button type="button" className="t-text-btn" onClick={() => context?.setPref('keybindings', {})}>Reset all</button>
      </div>}
      {KEYMAP_GROUPS.map(group => <SettingsSection key={group} title={group === 'agent' ? name : GROUP_TITLES[group]}>
        {KEYMAP_COMMANDS.filter(command => command.group === group && visibleInBuild(command)).map(command =>
          <KeymapRow key={command.id} command={command} keymap={keymap} name={name} />)}
      </SettingsSection>)}
      {FIXED_GROUPS.map((g) => (
        <SettingsSection key={g.title} title={g.title}>
          {g.bindings.map((b, i) => (
            <SettingsRow key={i} className="settings-shortcut-row" label={b.label}
              control={<div className="settings-shortcut-row__controls">
                <span className="settings-shortcut-row__keys" aria-label={b.keys}><KeyCaps parts={displayParts(b.keys)} /></span>
                <LockIcon size={12} aria-label="Fixed shortcut" />
              </div>} />
          ))}
          {g.title === 'Composer' && <DictateRow keymap={keymap} name={name} />}
        </SettingsSection>
      ))}
    </>
  );
}
