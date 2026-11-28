import { describe, it, expect } from 'vitest';
import { michiHomeEyebrow } from './michiHomeFormat';

// Tue Oct 20 2026, 15:00 local time.
const now = new Date(2026, 9, 20, 15, 0).getTime();

describe('michiHomeEyebrow', () => {
  it('drops the last-looked part on a first visit', () => {
    expect(michiHomeEyebrow(now, null)).toBe('Tue, Oct 20');
  });
});
