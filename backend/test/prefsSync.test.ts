import { isolatedConfigDir } from './isolatedConfigDir';
import { afterEach, beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SERVER_PREF_DEFAULTS, SHARED_SERVER_PREFS, USER_INSTRUCTIONS_MAX_LENGTH, isSharedPrefsFile,
  type ServerPrefKey, type SharedPrefEntry, type SharedPrefsFile,
} from 'michi-shared';
import { migrateFromSqlite, writePrefs, writePrefsChecked } from '../src/services/prefsConfig';
import { claimSharedPrefs, exportSharedPrefs, importSharedPrefs, onSharedPrefsChanged } from '../src/services/prefsSync';

type Stamp = { at: number; by: string };
type Disk = { prefs?: Record<string, unknown>; prefsSync?: Record<string, Stamp>; unrelated?: unknown };

const configPath = path.join(isolatedConfigDir, 'config.json');
const host = os.hostname();
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const T = 1_790_000_000_000;

const disk = () => JSON.parse(fs.readFileSync(configPath, 'utf8')) as Disk;
const stamps = () => disk().prefsSync ?? {};
const inode = () => fs.statSync(configPath).ino;
const setDisk = (config: Disk) => fs.writeFileSync(configPath, JSON.stringify(config));
const file = (entries: Record<string, SharedPrefEntry>): SharedPrefsFile => ({ version: 1, entries });

/** A stamp this machine made while the test ran. */
function assertStampedHere(key: string, from: number): void {
  const stamp = stamps()[key];
  assert.ok(stamp, `${key} is stamped`);
  assert.equal(stamp.by, host);
  assert.ok(stamp.at >= from && stamp.at <= Date.now(), `${key} stamped at ${stamp.at}`);
}

let heard: ServerPrefKey[][];
let unsubscribe: () => void;
beforeEach(() => {
  setDisk({ unrelated: { kept: true }, prefs: { uiFont: 'Inter' } });
  heard = [];
  unsubscribe = onSharedPrefsChanged((keys) => { heard.push(keys); });
});
afterEach(() => {
  unsubscribe();
  mock.restoreAll();
});

test("a person's edit or automatic resend stamps the shared prefs it changes; a seed, an unchanged value and a local pref do not", () => {
  const from = Date.now();
  const result = writePrefsChecked({
    edits: { uiFont: 'Mono', composerFontSize: SERVER_PREF_DEFAULTS.composerFontSize, trashTTLDays: 0 },
    auto: { focusDim: 8 },
    seeds: { showSidebarTimestamps: true },
    base: { focusDim: 20 },
  });
  assert.equal(result.wrote, true);
  assert.deepEqual(disk().prefs, { uiFont: 'Mono', trashTTLDays: 0, focusDim: 8, showSidebarTimestamps: true });
  assert.deepEqual(Object.keys(stamps()).sort(), ['focusDim', 'uiFont']);
  assertStampedHere('uiFont', from);
  assertStampedHere('focusDim', from);
  assert.deepEqual(heard, [['uiFont', 'focusDim']]);
  assert.deepEqual(disk().unrelated, { kept: true });

  // A value already held keeps its stamp, in either write.
  const before = stamps();
  assert.equal(writePrefsChecked({ edits: { uiFont: 'Mono' } }).wrote, false);
  writePrefs({ uiFont: 'Mono', focusDim: 8 });
  assert.deepEqual(stamps(), before);

  // A local pref alone: written, never stamped, no one told.
  assert.equal(writePrefsChecked({ edits: { trashTTLDays: 7, linkOpenTarget: 'system' } }).wrote, true);
  assert.deepEqual(stamps(), before);
  assert.equal(heard.length, 1);
});

test('a seed and the migration from SQLite stamp nothing and tell no one', () => {
  assert.deepEqual(writePrefsChecked({ seeds: { focusDim: 8, uiFont: 'Mono' } }).applied, ['focusDim']);
  assert.equal(disk().prefs?.focusDim, 8);
  assert.equal(disk().prefsSync, undefined);

  setDisk({ unrelated: { kept: true } });
  mock.method(console, 'log', () => {});
  migrateFromSqlite({ uiFont: 'Mono', focusDim: 12, sidebarExpanded: { a: true } });
  assert.deepEqual(disk().prefs, { uiFont: 'Mono', focusDim: 12 });
  assert.equal(disk().prefsSync, undefined);
  assert.deepEqual(heard, []);
});

test('the plain writes (an older window, update_settings, the notification level) stamp only the shared prefs whose value changed', () => {
  const from = Date.now();
  writePrefs({ uiFont: 'Inter', composerFontSize: SERVER_PREF_DEFAULTS.composerFontSize, focusDim: 8, notifications: 'off', trashTTLDays: 0, sidebarExpanded: true });
  assert.deepEqual(disk().prefs, { uiFont: 'Inter', composerFontSize: SERVER_PREF_DEFAULTS.composerFontSize, focusDim: 8, notifications: 'off', trashTTLDays: 0 });
  assert.deepEqual(Object.keys(stamps()).sort(), ['focusDim', 'notifications']);
  assertStampedHere('focusDim', from);
  assertStampedHere('notifications', from);
  assert.deepEqual(heard, [['focusDim', 'notifications']]);

  // A write its verify refuses (update_settings' conflict) stamps nothing.
  const before = stamps();
  const conflict = new Error('setting changed');
  assert.throws(() => writePrefs({ focusDim: 12 }, () => { throw conflict; }), (error) => error === conflict);
  assert.deepEqual(stamps(), before);
  assert.equal(disk().prefs?.focusDim, 8);
  assert.equal(heard.length, 1);
});

test("an edit after a stamp from a machine whose clock runs ahead is stamped after it", () => {
  const ahead = Date.now() + HOUR;
  assert.deepEqual(importSharedPrefs(file({ uiFont: { value: 'Serif', at: ahead, by: 'clock-ahead' } })), ['uiFont']);
  assert.deepEqual(stamps().uiFont, { at: ahead, by: 'clock-ahead' });
  writePrefsChecked({ edits: { uiFont: 'Mono' } });
  assert.deepEqual(stamps().uiFont, { at: ahead + 1, by: host });
  writePrefs({ uiFont: 'Inter' });
  assert.deepEqual(stamps().uiFont, { at: ahead + 2, by: host });
});

test('the export holds every shared pref, set or default, with its stamp, and no local one', () => {
  writePrefsChecked({ edits: { focusDim: 8, trashTTLDays: 0 } });
  const exported = exportSharedPrefs();
  assert.ok(isSharedPrefsFile(exported));
  assert.equal(exported.version, 1);
  assert.deepEqual(Object.keys(exported.entries), [...SHARED_SERVER_PREFS]);
  assert.deepEqual(exported.entries.uiFont, { value: 'Inter', at: 0, by: host }, 'set, never stamped');
  assert.deepEqual(exported.entries.focusDim, { value: 8, at: stamps().focusDim.at, by: host });
  assert.deepEqual(exported.entries.terminalPalette, { value: SERVER_PREF_DEFAULTS.terminalPalette, at: 0, by: host }, 'a default');
  assert.equal('trashTTLDays' in exported.entries, false);

  fs.rmSync(configPath);
  const fresh = exportSharedPrefs();
  assert.deepEqual(fresh.entries, Object.fromEntries(SHARED_SERVER_PREFS.map((key) => [key, { value: SERVER_PREF_DEFAULTS[key], at: 0, by: host }])));
});

test('a merge takes each newer entry with its stamp, ignores older ones, breaks a tie by machine name and reports the values it changed', () => {
  const at = { at: T, by: 'mac' };
  setDisk({
    unrelated: { kept: true },
    prefs: { uiFont: 'Inter', focusDim: 8, composerFontSize: 14.5, showSidebarTimestamps: true },
    prefsSync: { uiFont: at, focusDim: at, composerFontSize: at, showSidebarTimestamps: at },
  });
  const changed = importSharedPrefs(file({
    uiFont: { value: 'Mono', at: T + 1, by: 'devdesktop' },
    focusDim: { value: 12, at: T - 1, by: 'zzz' },
    composerFontSize: { value: 18, at: T, by: 'mad' },
    showSidebarTimestamps: { value: false, at: T, by: 'mab' },
    // Newer, with the value held: only its stamp is taken.
    followUpCount: { value: SERVER_PREF_DEFAULTS.followUpCount, at: T + 5, by: 'devdesktop' },
  }), { now: T + HOUR });
  assert.deepEqual(changed, ['uiFont', 'composerFontSize']);
  assert.deepEqual(disk().prefs, { uiFont: 'Mono', focusDim: 8, composerFontSize: 18, showSidebarTimestamps: true, followUpCount: SERVER_PREF_DEFAULTS.followUpCount });
  assert.deepEqual(disk().prefsSync, {
    uiFont: { at: T + 1, by: 'devdesktop' }, focusDim: at, composerFontSize: { at: T, by: 'mad' }, showSidebarTimestamps: at,
    followUpCount: { at: T + 5, by: 'devdesktop' },
  });
  assert.deepEqual(disk().unrelated, { kept: true });
  assert.deepEqual(heard, [], 'a merge tells no listener');

  // Merging the same file again changes nothing and writes nothing.
  const before = inode();
  assert.deepEqual(importSharedPrefs(file({ uiFont: { value: 'Mono', at: T + 1, by: 'devdesktop' } }), { now: T + HOUR }), []);
  assert.equal(inode(), before);
});

test('a merge ignores values of another kind or too large, times more than a day ahead, and local or unknown prefs', () => {
  const now = T;
  const by = 'devdesktop';
  const before = inode();
  const ignored = importSharedPrefs(file({
    focusDim: { value: '8', at: now, by },
    messageFontSize: { value: null, at: now, by },
    composerFontSize: { value: Number.NaN, at: now, by },
    showSidebarTimestamps: { value: 'true', at: now, by },
    terminalAccentOverrides: { value: ['#ff0000'], at: now, by },
    enableFollowUps: { value: { on: true }, at: now, by },
    terminalPalette: { value: 'x'.repeat(257), at: now, by },
    userInstructions: { value: 'x'.repeat(USER_INSTRUCTIONS_MAX_LENGTH + 1), at: now, by },
    sidebarDensity: { value: 'compact', at: now + DAY + 1, by },
    uiFont: { value: 'Inter', at: now, by: 'x'.repeat(257) },
    trashTTLDays: { value: 0, at: now, by },
    enableAgentRuns: { value: true, at: now, by },
    bogus: { value: 1, at: now, by },
    // Retired (Pane dividers, 2026-12-21): another machine's value is ignored.
    paneRules: { value: false, at: now, by },
    // Retired (Digest, 2026-12-24).
    digestEnabled: { value: true, at: now, by },
  }), { now });
  assert.deepEqual(ignored, []);
  assert.equal(inode(), before, 'nothing was written');

  // The same checks with preferTheirs.
  assert.deepEqual(importSharedPrefs(file({
    focusDim: { value: '8', at: 0, by }, sidebarDensity: { value: 'compact', at: now + DAY + 1, by }, trashTTLDays: { value: 0, at: 0, by },
  }), { now, preferTheirs: true }), []);
  assert.equal(inode(), before);

  // At the limits: taken.
  const big = { accent: 'x'.repeat(4096 - JSON.stringify({ accent: '' }).length) };
  assert.equal(JSON.stringify(big).length, 4096);
  assert.deepEqual(importSharedPrefs(file({
    terminalAccentOverrides: { value: big, at: now, by },
    terminalPalette: { value: 'p'.repeat(256), at: now, by },
    sidebarDensity: { value: 'compact', at: now + DAY, by },
    userInstructions: { value: 'u'.repeat(USER_INSTRUCTIONS_MAX_LENGTH), at: now, by },
  }), { now }), ['terminalPalette', 'terminalAccentOverrides', 'sidebarDensity', 'userInstructions']);
  assert.equal(importSharedPrefs(file({ terminalAccentOverrides: { value: { ...big, more: 1 }, at: now + 1, by } }), { now }).length, 0, 'over 4096 bytes');
  assert.equal(disk().prefs?.trashTTLDays, undefined);
});

test("preferTheirs takes the other machine's values, older or not, with their stamps", () => {
  setDisk({ prefs: { uiFont: 'Inter', focusDim: 8 }, prefsSync: { uiFont: { at: T + 10, by: 'mac' }, focusDim: { at: T + 10, by: 'mac' } } });
  const theirs = file({
    uiFont: { value: 'Mono', at: 0, by: 'devdesktop' },
    focusDim: { value: 8, at: 0, by: 'devdesktop' },
    showSidebarTimestamps: { value: 'yes', at: 0, by: 'devdesktop' },
    trashTTLDays: { value: 0, at: 0, by: 'devdesktop' },
  });
  assert.deepEqual(importSharedPrefs(theirs, { now: T + HOUR, preferTheirs: true }), ['uiFont']);
  assert.deepEqual(disk().prefs, { uiFont: 'Mono', focusDim: 8 });
  assert.deepEqual(disk().prefsSync, { uiFont: { at: 0, by: 'devdesktop' }, focusDim: { at: 0, by: 'devdesktop' } });
  assert.deepEqual(heard, []);

  // Now the machines agree: neither kind of merge writes.
  const before = inode();
  assert.deepEqual(importSharedPrefs(theirs, { now: T + HOUR }), []);
  assert.deepEqual(importSharedPrefs(theirs, { now: T + HOUR, preferTheirs: true }), []);
  assert.equal(inode(), before);
});

test("merging this machine's own export changes nothing and writes nothing", () => {
  writePrefsChecked({ edits: { focusDim: 8 } });
  const before = inode();
  const exported = exportSharedPrefs();
  assert.deepEqual(importSharedPrefs(exported), []);
  assert.deepEqual(importSharedPrefs(exported, { preferTheirs: true }), []);
  assert.equal(inode(), before);
});

test('a claim writes every shared pref it holds, stamped now by this machine, and after any stamp ahead of it', () => {
  setDisk({ unrelated: { kept: true }, prefs: { uiFont: 'Inter', focusDim: 8, trashTTLDays: 0 }, prefsSync: { focusDim: { at: T + HOUR, by: 'clock-ahead' } } });
  claimSharedPrefs(T);
  const { prefs, prefsSync, unrelated } = disk();
  assert.deepEqual(unrelated, { kept: true });
  assert.deepEqual(prefs, {
    ...Object.fromEntries(SHARED_SERVER_PREFS.map((key) => [key, SERVER_PREF_DEFAULTS[key]])),
    uiFont: 'Inter', focusDim: 8, trashTTLDays: 0,
  });
  assert.deepEqual(prefsSync, {
    ...Object.fromEntries(SHARED_SERVER_PREFS.map((key) => [key, { at: T, by: host }])),
    focusDim: { at: T + HOUR + 1, by: host },
  });
  assert.deepEqual(heard, [], 'a claim tells no listener');

  // Every entry it exports now outranks one no one stamped.
  for (const entry of Object.values(exportSharedPrefs().entries)) assert.ok(entry.at >= T);
});

test('listeners hear changes a person made here, not merges, claims or seeds; one that fails leaves the write standing', async () => {
  const errors = mock.method(console, 'error', () => {});
  const releaseThrowing = onSharedPrefsChanged(() => { throw new Error('listener failed'); });
  const releaseRejecting = onSharedPrefsChanged(async () => { throw new Error('listener rejected'); });
  try {
    const result = writePrefsChecked({ edits: { uiFont: 'Mono' } });
    assert.equal(result.wrote, true);
    assert.equal(disk().prefs?.uiFont, 'Mono');
  } finally {
    releaseThrowing();
    releaseRejecting();
  }
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(errors.mock.callCount(), 2);
  assert.deepEqual(heard, [['uiFont']]);

  assert.equal(writePrefsChecked({ seeds: { phoneTextSize: 'm' } }).wrote, true);
  assert.deepEqual(importSharedPrefs(file({ focusDim: { value: 8, at: Date.now(), by: 'devdesktop' } })), ['focusDim']);
  claimSharedPrefs();
  assert.deepEqual(heard, [['uiFont']]);

  unsubscribe();
  writePrefs({ uiFont: 'Inter' });
  assert.deepEqual(heard, [['uiFont']], 'unsubscribed');
});

test('retired messageFont values are ignored by writes, exports and incoming sync', () => {
  setDisk({ prefs: { messageFont: 'Source Serif 4', uiFont: 'Inter' } });
  writePrefs({ messageFont: 'Geist' });
  assert.equal(disk().prefs?.messageFont, 'Source Serif 4');
  assert.equal(exportSharedPrefs().entries.messageFont, undefined);
  assert.deepEqual(importSharedPrefs(file({ messageFont: { value: 'Geist', at: T, by: 'other' } }), { now: T }), []);
});
