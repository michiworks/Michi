import assert from 'node:assert/strict';
import { test } from 'node:test';

import { contentFromIncomingMessage } from '../src/services/messageSerialization';

const id = 'steer-c3999cf6ce9f462cb72019fcc3fb5368';
const marker = (text = 'Changed the recommendation to cobalt.', messageId = id) => `[STEERING ${messageId}: ${text}]`;

test('legacy serialization removes metadata from answers but not user examples', () => {
  assert.equal(contentFromIncomingMessage({ role: 'assistant', blocks: [{ kind: 'answer', rawText: `Answer\n${marker()}` }] }).trim(), 'Answer');
  assert.equal(contentFromIncomingMessage({ role: 'user', content: marker() }), marker());
});
