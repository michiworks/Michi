import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  companionPostRunId,
  encodeChatStreamEvent,
  parseChatStreamEvent,
  parseCompanionTurnMetadata,
  parseTurnStartAssistantMetadata,
  type ChatStreamEvent,
} from '../src/index';

const turnStart = (data: Record<string, unknown>) => {
  const event = parseChatStreamEvent('turn_start', JSON.stringify(data));
  assert.ok(event && event.event === 'turn_start');
  return event.data;
};

describe('turn_start for a posted check-in (DESIGN-v2 §3.3, W0 review #1)', () => {
  test('carries the post metadata, so an open window renders it as a post at once', () => {
    const data = turnStart({
      turnId: 'cmp-post-cmr-1', assistantId: 'cmp-post-cmr-1', nodeId: 'n-v', userText: '', selfInitiated: true,
      assistantMetadata: { companionPost: { runId: 'cmr-1', kind: 'heartbeat', changes: [{ kind: 'page', id: 'p1', applied: 2, proposed: 0, junk: 1 }] }, usageSummary: {} },
    });
    assert.deepEqual(data.assistantMetadata, { companionPost: { runId: 'cmr-1', kind: 'heartbeat', changes: [{ kind: 'page', id: 'p1', applied: 2, proposed: 0 }] } });
    assert.equal(companionPostRunId(data.assistantId), 'cmr-1', 'the id alone also names the run');
  });

  test('drops assistant metadata that says nothing well-formed', () => {
    for (const assistantMetadata of [undefined, null, 'x', [], {}, { companionPost: { runId: 'cmr-1', kind: 'poll' } }, { usageSummary: {} }]) {
      const data = turnStart({ turnId: 't', assistantId: 'a', nodeId: 'n', userText: 'hi', assistantMetadata });
      assert.equal('assistantMetadata' in data, false, JSON.stringify(assistantMetadata));
      assert.equal(parseTurnStartAssistantMetadata(assistantMetadata), undefined);
    }
  });

  test('still passes the user message metadata, its companionTurn lines included (W0 review #4)', () => {
    const data = turnStart({ turnId: 't', assistantId: 'a', nodeId: 'n', userText: 'hi', userMetadata: { companionTurn: { startTaint: 'checkin' } } });
    assert.deepEqual(parseCompanionTurnMetadata(data.userMetadata?.companionTurn), { startTaint: 'checkin' });
  });

  test('encodes and parses back to the same frame', () => {
    const frame: ChatStreamEvent = {
      event: 'turn_start',
      data: {
        turnId: 'cmp-post-cmr-1', assistantId: 'cmp-post-cmr-1', nodeId: 'n-v', userText: '', selfInitiated: true, startedAt: 5,
        assistantMetadata: { companionPost: { runId: 'cmr-1', kind: 'brief', changes: [] } },
      },
    };
    const [eventLine, dataLine] = encodeChatStreamEvent(frame).split('\n');
    assert.deepEqual(parseChatStreamEvent(eventLine!.slice('event: '.length), dataLine!.slice('data: '.length)), frame);
  });
});

describe('user input with form fields', () => {
  test('a question keeps a field that parses and drops one that does not; an answer keeps a typed value', () => {
    const nights = { key: 'n', label: 'Nights', type: 'number', min: 1, unit: 'nights' };
    const request = parseChatStreamEvent('user_input_request', JSON.stringify({ requestId: 1, questions: [
      { question: 'Nights?', options: [], multiSelect: false, field: nights },
      { question: 'Broken?', options: [], multiSelect: false, field: { key: 'b', label: 'B', type: 'slider' } },
    ] }));
    assert.ok(request && request.event === 'user_input_request');
    assert.deepEqual(request.data.questions.map((q) => q.field), [nights, undefined]);
    const resolved = parseChatStreamEvent('user_input_resolved', JSON.stringify({ requestId: 1, answers: [
      { question: 'Nights?', answer: '3 nights', value: 3 },
      { question: 'Broken?', answer: 'x', value: { not: 'a value' } },
    ] }));
    assert.ok(resolved && resolved.event === 'user_input_resolved');
    assert.deepEqual(resolved.data.answers, [{ question: 'Nights?', answer: '3 nights', value: 3 }, { question: 'Broken?', answer: 'x' }]);
  });
});

describe("user input that is one of Michi's own approvals", () => {
  const options = [{ label: 'Create' }, { label: 'Cancel' }];
  const parse = (question: Record<string, unknown>) => {
    const request = parseChatStreamEvent('user_input_request', JSON.stringify({ requestId: 1, questions: [{ question: 'Create “Digest”?', options, multiSelect: false, ...question }] }));
    assert.ok(request && request.event === 'user_input_request');
    return request.data.questions[0].approval;
  };

  test('keeps an approval that names two of its options, and how to draw it', () => {
    const approval = {
      approve: 'Create', decline: 'Cancel', verb: 'Create', subject: 'Digest',
      week: { days: [5, 1, 1, 9], time: '18:30', zone: 'GMT+9' },
      facts: [{ icon: 'permissions', strong: 'Trust', text: 'runs tools without asking', tone: 'warn' }, { icon: 'workspace', text: 'Research' }],
      body: { text: 'Summarize.' }, note: 'This conversation read outside content',
    };
    assert.deepEqual(parse({ approval }), { ...approval, week: { days: [1, 5], time: '18:30', zone: 'GMT+9' } }, 'days deduplicated, in range, in order');
    assert.deepEqual(parse({ approval: { approve: 'Create', decline: 'Cancel', danger: true } }), { approve: 'Create', decline: 'Cancel', danger: true });
  });

  test('drops one whose choices are not its options, and parts that do not parse', () => {
    assert.equal(parse({ approval: { approve: 'Yes', decline: 'Cancel' } }), undefined);
    assert.equal(parse({ approval: { approve: 'Create', decline: 'Create' } }), undefined);
    assert.equal(parse({ approval: { approve: 'Create', decline: 'Cancel' }, multiSelect: true }), undefined, 'a multi-select question is never one');
    assert.deepEqual(parse({ approval: {
      approve: 'Create', decline: 'Cancel', verb: 'Create', danger: 'yes', week: { days: [], time: '18:30' },
      facts: [{ icon: 'rocket', text: 'x' }, { icon: 'thread', text: '' }, { icon: 'thread', text: 'One thread', tone: 'loud' }], body: { text: ' ' },
    } }), { approve: 'Create', decline: 'Cancel', facts: [{ icon: 'thread', text: 'One thread' }] }, 'a verb needs its subject; unknown icons and tones go');
  });
});
