import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  homeRunWrittenBlocks, homeRunWrittenBlocksFromJson, parseHomeRunWrittenBlocks,
} from '../src/services/metaAgent/homeRunDisplay';

const snapshot = (block: unknown, exists = true) => ({ kind: 'block', exists, block });

test('home display keeps applied/proposed order, title/heading preference and distinct names', () => {
  const result = {
    applied: [
      { after: snapshot({ title: '  Priorities  ', text: '# Ignored title' }) },
      { after: snapshot({ type: 'markdown', text: 'Intro\n\n### Progress\n\nDetails' }) },
      { after: snapshot({ type: 'heading', text: 'Next steps\nSecond line' }) },
      { after: snapshot({ type: 'markdown', text: 'Paragraphs are not names' }) },
    ],
    proposed: [
      { after: snapshot({ title: 'Priorities' }) },
      { after: snapshot({ title: 'Proposed block' }) },
    ],
  };
  assert.deepEqual(homeRunWrittenBlocks(result), ['Priorities', 'Progress', 'Next steps', 'Proposed block']);
  assert.deepEqual(homeRunWrittenBlocksFromJson(JSON.stringify(result)), homeRunWrittenBlocks(result));
});

test('home display uses before only when after is not an existing block, including deletions', () => {
  assert.deepEqual(homeRunWrittenBlocks({
    applied: [
      { after: snapshot(null, false), before: snapshot({ title: 'Deleted' }) },
      { after: { kind: 'database', exists: true }, before: snapshot({ title: 'Fallback' }) },
      { before: snapshot({ title: 'Before only' }) },
      { after: snapshot({ text: 'Unnamed replacement' }), before: snapshot({ title: 'Do not revive' }) },
      { before: snapshot({ title: 'Already absent' }, false) },
    ],
  }), ['Deleted', 'Fallback', 'Before only']);
});

test('missing and malformed home results remain displayable with no invented names', () => {
  for (const value of [null, undefined, false, 'text', [], {}, { applied: 'bad', proposed: {} }, { applied: [null, 1, false, {}, { after: null }] }]) {
    assert.deepEqual(homeRunWrittenBlocks(value), []);
  }
  for (const value of [null, '', '{broken', '{"applied":[null]}']) {
    assert.deepEqual(homeRunWrittenBlocksFromJson(value), []);
  }
});

test('display projection distinguishes missing/corrupt data from a valid empty summary', () => {
  assert.deepEqual(parseHomeRunWrittenBlocks('[]'), []);
  assert.deepEqual(parseHomeRunWrittenBlocks('["A","B","A"]'), ['A', 'B']);
  for (const value of [null, '', '{broken', '{}', 'null', '[1]', '[""]', '[" A "]']) {
    assert.equal(parseHomeRunWrittenBlocks(value), null);
  }
});
