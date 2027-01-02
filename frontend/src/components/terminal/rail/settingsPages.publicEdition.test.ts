import { describe, expect, it } from 'vitest';
import { searchSettings } from './settingsSearch';
import { SETTINGS_GROUPS, isSettingsPage, settingsGroupTitle, settingsPageForRequest, shownSettingsPages } from './settingsPages';

describe('Settings in the public edition', () => {
  it('lists only available Data pages in the window, on the phone or in ⌘K', () => {
    expect(SETTINGS_GROUPS.find((group) => group.title === 'Data')?.pages).toEqual(['trash', 'archived', 'backup', 'time']);
    for (const app of [true, false]) {
      expect(shownSettingsPages({ app })).not.toContain('usage');
    }
  });

  it('finds no omitted reporting page and ignores requests for it', () => {
    const pages = shownSettingsPages({ app: true });
    expect(searchSettings('share daily usage', pages, settingsGroupTitle)).toEqual([]);
    expect(searchSettings('telemetry', pages, settingsGroupTitle)).toEqual([]);
    expect(settingsPageForRequest('usage')).toBeNull();
    expect(settingsPageForRequest('time')).toBe('time');
  });

  it('accepts available pages and rejects omitted or unknown pages', () => {
    expect(isSettingsPage('time')).toBe(true);
    expect(isSettingsPage('usage')).toBe(false);
    expect(isSettingsPage('missing')).toBe(false);
  });
});
