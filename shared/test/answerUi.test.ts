import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ANSWER_UI_LIMITS, parseAnswerUiFrameMessage } from '../src/answerUi';

const tree = (nodes: unknown = [{ t: 'Text', p: {}, c: ['hello'] }]) =>
  ({ type: 'answer-ui:tree', channel: 'channel', program: 'program', rev: 1, seq: 0, nodes });

test('accepts exact ready, error and catalog trees with JSON props and handler references', () => {
  for (const message of [
    { type: 'answer-ui:ready', channel: '' },
    { type: 'answer-ui:error', channel: 'channel', program: 'program', rev: 1, seq: 2, message: 'Failed' },
    tree([{ t: 'Button', p: { onClick: { $fn: 42 }, data: [null, true, 1, { label: 'ok' }] }, c: ['Go'] }]),
  ]) assert.deepEqual(parseAnswerUiFrameMessage(message), message);
});

test('rejects unknown components, bad keys, non-JSON values and malformed shapes', () => {
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  for (const message of [
    tree([{ t: 'iframe', p: {}, c: [] }]),
    tree([{ t: 'constructor', p: {}, c: [] }]),
    ...['on-click', '_data', 'a'.repeat(42)].map(key => tree([{ t: 'Text', p: { [key]: 1 }, c: [] }])),
    ...[() => 1, undefined, NaN, Infinity, new Date(), cycle, { nested: () => 1 }].map(value =>
      tree([{ t: 'Text', p: { value }, c: [] }])),
    tree([{ t: 'Button', p: { onClick: { $fn: -1 } }, c: [] }]),
    { ...tree(), extra: 1 },
    { ...tree(), rev: -1 },
    { ...tree(), seq: undefined },
    { ...tree(), channel: '' },
    tree([{ t: 'Text', p: {}, c: [], extra: 1 }]),
    tree(Array(2)),
  ]) assert.equal(parseAnswerUiFrameMessage(message), null);
});

test('bounds text, total UTF-8 bytes, node count and nested depth', () => {
  let deep: unknown = 'end';
  for (let index = 0; index <= ANSWER_UI_LIMITS.depth; index++) deep = { t: 'Stack', p: {}, c: [deep] };
  for (const message of [
    tree(['a'.repeat(ANSWER_UI_LIMITS.stringChars + 1)]),
    tree(Array(30).fill('界'.repeat(ANSWER_UI_LIMITS.stringChars))),
    tree(Array(ANSWER_UI_LIMITS.nodes + 1).fill('a')),
    tree([deep]),
  ]) assert.equal(parseAnswerUiFrameMessage(message), null);
});
