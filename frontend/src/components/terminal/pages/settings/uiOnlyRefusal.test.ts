import { afterEach, expect, it, vi } from 'vitest';
import { uiOnlyRefusalMessage } from './uiOnlyRefusal';

afterEach(() => { vi.unstubAllGlobals(); });

it('names the reason a backend refused a change only the Michi app may make, and the way out', () => {
  expect(uiOnlyRefusalMessage({ remote: true })).toBe('Only the Michi app on that machine can change this. Change it there.');
  // A browser or a phone.
  expect(uiOnlyRefusalMessage()).toBe('Only the Michi app can change this. Open Michi on the computer that runs this backend.');
  vi.stubGlobal('electron', { uiToken: vi.fn(async () => null) });
  expect(uiOnlyRefusalMessage()).toBe('Michi couldn’t confirm this came from the app. Quit and reopen Michi, then try again.');
});
