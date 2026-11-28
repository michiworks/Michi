/**
 * Persists user UI preferences in the selected config.json under the "prefs" key.
 *
 * Only SERVER_PREF_KEYS are persisted here: the Settings-visible fields that
 * should survive app reinstalls and origin changes. Transient UI state
 * (sidebarExpanded, workspaceOrder, terminalSidebarWidth, etc.) and
 * per-device choices stay in frontend localStorage.
 *
 * A write a person made here also stamps the shared prefs whose value it
 * changed, in the same locked update, and then tells prefsSync.ts's listeners;
 * seeds and the SQLite migration stamp nothing (docs/features/settings-sync.md).
 */
import { CHECKED_TEXT_PREFS, SERVER_PREF_DEFAULTS, SERVER_PREF_KEYS, SHARED_SERVER_PREFS, samePrefValue, type PrefsWrite, type ServerPrefKey } from "michi-shared";
import { readJsonConfig, updateJsonConfig } from "./jsonConfigStore";
import { getDb } from './db';
import { getMichiConfigPaths } from './configPaths';
import { notifySharedPrefsChanged, stampSharedPrefs } from './prefsSync';

const { configPath: CONFIG_PATH } = getMichiConfigPaths();

const PERSISTED_KEYS: ReadonlySet<string> = new Set(SERVER_PREF_KEYS);

function readDiskFile(): Record<string, any> | null {
  return readJsonConfig(CONFIG_PATH);
}

/** What config.json's prefs hold for a pref: its value, else its default. */
function heldPref(prefs: Record<string, unknown>, key: string): unknown {
  return key in prefs ? prefs[key] : SERVER_PREF_DEFAULTS[key as ServerPrefKey];
}

/**
 * Read persisted prefs from config.json. Returns null if no prefs exist yet.
 */
export function readPrefs(): Record<string, unknown> | null {
  const disk = readDiskFile();
  if (!disk || typeof disk !== "object") return null;
  const prefs = disk.prefs;
  if (!prefs || typeof prefs !== "object" || Array.isArray(prefs)) return null;
  return prefs as Record<string, unknown>;
}

/** Read the UI's backend preferences, including installations predating config.json. */
export function readSettingsPrefs(): Record<string, unknown> {
  const prefs = readPrefs();
  if (prefs) return prefs;
  const row = getDb().prepare("SELECT value FROM meta WHERE key = 'user_prefs'").get() as { value: string } | undefined;
  if (!row) return {};
  migrateFromSqlite(JSON.parse(row.value));
  return readPrefs() ?? {};
}

/**
 * Write prefs to config.json. Only persists keys in PERSISTED_KEYS;
 * transient fields are silently dropped. Uses read-modify-write to
 * avoid clobbering other top-level config fields (agent, providerApiKeys).
 * The shared prefs whose value it changes are stamped as a person's change here.
 */
export function writePrefs(incoming: Record<string, unknown>, verify?: (previous: Record<string, unknown>) => void): void {
  persistPrefs(incoming, verify, true);
}

function persistPrefs(incoming: Record<string, unknown>, verify: ((previous: Record<string, unknown>) => void) | undefined, stamp: boolean): void {
  const filtered: Record<string, unknown> = {};
  for (const key of Object.keys(incoming)) {
    if (PERSISTED_KEYS.has(key)) {
      filtered[key] = incoming[key];
    }
  }

  let stamped: ServerPrefKey[] = [];
  updateJsonConfig(CONFIG_PATH, (existing) => {
    const prefs = existing.prefs && typeof existing.prefs === 'object' && !Array.isArray(existing.prefs)
      ? existing.prefs : {};
    verify?.(prefs);
    const next = { ...existing, prefs: { ...prefs, ...filtered } };
    if (!stamp) return next;
    stamped = SHARED_SERVER_PREFS.filter((key) => key in filtered && !samePrefValue(filtered[key], heldPref(prefs, key)));
    return stampSharedPrefs(next, stamped);
  });
  notifySharedPrefsChanged(stamped);
}

/** Thrown inside the config lock when a PrefsWrite changes nothing, so the file is not rewritten. */
const UNCHANGED = Symbol('prefs unchanged');

/**
 * Writes a PrefsWrite under the config lock, against what config.json holds
 * at that moment (shared/src/prefs.ts says what each part may overwrite).
 * The shared prefs an edit or resend changes are stamped; a seed's are not.
 * `wrote`: whether config.json changed.
 */
export function writePrefsChecked(write: PrefsWrite): { applied: string[]; conflicts: Record<string, unknown>; wrote: boolean } {
  let applied: string[] = [];
  let conflicts: Record<string, unknown> = {};
  let stamped: ServerPrefKey[] = [];
  const base = write.base ?? {};
  try {
    updateJsonConfig(CONFIG_PATH, (existing) => {
      applied = []; conflicts = {}; stamped = [];
      const prefs: Record<string, unknown> = existing.prefs && typeof existing.prefs === 'object' && !Array.isArray(existing.prefs)
        ? existing.prefs : {};
      const held = (key: string) => heldPref(prefs, key);
      const changes: Record<string, unknown> = {};
      // The changes a person made: an edit's or a resend's, not a seed's.
      const byPerson = new Set<string>();
      const consider = (part: Record<string, unknown> | undefined, mayWrite: (key: string) => boolean, person: boolean) => {
        for (const [key, value] of Object.entries(part ?? {})) {
          if (!PERSISTED_KEYS.has(key)) continue;
          if (samePrefValue(value, held(key))) { applied.push(key); continue; }
          if (!mayWrite(key)) { conflicts[key] = held(key); continue; }
          changes[key] = value;
          if (person) byPerson.add(key); else byPerson.delete(key);
          applied.push(key);
        }
      };
      const heldBase = (key: string) => key in base && samePrefValue(base[key], held(key));
      consider(write.seeds, (key) => !(key in prefs), false);
      consider(write.auto, heldBase, true);
      consider(write.edits, (key) => !CHECKED_TEXT_PREFS.includes(key as ServerPrefKey) || !(key in base) || heldBase(key), true);
      if (Object.keys(changes).length === 0) throw UNCHANGED;
      stamped = SHARED_SERVER_PREFS.filter((key) => byPerson.has(key));
      return stampSharedPrefs({ ...existing, prefs: { ...prefs, ...changes } }, stamped);
    });
  } catch (error) {
    if (error === UNCHANGED) return { applied, conflicts, wrote: false };
    throw error;
  }
  notifySharedPrefsChanged(stamped);
  return { applied, conflicts, wrote: true };
}

/**
 * One-time migration: if SQLite has user_prefs but config.json doesn't have
 * a prefs key, copy the relevant fields over, unstamped: no one chose them now.
 */
export function migrateFromSqlite(sqlitePrefs: Record<string, unknown>): void {
  const existing = readDiskFile();
  if (existing?.prefs && typeof existing.prefs === "object" && Object.keys(existing.prefs).length > 0) {
    return;
  }
  console.log("[prefsConfig] Migrating user prefs from SQLite → config.json");
  persistPrefs(sqlitePrefs, undefined, false);
}
