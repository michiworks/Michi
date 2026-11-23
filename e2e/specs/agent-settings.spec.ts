import { expect, test } from '@playwright/test';
import { bootWithWorkspace, installMockApi } from '../fixtures/mockApi';
import { openSettings } from '../fixtures/shell';

test('an agent setting change updates an open appearance window over the background feed', async ({ page }) => {
  let size = 16;
  let emit!: () => void;
  const changed = new Promise<void>(resolve => { emit = resolve; });
  await installMockApi(page, { custom: async route => {
    const path = new URL(route.request().url()).pathname.replace(/^.*\/api/, '');
    if (path === '/prefs' && route.request().method() === 'GET') {
      await route.fulfill({ json: { prefs: { onboardingCompletedAt: 1, messageFontSize: size, notifications: 'all' } } });
      return true;
    }
    if (path === '/chats/background/subscribe') {
      await changed;
      await route.fulfill({ contentType: 'text/event-stream', body: 'event: chat_settings_changed\ndata: {"key":"messageFontSize"}\n\n' });
      return true;
    }
    return false;
  } });
  await bootWithWorkspace(page, 'Agent settings');
  await openSettings(page, 'Appearance');
  const sizes = page.getByRole('radiogroup', { name: 'Text size', exact: true });
  await expect(sizes.getByRole('radio', { name: '16', exact: true })).toBeChecked();
  size = 18;
  emit();
  await expect(sizes.getByRole('radio', { name: '18', exact: true })).toBeChecked();
  await expect(page.locator('html')).toHaveCSS('--message-body-size-base', '18px');
});
