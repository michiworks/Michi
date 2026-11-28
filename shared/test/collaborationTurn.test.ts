import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  calledShowToUser,
  continuedTurnId,
  isCollaborationInput,
  isShowToUserToolTitle,
  isSilentCollaborationTurn,
} from '../src/collaborationTurn';

const message = { threadMessage: { fromNodeId: 'n-peer', fromTitle: 'Peer', hop: 1 } };
const reply = { threadMessage: { fromNodeId: 'n-peer', kind: 'reply', hop: 2 } };
const planStep = { threadMessage: { fromNodeId: 'n-self', plan: { runId: 'mm_1', step: 'answer' } } };
const companion = { threadMessage: { fromNodeId: 'n-agent' }, companionSend: { runId: 'r1', via: 'card' } };
const scheduled = { scheduledJobId: 'job-1' };

test('show_to_user is matched in every runtime spelling, and only as a Michi tool', () => {
  for (const title of ['mcp____michi_internal____show_to_user', 'show_to_user', '@michi/show_to_user', 'Running: @michi/show_to_user',
    'mcp__michi-tools__show_to_user', 'michi_internal____show_to_user', 'SHOW_TO_USER']) {
    assert.equal(isShowToUserToolTitle(title), true, title);
  }
  for (const title of ['mcp__other__show_to_user', 'show_blocks', 'mcp____michi_internal____send_to_thread', 'show_to_user_later']) {
    assert.equal(isShowToUserToolTitle(title), false, title);
  }
});

test('a show_to_user call that failed or was refused showed nothing, whatever status its runtime gave it', () => {
  const call = (status: string, output?: string) => [{ title: 'mcp____michi_internal____show_to_user', status, ...(output !== undefined ? { output } : {}) }];
  assert.equal(calledShowToUser(call('completed', 'Shown to the user.')), true);
  assert.equal(calledShowToUser(call('completed')), true, 'a runtime that reports no output');
  assert.equal(calledShowToUser(call('in_progress')), true, 'a call the turn ended on is stamped completed with it');
  assert.equal(calledShowToUser(call('failed')), false);
  for (const output of ['INVALID_ARGUMENT: text is required', 'NOT_FOLDED: the user reads this turn directly',
    'MCP error -32602: Input validation error: text', 'REFUSED: not in this lane']) {
    assert.equal(calledShowToUser(call('completed', output)), false, output);
  }
  assert.equal(calledShowToUser([{ title: 'Read', status: 'completed' }]), false);
});

test('a continuation Michi sent names the turn it continued', () => {
  assert.equal(continuedTurnId({ autoContinue: { n: 1, of: 3, reason: 'max_tokens', fromTurnId: 't-1' } }), 't-1');
  assert.equal(continuedTurnId({ autoContinue: { n: 1 } }), null, 'unreadable');
  assert.equal(continuedTurnId(message), null);
  assert.equal(continuedTurnId(null), null);
});

test('collaboration inputs: thread messages and replies; a scheduled run is read as it is', () => {
  assert.equal(isCollaborationInput(message), true);
  assert.equal(isCollaborationInput(reply), true);
  assert.equal(isCollaborationInput(scheduled), false, 'the user set the job up to read its answer');
  assert.equal(isCollaborationInput(planStep), false, 'a multi-model plan the user started');
  assert.equal(isCollaborationInput(companion), false, 'the Companion following up a conversation it started');
  assert.equal(isCollaborationInput(undefined), false, 'a person wrote it');
  assert.equal(isCollaborationInput({ autoContinue: { n: 1, reason: 'max_tokens' } }), false, 'a continuation of the turn before');
  assert.equal(isCollaborationInput({ threadMessage: { fromNodeId: '' } }), false, 'unreadable metadata is no thread message');
});

test('a collaboration turn is silent unless it called show_to_user or a person steered into it', () => {
  const shown = [{ title: 'mcp____michi_internal____show_to_user', status: 'completed' }];
  assert.equal(isSilentCollaborationTurn({ input: message, toolCalls: [] }), true);
  assert.equal(isSilentCollaborationTurn({ input: message, toolCalls: shown }), false);
  assert.equal(isSilentCollaborationTurn({ input: scheduled, toolCalls: [] }), false, 'a scheduled run');
  assert.equal(isSilentCollaborationTurn({ input: undefined, toolCalls: [] }), false, 'a person turn');
  assert.equal(isSilentCollaborationTurn({ input: message, toolCalls: [], steered: [{}] }), false,
    'the person wrote into it');
  assert.equal(isSilentCollaborationTurn({ input: message, toolCalls: [], steered: [reply] }), true,
    'a steer Michi sent is no person');
});
