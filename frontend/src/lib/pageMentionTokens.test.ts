import { describe, expect, it } from 'vitest';
import { backendEntityId } from '../config/backendIdentity';
import { expandMentions } from './mentions';
import {
  encodePageMentionToken, mentionedPageIds, readPageMentionTokens, replacePageMentionTokens, restorePageMentionTokens,
  rewritePageMentionsForDisplay,
} from './pageMentionTokens';

describe('page mention wire tokens', () => {
  it('writes a local page id as is and reads it back with the punctuation after it left out', () => {
    expect(encodePageMentionToken('pg-ctx-c1_a')).toBe('@page:pg-ctx-c1_a');
    expect(readPageMentionTokens('see @page:pg-ctx-c1_a.')).toEqual([{ pageId: 'pg-ctx-c1_a', start: 4, end: 21 }]);
  });

  it('round-trips a remote renderer id, its own escapes kept', () => {
    const pageId = backendEntityId('ssh:東京/a', "pg-ctx-1.(draft)!~*'");
    const token = encodePageMentionToken(pageId);
    expect(token.slice('@page:'.length)).not.toMatch(/[.:!~*'()]/);
    expect(readPageMentionTokens(`${token}, next`)).toEqual([{ pageId, start: 0, end: token.length }]);
  });

  it('leaves prose alone: a broken escape, a node token, a bare @page', () => {
    expect(readPageMentionTokens('@page:%E0%A4 and @node:n1 and @page: and @pages')).toEqual([]);
  });

  it('lists each page once, in the order it comes', () => {
    const a = encodePageMentionToken('a');
    expect(mentionedPageIds(`${a} then @page:b then ${a}`)).toEqual(['a', 'b']);
  });

  it('replaces, strips and shows tokens with the spaces after them', () => {
    const text = `compare @page:a  with @page:b.`;
    expect(replacePageMentionTokens(text, (id, trailing) => `[${id}]${trailing}`)).toBe('compare [a]  with [b].');
    expect(replacePageMentionTokens(text, () => '')).toBe('compare with .');
    expect(rewritePageMentionsForDisplay(text, (id) => (id === 'a' ? 'Launch review' : undefined))).toBe('compare @Launch review  with @page.');
  });

  it('expands a page chip into its token and restores the tokens of a sent message, longer labels first', () => {
    const value = '@Plan B and @Plan';
    const mentions = [
      { start: 0, end: 7, kind: 'page' as const, refId: 'remote:h:pg-2', label: 'Plan B' },
      { start: 12, end: 17, kind: 'page' as const, refId: 'pg-1', label: 'Plan' },
    ];
    const wire = expandMentions(value, mentions);
    expect(wire).toBe(`${encodePageMentionToken('remote:h:pg-2')} and @page:pg-1`);
    expect(restorePageMentionTokens('@Plan B and @Plan', mentions)).toBe(wire);
    expect(restorePageMentionTokens('@Plan', [{ kind: 'node', refId: 'n1', label: 'Plan' }])).toBe('@Plan');
  });
});
