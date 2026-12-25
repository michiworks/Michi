import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ANSWER_UI_COMPONENT_NAMES } from 'michi-shared';
import { buildStableSystemPrompt } from '../src/agents/preamble';
import { answerUiFeatureEnabled } from '../src/agents/answerUiGuidance';

function withAnswerUi<T>(value: string | undefined, run: () => T): T {
  const saved = process.env.MICHI_ANSWER_UI;
  if (value === undefined) delete process.env.MICHI_ANSWER_UI;
  else process.env.MICHI_ANSWER_UI = value;
  try { return run(); } finally {
    if (saved === undefined) delete process.env.MICHI_ANSWER_UI;
    else process.env.MICHI_ANSWER_UI = saved;
  }
}

test('Answer UI guidance is off unless MICHI_ANSWER_UI=1, and the head is unchanged then', () => {
  assert.equal(answerUiFeatureEnabled({}), false);
  assert.equal(answerUiFeatureEnabled({ MICHI_ANSWER_UI: 'true' }), false);
  assert.equal(answerUiFeatureEnabled({ MICHI_ANSWER_UI: '1' }), true);
  const off = withAnswerUi(undefined, () => buildStableSystemPrompt());
  assert.doesNotMatch(off, /Answer UI|```ui/);
  assert.doesNotMatch(off, /\{\{ANSWER_UI\}\}/);
});

test('with MICHI_ANSWER_UI=1 the head names every catalog component and the fence', () => {
  const on = withAnswerUi('1', () => buildStableSystemPrompt());
  assert.match(on, /Interactive answers \(Answer UI\)/);
  assert.match(on, /```ui fenced block/);
  for (const name of ANSWER_UI_COMPONENT_NAMES) assert.match(on, new RegExp(`\\b${name}\\b`), name);
  // Crew keeps its own capabilities.
  const crew = withAnswerUi('1', () => buildStableSystemPrompt('sentinel', true, false, 'crew'));
  assert.doesNotMatch(crew, /Answer UI/);
});
