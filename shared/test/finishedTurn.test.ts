import assert from 'node:assert/strict';
import { test } from 'node:test';
import { finalAnswerText, storedFinalAnswerText } from '../src/finishedTurn';
import type { DurableAssistantBlock, DurableToolCall } from '../src/turnProjection';

const answer = (rawText: string): DurableAssistantBlock => ({ id: rawText, kind: 'answer', rawText });
const tool = (id: string): DurableAssistantBlock => ({ id, kind: 'tool', toolCallId: id, section: 'answer', rawOffset: 0 });
const call = (id: string, title: string, status = 'completed'): DurableToolCall => ({ id, title, status });

test('each runtime keeps the answer before its final presentation or bookkeeping tool', () => {
  for (const [runtime, title] of [['Claude', 'mcp____michi_internal____show_blocks'], ['Codex', 'michi_internal____memory_save'], ['Kiro', 'Completed: @michi/ask_user']]) {
    const blocks = [answer('I will inspect it.'), tool('work'), answer('[TITLE: Result]\nThe issue is fixed.'), tool('last')];
    const toolCalls = [call('work', 'Bash'), call('last', title)];
    assert.equal(finalAnswerText({ blocks, toolCalls }), 'The issue is fixed.', runtime);
    assert.equal(storedFinalAnswerText('I will inspect it. The issue is fixed.', JSON.stringify(blocks), JSON.stringify(toolCalls)), 'The issue is fixed.', runtime);
  }
});

test('a Code Mode script is what the calls it made are: one that only asked keeps the answer before it', () => {
  const blocks = [tool('s1'), tool('work'), answer('The issue is fixed.'), tool('s2'), tool('ask'), answer('Pick one.')];
  const toolCalls = (title: string) => [call('s1', 'REPL'), call('work', 'Bash'), call('s2', 'REPL'), call('ask', title)];
  assert.equal(finalAnswerText({ blocks, toolCalls: toolCalls('mcp____michi_internal____show_blocks') }), 'The issue is fixed.Pick one.');
  assert.equal(finalAnswerText({ blocks, toolCalls: toolCalls('Bash') }), 'Pick one.');
});

test('failed, stopped and tool-only turns do not quote their progress as a result', () => {
  for (const status of ['failed', 'interrupted', 'running']) {
    assert.equal(finalAnswerText({ content: 'I will inspect it.', blocks: [answer('I will inspect it.'), tool('work')], toolCalls: [call('work', 'Bash', status)] }), '');
  }
  assert.equal(finalAnswerText({ blocks: [tool('work')], toolCalls: [call('work', 'Bash')] }), '');
  assert.equal(finalAnswerText({ blocks: [tool('work'), answer('Fixed.')], toolCalls: [call('work', 'Bash')] }), 'Fixed.');
});

test('legacy text has its metadata removed and malformed storage is harmless', () => {
  assert.equal(storedFinalAnswerText('[TITLE: Result]\nFixed.', null, null), 'Fixed.');
  assert.equal(storedFinalAnswerText('Fixed.', 'broken', '[null]'), 'Fixed.');
  assert.equal(storedFinalAnswerText('Fixed.', '[null,{"kind":"answer","rawText":42}]', null), 'Fixed.');
});
