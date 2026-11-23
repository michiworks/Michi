import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { CHAT_BLOCK_TYPES, chatBlockFieldsDoc, chatBlocksFallbackText, checkChatBlocks, isChatInteractiveBlockType } from '../src/index';

const poll = { type: 'poll', question: 'Which day?', options: ['Mon', 'Tue'] };
const form = {
  type: 'form', title: 'Trip', prompt: 'Plan my trip',
  fields: [{ key: 'city', label: 'City', type: 'text', required: true }, { key: 'class', label: 'Class', type: 'select', options: ['Economy', 'Business'] }],
};

describe('show_blocks content', () => {
  test('takes the rich blocks and charts, and leaves out what only a page can hold', () => {
    for (const type of ['form', 'poll', 'choice', 'actions', 'stat', 'chart', 'keyvalue', 'gauge']) assert.ok(CHAT_BLOCK_TYPES.includes(type as never), type);
    for (const type of ['toc', 'video', 'audio', 'markdown', 'heading', 'tabs', 'database-ref']) assert.ok(!CHAT_BLOCK_TYPES.includes(type as never), type);
    assert.match(chatBlockFieldsDoc(), /^quote \{/);
    assert.match(chatBlockFieldsDoc(), /poll \{question, options: \[text\] \(2-50\), multi\?: boolean\}; options are unique/);
    // A reply's form: at most 6 fields, none marked required.
    const formDoc = /; (form \{.*?); poll \{/.exec(chatBlockFieldsDoc())?.[1] ?? '';
    assert.match(formDoc, /^form \{title, fields: \[\{key, label, type: text\|.*?\}\] \(1-6\), submitLabel\?, prompt\}; field keys are unique;/);
    assert.doesNotMatch(formDoc, /required/);
  });

  test('accepts valid blocks and trims the title', () => {
    const checked = checkChatBlocks({ blocks: [form, { type: 'stat', label: 'Open', value: '3' }], title: '  Plan  ' });
    assert.ok(checked.ok);
    assert.equal(checked.title, 'Plan');
    assert.deepEqual(checked.blocks.map((block) => block.type), ['form', 'stat']);
    const untitled = checkChatBlocks({ blocks: [poll], title: '   ' });
    assert.ok(untitled.ok && untitled.title === undefined);
  });

  test('names each wrong field the way a page write does', () => {
    const checked = checkChatBlocks({ blocks: [
      { type: 'poll', question: 'Q', options: ['only'] },
      { type: 'stat', label: 'L', value: '1', colour: 'red' },
    ] });
    assert.ok(!checked.ok);
    assert.match(checked.problem, /^blocks\[0\]: This poll block is not valid: options needs at least 2 items\. Its fields: /);
    assert.match(checked.problem, /blocks\[1\]: This stat block is not valid: colour is not a field/);
    // A refused form lists a reply's form fields, not a page's.
    const refused = checkChatBlocks({ blocks: [{ type: 'form', title: 'T', prompt: 'P', fields: [{ key: 'a', label: 'A', type: 'select' }] }] });
    assert.ok(!refused.ok);
    assert.match(refused.problem, /^blocks\[0\]: This form block is not valid: fields\[0\]\.options breaks the rule "a select or multiselect field needs options"\. Its fields: \{title, fields: \[.*\] \(1-6\), submitLabel\?, prompt\}; field keys are unique;/);
    assert.doesNotMatch(refused.problem, /required/);
  });

  test('a reply shows at most one block to answer, and a form has at most 6 fields', () => {
    const problem = (blocks: unknown[], replyAsks?: boolean) => {
      const checked = checkChatBlocks({ blocks }, { replyAsks });
      assert.ok(!checked.ok);
      return checked.problem;
    };
    const stat = { type: 'stat', label: 'Open', value: '3' };
    const actions = { type: 'actions', buttons: [{ label: 'Retry', prompt: 'retry' }] };
    const choice = { type: 'choice', question: 'Ship?', options: ['Yes', 'No'] };
    const oneAtATime = 'a reply asks for one answer at a time: show one form, poll, choice or actions block, end your turn, and ask the next after the user answers';
    assert.equal(problem([poll, form]), `blocks[0] and blocks[1] each ask for an answer; ${oneAtATime}`);
    assert.equal(problem([poll, stat, choice, actions]), `blocks[0], blocks[2] and blocks[3] each ask for an answer; ${oneAtATime}`);
    // An earlier call already showed one in this reply: the call may show figures only.
    assert.equal(problem([stat, choice], true),
      'blocks[1] asks for an answer, but an earlier call already shows a block to answer in this reply; '
      + 'a reply asks for one answer at a time: end your turn, and ask the next after the user answers');
    assert.match(problem([poll, actions], true), /^blocks\[0\] and blocks\[1\] ask for an answer, but an earlier call already shows/);
    assert.ok(checkChatBlocks({ blocks: [stat] }, { replyAsks: true }).ok);
    // The blocks that ask, as a stored block's type gives them.
    for (const type of ['form', 'poll', 'choice', 'actions']) assert.ok(isChatInteractiveBlockType(type), type);
    for (const type of ['stat', 'Form', undefined, 3]) assert.equal(isChatInteractiveBlockType(type), false, String(type));
    // The rule comes before each block's own problems, which are still listed.
    assert.match(problem([{ type: 'poll', question: 'Q', options: ['only'] }, actions]), /^blocks\[0\] and blocks\[1\] each ask for an answer; [^;]*; blocks\[0\]: This poll block is not valid: /);
    const field = (n: number) => ({ key: `f${n}`, label: `Field ${n}`, type: 'text' });
    const sized = (count: number) => ({ ...form, fields: Array.from({ length: count }, (_, n) => field(n)) });
    assert.equal(problem([stat, sized(7)]), 'blocks[1].fields has 7 items; a form in a reply has at most 6 fields');
    // A form that is wrong in other ways is told its size too.
    const unlisted = { ...form, fields: [{ key: 'pick', label: 'Pick', type: 'select' }, ...sized(6).fields] };
    assert.match(problem([unlisted]), /^blocks\[0\]: This form block is not valid: fields\[0\]\.options breaks the rule .*; blocks\[0\]\.fields has 7 items; a form in a reply has at most 6 fields$/);
    // One block to answer with figures beside it, and a form of 6 fields, are a call.
    const shown = checkChatBlocks({ blocks: [stat, sized(6), { type: 'keyvalue', items: [{ key: 'Owner', value: 'Ann' }] }] });
    assert.ok(shown.ok);
    assert.deepEqual(shown.blocks.map((block) => block.type), ['stat', 'form', 'keyvalue']);
  });

  test('refuses a count outside 1-12, other types, page-only fields and a bad title', () => {
    const problem = (input: { blocks?: unknown; title?: unknown }) => {
      const checked = checkChatBlocks(input);
      assert.ok(!checked.ok);
      return checked.problem;
    };
    assert.equal(problem({}), 'blocks must be a list of 1-12 blocks');
    assert.equal(problem({ blocks: [] }), 'blocks has 0 items; show 1-12 blocks');
    assert.equal(problem({ blocks: Array.from({ length: 13 }, () => poll) }), 'blocks has 13 items; show 1-12 blocks');
    assert.match(problem({ blocks: [{ type: 'markdown', text: 'x' }] }), /^blocks\[0\]\.type is not a block type a reply shows, not "markdown"; the types are quote, /);
    assert.equal(problem({ blocks: ['poll'] }), 'blocks[0] must be a block object with a type');
    assert.equal(problem({ blocks: [{ ...poll, id: 'mine', visibility: 'detail' }] }), 'blocks[0].id is not a field; blocks[0].visibility is not a field');
    assert.equal(problem({ blocks: [poll], title: 5 }), 'title must be text, not 5');
    assert.equal(problem({ blocks: [poll], title: 'x'.repeat(201) }), 'title is longer than 200 characters');
  });

  test('reads as plain text: the title, each question with its options, form fields (none marked required), figures', () => {
    assert.equal(chatBlocksFallbackText([
      poll, form,
      { type: 'choice', question: 'Ship?', options: ['Yes', 'No'] },
      { type: 'actions', buttons: [{ label: 'Retry', prompt: 'retry' }, { label: 'Stop', prompt: 'stop' }] },
      { type: 'stat', label: 'Open tasks', value: '12', delta: '+3' },
      { type: 'keyvalue', items: [{ key: 'Owner', value: 'Ann' }] },
      { type: 'quote', text: 'Ship it.', cite: 'Ann' },
    ], 'Plan'), [
      'Plan',
      'Which day?\n- Mon\n- Tue',
      'Trip\n- City\n- Class: Economy / Business',
      'Ship?\n- Yes\n- No',
      '[Retry] [Stop]',
      'Open tasks: 12 (+3)',
      '- Owner: Ann',
      'Ship it.\nAnn',
    ].join('\n\n'));
  });
});
