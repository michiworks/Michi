/**
 * The shared prefs this machine syncs with others (docs/features/settings-sync.md):
 * when each last really changed, exported as a SharedPrefsFile and merged from
 * another machine's, entry by entry (newerSharedPrefEntry).
 *
 * config.json keeps, beside `prefs`, a top-level `prefsSync`: `{ [key]: { at, by } }`
 * for SHARED_SERVER_PREFS. prefsConfig.ts stamps the shared prefs a person
 * changes here (stampSharedPrefs) in the same locked update as their values,
 * then tells the listeners (notifySharedPrefsChanged). Seeds and the SQLite
 * migration stamp nothing: a pref without a stamp counts from `at` 0.
 */
import os from 'node:os';
import {
  SERVER_PREF_DEFAULTS, SHARED_SERVER_PREFS, USER_INSTRUCTIONS_MAX_LENGTH, newerSharedPrefEntry, samePrefValue,
  type ServerPrefKey, type SharedPrefEntry, type SharedPrefsFile,
} from 'michi-shared';
import { readJsonConfig, updateJsonConfig, type JsonConfig } from './jsonConfigStore';
import { getMichiConfigPaths } from './configPaths';

const { configPath: CONFIG_PATH } = getMichiConfigPaths();

/** How far ahead of this machine's clock an entry may be before it is taken for a broken clock and ignored. */
const MAX_AHEAD_MS = 24 * 60 * 60 * 1000;
/** The longest text value (other than userInstructions) or machine name taken from another machine. */
const MAX_TEXT_LENGTH = 256;
/** The largest object value, as JSON, taken from another machine. */
const MAX_OBJECT_BYTES = 4096;

type Stamp = Pick<SharedPrefEntry, 'at' | 'by'>;

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isTime = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

function prefsIn(config: JsonConfig): Record<string, unknown> {
  return isPlainRecord(config.prefs) ? config.prefs : {};
}

function stampsIn(config: JsonConfig): Record<string, unknown> {
  return isPlainRecord(config.prefsSync) ? config.prefsSync : {};
}

function stampIn(config: JsonConfig, key: ServerPrefKey): Stamp | undefined {
  const stamp = stampsIn(config)[key];
  return isPlainRecord(stamp) && isTime(stamp.at) && typeof stamp.by === 'string' ? { at: stamp.at, by: stamp.by } : undefined;
}

/** This machine's entry for a shared pref: the value it holds (its default when unset), from `at` 0 when no one stamped it. */
function localEntry(config: JsonConfig, key: ServerPrefKey): SharedPrefEntry {
  const prefs = prefsIn(config);
  const stamp = stampIn(config, key);
  return { value: key in prefs ? prefs[key] : SERVER_PREF_DEFAULTS[key], at: stamp?.at ?? 0, by: stamp?.by ?? os.hostname() };
}

/**
 * `next`, the config.json about to be written, with `keys` stamped as changed
 * by a person on this machine at `now`, and after the time each already holds:
 * one taken from a machine whose clock runs ahead must not outrank a later edit here.
 */
export function stampSharedPrefs(next: JsonConfig, keys: readonly ServerPrefKey[], now = Date.now()): JsonConfig {
  if (keys.length === 0) return next;
  const by = os.hostname();
  const stamps: Record<string, Stamp> = {};
  for (const key of keys) stamps[key] = { at: Math.max(now, (stampIn(next, key)?.at ?? 0) + 1), by };
  return { ...next, prefsSync: { ...stampsIn(next), ...stamps } };
}

/** This machine's shared prefs (SHARED_SERVER_PREFS), each with when a person last changed it; `at` 0 for one no one chose. */
export function exportSharedPrefs(): SharedPrefsFile {
  const config = readJsonConfig(CONFIG_PATH) ?? {};
  return { version: 1, entries: Object.fromEntries(SHARED_SERVER_PREFS.map((key) => [key, localEntry(config, key)])) };
}

export interface ImportSharedPrefsOptions {
  /** The clock entries are checked against (tests); Date.now() otherwise. */
  now?: number;
  /** Take every valid entry the other machine has, newer or not (the first sync, when the user picks that machine's settings). */
  preferTheirs?: boolean;
}

/** A value of the kind the pref's default has, within the size another machine may send. */
function acceptableValue(key: ServerPrefKey, value: unknown): boolean {
  const fallback: unknown = SERVER_PREF_DEFAULTS[key];
  if (typeof fallback === 'boolean') return typeof value === 'boolean';
  if (typeof fallback === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (typeof fallback === 'string') {
    return typeof value === 'string' && value.length <= (key === 'userInstructions' ? USER_INSTRUCTIONS_MAX_LENGTH : MAX_TEXT_LENGTH);
  }
  return isPlainRecord(fallback) && isPlainRecord(value) && Buffer.byteLength(JSON.stringify(value), 'utf8') <= MAX_OBJECT_BYTES;
}

function acceptableEntry(key: ServerPrefKey, entry: unknown, now: number): entry is SharedPrefEntry {
  return isPlainRecord(entry) && isTime(entry.at) && entry.at <= now + MAX_AHEAD_MS
    && typeof entry.by === 'string' && entry.by.length <= MAX_TEXT_LENGTH && acceptableValue(key, entry.value);
}

/** Thrown inside the config lock when a merge or claim changes nothing, so the file is not rewritten. */
const UNCHANGED = Symbol('shared prefs unchanged');

/**
 * Merges another machine's file into config.json under its lock, against what
 * it holds at that moment: each shared pref whose entry is newer than this
 * machine's (or, with `preferTheirs`, any) and whose value is valid replaces
 * it, keeping that entry's `at` and `by`. Entries for local or unknown prefs,
 * invalid values and `at` more than a day ahead of `now` are ignored. Returns
 * the prefs whose value changed (a newer entry with the same value only takes
 * its stamp); writes nothing when nothing changes. Tells no listener.
 */
export function importSharedPrefs(file: SharedPrefsFile, options: ImportSharedPrefsOptions = {}): ServerPrefKey[] {
  const now = options.now ?? Date.now();
  const entries: Record<string, unknown> = isPlainRecord(file?.entries) ? file.entries : {};
  let changed: ServerPrefKey[] = [];
  try {
    updateJsonConfig(CONFIG_PATH, (existing) => {
      changed = [];
      const prefs = { ...prefsIn(existing) };
      const stamps: Record<string, Stamp> = {};
      for (const key of SHARED_SERVER_PREFS) {
        const theirs = Object.hasOwn(entries, key) ? entries[key] : undefined;
        if (!acceptableEntry(key, theirs, now)) continue;
        const local = localEntry(existing, key);
        if (!options.preferTheirs && newerSharedPrefEntry(local, theirs) !== theirs) continue;
        const valueChanged = !samePrefValue(theirs.value, local.value);
        if (!valueChanged && theirs.at === local.at && theirs.by === local.by) continue;
        prefs[key] = theirs.value;
        stamps[key] = { at: theirs.at, by: theirs.by };
        if (valueChanged) changed.push(key);
      }
      if (Object.keys(stamps).length === 0) throw UNCHANGED;
      return { ...existing, prefs, prefsSync: { ...stampsIn(existing), ...stamps } };
    });
  } catch (error) {
    if (error !== UNCHANGED) throw error;
  }
  return changed;
}

/**
 * Writes every shared pref this machine holds, set or default, explicitly and
 * stamped as changed `now` here, so other machines take them (the first sync,
 * when the user picks this machine's settings). Tells no listener.
 */
export function claimSharedPrefs(now = Date.now()): void {
  updateJsonConfig(CONFIG_PATH, (existing) => {
    const prefs = { ...prefsIn(existing) };
    for (const key of SHARED_SERVER_PREFS) prefs[key] = localEntry(existing, key).value;
    return stampSharedPrefs({ ...existing, prefs }, SHARED_SERVER_PREFS, now);
  });
}

type SharedPrefsListener = (keys: ServerPrefKey[]) => void;

const listeners = new Set<SharedPrefsListener>();

/**
 * Called after a write a person made here (prefsConfig.ts writePrefsChecked
 * edits and resends, writePrefs) changed shared prefs, with those prefs; not
 * after seeds, the SQLite migration, importSharedPrefs or claimSharedPrefs.
 * Returns the unsubscribe.
 */
export function onSharedPrefsChanged(listener: SharedPrefsListener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function reportListenerFailure(error: unknown): void {
  console.error('[prefsSync] A shared prefs listener failed:', error);
}

/** prefsConfig.ts, once a write that stamped `keys` is on disk. A listener that fails is logged; the write stands. */
export function notifySharedPrefsChanged(keys: readonly ServerPrefKey[]): void {
  if (keys.length === 0) return;
  for (const listener of [...listeners]) {
    try {
      const result: unknown = listener([...keys]);
      if (result instanceof Promise) result.catch(reportListenerFailure);
    } catch (error) {
      reportListenerFailure(error);
    }
  }
}
