/**
 * MCP elicitation in a Claude chat: a typed form from a user's MCP server
 * is asked on the user-input card; everything else is declined or cancelled.
 */
import { test, describe, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import type { NormalizedEvent } from '../src/services/chatEvents';
import {
  newScriptedSession as newSession, restoreClaudeSpawn as restoreSpawn, runningScriptedTurn as runningTurn,
  stubClaudeSpawn as stubSpawn, until,
} from './helpers/claudeScriptedChild';

const SCHEMA = {
  type: 'object',
  properties: {
    color: { type: 'string', title: 'Color', enum: ['red', 'blue'] },
    confirm: { type: 'boolean', title: 'Confirm' },
  },
  required: ['color'],
};
const form = (overrides: Record<string, unknown> = {}) =>
  ({ serverName: 'paint', message: 'Pick', mode: 'form', requestedSchema: SCHEMA, ...overrides });

describe('ClaudeSession MCP elicitation', () => {
  beforeEach(() => { stubSpawn(); mock.restoreAll(); });
  afterEach(() => { restoreSpawn(); mock.restoreAll(); });

  test('a typed form is asked under the server name and answered with typed content', async () => {
    const { session, child } = await newSession();
    try {
      const turn = await runningTurn(session, child);
      const reply = (session as any).elicit(form(), new AbortController().signal);
      await until(() => turn.events.some((ev) => ev.kind === 'user_input_request'), 'the card');
      const request = turn.events.find((ev) => ev.kind === 'user_input_request') as Extract<NormalizedEvent, { kind: 'user_input_request' }>;
      assert.equal(request.questions.length, 2);
      assert.ok(request.questions.every((q) => q.header === 'paint'));
      const answers = request.questions.map((q) => (q.field
        ? { question: q.question, answer: 'true', value: true } : { question: q.question, answer: 'blue' }));
      session.respondToUserInput(request.requestId, answers);
      assert.deepEqual(await reply, { action: 'accept', content: { color: 'blue', confirm: true } });
      await until(() => turn.events.some((ev) => ev.kind === 'user_input_resolved'), 'the resolved card');
      child.result();
      await turn.done;
    } finally { await session.dispose(); }
  });

  test('a request Michi cannot ask is declined without a card', async () => {
    const { session, child } = await newSession();
    try {
      const turn = await runningTurn(session, child);
      const signal = new AbortController().signal;
      const declined = { action: 'decline' };
      assert.deepEqual(await (session as any).elicit(form({ mode: 'url', url: 'https://x' }), signal), declined);
      assert.deepEqual(await (session as any).elicit(form({ serverName: '__michi_internal__' }), signal), declined);
      assert.deepEqual(await (session as any).elicit(form({ requestedSchema: { type: 'object' } }), signal), declined);
      (session as any).permissionBroker = {};
      assert.deepEqual(await (session as any).elicit(form(), signal), declined);
      (session as any).permissionBroker = undefined;
      assert.equal(turn.events.some((ev) => ev.kind === 'user_input_request'), false);
      child.result();
      await turn.done;
    } finally { await session.dispose(); }
  });

  test('an aborted signal cancels and clears the pending card', async () => {
    const { session, child } = await newSession();
    try {
      const turn = await runningTurn(session, child);
      const controller = new AbortController();
      const reply = (session as any).elicit(form(), controller.signal);
      await until(() => turn.events.some((ev) => ev.kind === 'user_input_request'), 'the card');
      controller.abort();
      assert.deepEqual(await reply, { action: 'cancel' });
      assert.equal((session as any).pendingUserInputs.size, 0);
      assert.deepEqual(await (session as any).elicit(form(), controller.signal), { action: 'cancel' });
      child.result();
      await turn.done;
    } finally { await session.dispose(); }
  });
});
