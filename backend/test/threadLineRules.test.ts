import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { replyResultLine } from '../src/services/threadLines';

describe('thread result prose', () => {
  const cases: Array<[string, string, string | null]> = [
    ['first sentence', 'Fixed index.css in v1.2. Then ran tests.', 'Fixed index.css in v1.2.'],
    ['first prose line', '\nThe result is ready\nA second paragraph.', 'The result is ready'],
    ['code-only', '```ts\nconst a = 1;\n```', null],
    ['unclosed code', '```\nStill inside a fence.', null],
    ['indented code', '    const a = 1;\n\tconst b = 2;', null],
    ['fences of different lengths', '````md\n```\nstill code\n````\nCompleted the work.', 'Completed the work.'],
    ['tilde fence', '~~~\ncode\n~~~\nReady to review.', 'Ready to review.'],
    ['labels', '# Summary\n**Result**\nDetails:\nFixed the timeout. Tests pass.', 'Fixed the timeout.'],
    ['setext labels', 'Summary\n=======\nThe timeout is fixed.', 'The timeout is fixed.'],
    ['sentence heading', '# Fixed the timeout.\nMore detail.', 'Fixed the timeout.'],
    ['tables', 'Name | Value\n--- | ---\na | b\n\nThe result is ready.', 'The result is ready.'],
    ['images', '![diagram](plot.png)\n![chart][picture]\n[picture]: plot.png\nThe result is ready.', 'The result is ready.'],
    ['inline markdown', '> - [x] **Fixed** [`the parser`](https://example.com/a_(b)) and ~~old~~ _formatting_. Next.', 'Fixed the parser and old formatting.'],
    ['escapes and entities', 'Fixed snake_case and \\*literal\\* &amp; <b>tags</b>. Next.', 'Fixed snake_case and *literal* & tags .'],
    ['CJK stops', '这次修好了两处！还有下一句。', '这次修好了两处！'],
    ['a short opening brings the next sentence', '不能。只换项目名不够。还有一句。', '不能。只换项目名不够。'],
    ['a short opening with a space after it', 'No.  The cache was stale. More.', 'No. The cache was stale.'],
    ['a short opening alone', '可以。\n\n下一段。', '可以。'],
    ['CJK full stop', '结果已经保存到本地。可以查看。', '结果已经保存到本地。'],
    ['blank reply', ' \n\n ', null],
  ];
  for (const [name, input, expected] of cases) test(name, () => assert.equal(replyResultLine(input), expected));

  test('one endless line costs no more than its start', () => {
    const started = performance.now();
    assert.equal(replyResultLine(`a${' '.repeat(100_000)}b`), 'a');
    assert.ok(performance.now() - started < 1_000);
  });

  test('caps at 200 units including the ellipsis without cutting a code point', () => {
    assert.equal(replyResultLine('x'.repeat(201)), 'x'.repeat(199) + '…');
    assert.equal(replyResultLine('x'.repeat(198) + '😀z'), 'x'.repeat(198) + '…');
    assert.equal(replyResultLine('x'.repeat(197) + '😀zz'), 'x'.repeat(197) + '😀…');
    assert.equal(replyResultLine('x'.repeat(200)), 'x'.repeat(200));
  });
});
