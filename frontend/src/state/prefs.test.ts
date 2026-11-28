import { SERVER_PREF_KEYS } from 'michi-shared';
import { CORNER_RADIUS_MAX, DEFAULT_PREFS, PREF_STORAGE, normalizeCornerRadius } from './prefs';

describe('Corner radius preference', () => {
  it('clamps and rounds persisted values, falling back on malformed ones', () => {
    expect(normalizeCornerRadius(-3)).toBe(0);
    expect(normalizeCornerRadius(99)).toBe(CORNER_RADIUS_MAX);
    expect(normalizeCornerRadius(6.6)).toBe(7);
    expect(normalizeCornerRadius('8')).toBe(DEFAULT_PREFS.cornerRadius);
    expect(normalizeCornerRadius(Number.NaN)).toBe(DEFAULT_PREFS.cornerRadius);
  });
});

describe('where prefs are kept', () => {
  it('keeps on the backend exactly the keys it persists', () => {
    const server = Object.entries(PREF_STORAGE).filter(([, where]) => where === 'server').map(([key]) => key);
    expect(server.sort()).toEqual([...SERVER_PREF_KEYS].sort());
  });
});
