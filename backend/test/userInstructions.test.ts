import { isolatedConfigDir } from './isolatedConfigDir';
import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { USER_INSTRUCTIONS_MAX_LENGTH } from 'michi-shared';
import { writePrefs } from '../src/services/prefsConfig';
import { readUserInstructions, userInstructionsFor } from '../src/agents/userInstructions';
import { createMichiRuntimeHost } from '../src/agents/michiRuntimeHost';
import { assistantToolProfile } from '../src/assistant/policy';

afterEach(() => {
  fs.rmSync(path.join(isolatedConfigDir, 'config.json'), { force: true });
});

test('reads the saved instructions trimmed and capped; none when unset or blank', () => {
  assert.equal(readUserInstructions(), null);
  writePrefs({ userInstructions: '  \n ' });
  assert.equal(readUserInstructions(), null);
  writePrefs({ userInstructions: '  Reply in Chinese.\n' });
  assert.equal(readUserInstructions(), 'Reply in Chinese.');
  writePrefs({ userInstructions: 'x'.repeat(USER_INSTRUCTIONS_MAX_LENGTH + 10) });
  assert.equal(readUserInstructions()?.length, USER_INSTRUCTIONS_MAX_LENGTH);
});

test('chats and the Michi assistant get them; Pages upkeep and check-ins do not', () => {
  writePrefs({ userInstructions: 'Reply in Chinese.' });
  assert.equal(userInstructionsFor(undefined), 'Reply in Chinese.');
  assert.equal(userInstructionsFor({ allowedToolNames: ['read'] }), 'Reply in Chinese.');
  assert.equal(userInstructionsFor(assistantToolProfile('main')), 'Reply in Chinese.');
  assert.equal(userInstructionsFor(assistantToolProfile('checkin')), null);
  assert.equal(userInstructionsFor({ maintenance: true }), null);
});

test('both first-message prompts of the runtime host carry them, read when the session starts', () => {
  const { prompt } = createMichiRuntimeHost();
  assert.doesNotMatch(prompt.firstTurnPrefix({ cwd: '/w' }), /how you work with them/);
  writePrefs({ userInstructions: 'Lead with the conclusion.' });
  assert.match(prompt.firstTurnPrefix({ cwd: '/w' }), /how you work with them[^\n]*\n\nLead with the conclusion\./);
  assert.match(prompt.preamble({ cwd: '/w', enableFollowUps: true }), /\n\nLead with the conclusion\./);
  assert.doesNotMatch(prompt.firstTurnPrefix({ cwd: '/w', toolProfile: assistantToolProfile('checkin') }), /Lead with the conclusion/);
});
