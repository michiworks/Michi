import { describe, expect, it } from 'vitest';
import { CHAT_BLOCK_STRINGS } from './chatBlockLocale';

const NOW = Date.UTC(2026, 10, 16, 12);
const minutesAgo = (n: number) => NOW - n * 60_000;

describe('CHAT_BLOCK_STRINGS', () => {
  it('says how long ago', () => {
    expect([minutesAgo(0), minutesAgo(5), minutesAgo(60 * 30)].map((at) => CHAT_BLOCK_STRINGS.ago(at, NOW))).toEqual(['just now', '5m ago', 'yesterday']);
  });

  it('counts a form’s fields in its kicker', () => {
    expect([1, 6].map(CHAT_BLOCK_STRINGS.formKicker)).toEqual(['Form · 1 field', 'Form · 6 fields']);
  });
});
