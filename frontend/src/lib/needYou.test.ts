import { describe, expect, it } from 'vitest';
import { needYou } from './needYou';

describe('needYou', () => {
  it('says one needs you, and any other count need you', () => {
    expect(needYou(1)).toBe('needs you');
    expect(needYou(0)).toBe('need you');
    expect(needYou(2)).toBe('need you');
    expect(needYou(12)).toBe('need you');
  });
});
