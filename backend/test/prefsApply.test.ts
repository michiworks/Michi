import { isolatedConfigDir } from './isolatedConfigDir';
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChatSettingsChangedKey } from 'michi-shared';
import { closeDb, initDb } from '../src/services/db';
import { getNotificationLevel, setNotificationLevel } from '../src/services/attention/notificationLevel';
import { subscribeChatSettings } from '../src/services/chatSettingEvents';
import { applyChangedPrefs, setPrefsWrittenHandler } from '../src/services/prefsApply';

const writeConfigPrefs = (prefs: Record<string, unknown>) => writeFileSync(join(isolatedConfigDir, 'config.json'), JSON.stringify({ prefs }));

let handled = 0;
let told: ChatSettingsChangedKey[] = [];
let release: () => void = () => {};
before(() => initDb());
after(() => closeDb());
beforeEach(() => {
  handled = 0;
  setPrefsWrittenHandler(() => { handled += 1; });
  setNotificationLevel('all');
  release();
  told = [];
  release = subscribeChatSettings(undefined, (key) => told.push(key));
});

test('merged prefs run what PUT /prefs runs once and have every open window read them again', async () => {
  writeConfigPrefs({ terminalPalette: 'bone', notifications: 'off' });
  await applyChangedPrefs(['terminalPalette', 'userInstructions']);
  assert.equal(handled, 1);
  assert.deepEqual(told, ['prefs']);
  // The notifier's copy follows only a change of the level itself.
  assert.equal(getNotificationLevel(), 'all');
});

test('a merged notification level becomes the one the desktop notifier reads, when it is one', async () => {
  writeConfigPrefs({ notifications: 'approval-only' });
  await applyChangedPrefs(['notifications']);
  assert.equal(getNotificationLevel(), 'approval-only');
  assert.equal(handled, 1);
  assert.deepEqual(told, ['prefs']);

  writeConfigPrefs({ notifications: 'loud' });
  await applyChangedPrefs(['notifications']);
  assert.equal(getNotificationLevel(), 'approval-only');
});

test('nothing merged: nothing runs and no window is told', async () => {
  writeConfigPrefs({ notifications: 'off' });
  await applyChangedPrefs([]);
  assert.equal(handled, 0);
  assert.deepEqual(told, []);
  assert.equal(getNotificationLevel(), 'all');
});

test('a handler that fails does not fail the merge: the level and the windows still follow', async () => {
  setPrefsWrittenHandler(async () => { throw new Error('runtime switch failed'); });
  writeConfigPrefs({ notifications: 'off' });
  await applyChangedPrefs(['notifications', 'terminalPalette']);
  assert.equal(getNotificationLevel(), 'off');
  assert.deepEqual(told, ['prefs']);
});

test('installation-wide prefs reach every window of this backend, whoever its feed belongs to', async () => {
  const previous = process.env.MICHI_CLOUD;
  process.env.MICHI_CLOUD = '1';
  const alice: ChatSettingsChangedKey[] = [];
  const releaseAlice = subscribeChatSettings('alice', (key) => alice.push(key));
  try {
    await applyChangedPrefs(['cornerRadius']);
    assert.deepEqual(alice, ['prefs']);
    assert.deepEqual(told, ['prefs']);
  } finally {
    releaseAlice();
    if (previous === undefined) delete process.env.MICHI_CLOUD; else process.env.MICHI_CLOUD = previous;
  }
});
