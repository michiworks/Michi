import { test, expect } from '@playwright/test';
import { installMockApi, bootWithWorkspace } from '../fixtures/mockApi';
import { staticRuntimeDescriptor } from '../../backend/src/agents/runtimeStaticDescriptors';
import { openSettings } from '../fixtures/shell';

test('Model settings retain Native Resume and Native Fork independently for each runtime', async ({ page }, testInfo) => {
  let runtime = 'codex';
  const resumePreferences: Record<string, boolean> = {};
  const forkPreferences: Record<string, boolean> = {};
  const runtimes = [
    { id: 'codex', label: 'Codex', available: true },
    { id: 'claude', label: 'Claude', available: true },
    { id: 'pi', label: 'Pi', available: true },
  ];
  await installMockApi(page, { custom: async (route) => {
    const path = new URL(route.request().url()).pathname.replace(/^.*\/api/, '');
    if (path === '/agent/status') {
      await route.fulfill({ json: { runtime, label: runtimes.find((item) => item.id === runtime)!.label,
        capabilities: { modes: false, permissions: false, models: false, providerModels: false,
          reasoning: false, apiKeys: false, warmSessions: false, saveContext: false,
          spawnBranches: true, nativeResume: runtime !== 'pi' },
        capabilityDescriptor: staticRuntimeDescriptor(runtime).harness,
        availableRuntimes: runtimes, nativeResumeByRuntime: resumePreferences,
        nativeForkByRuntime: forkPreferences, hasRequiredKey: true } });
      return true;
    }
    if (path === '/agent/runtime-catalog') {
      await route.fulfill({ json: { models: [], providers: [], capabilities: { models: false, providerModels: false, reasoning: false } } }); return true;
    }
    if (path === '/agent/options') {
      const body = route.request().postDataJSON();
      if (body.runtime) runtime = body.runtime;
      Object.assign(resumePreferences, body.nativeResumeByRuntime);
      Object.assign(forkPreferences, body.nativeForkByRuntime);
      await route.fulfill({ json: { ok: true } });
      return true;
    }
    return false;
  } });
  await bootWithWorkspace(page, 'Native Resume Settings');
  await openSettings(page, 'Runtime (global)');
  const codex = page.getByRole('switch', { name: 'Native Resume for Codex' });
  const codexFork = page.getByRole('switch', { name: 'Native Fork for Codex' });
  await expect(codex).toHaveAttribute('aria-checked', 'true');
  await expect(codexFork).toHaveAttribute('aria-checked', 'true');
  await codexFork.click();
  await expect(codexFork).toHaveAttribute('aria-checked', 'false');
  await expect(codex).toHaveAttribute('aria-checked', 'true');
  await codex.click();
  await expect(codex).toHaveAttribute('aria-checked', 'false');
  // New chats' runtime is picked in the composer's model picker, opened from the row's chip.
  const chip = page.getByRole('button', { name: /^New chats/ });
  const pickRuntime = async (name: string) => {
    await chip.click();
    const defaults = page.getByRole('dialog', { name: 'Model settings' });
    await defaults.getByRole('button', { name, exact: true }).click();
    await defaults.getByRole('menuitemradio', { name, exact: true }).click();
    // The chosen runtime stays in this list until Esc closes it.
    await expect(defaults.getByRole('menuitemradio', { name, exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(defaults).toHaveCount(0);
  };
  await pickRuntime('Claude');
  const claude = page.getByRole('switch', { name: 'Native Resume for Claude' });
  const claudeFork = page.getByRole('switch', { name: 'Native Fork for Claude' });
  await expect(claude).toHaveAttribute('aria-checked', 'true');
  await expect(claudeFork).toHaveAttribute('aria-checked', 'true');
  await pickRuntime('Codex');
  await expect(codex).toHaveAttribute('aria-checked', 'false');
  await expect(codexFork).toHaveAttribute('aria-checked', 'false');
  await page.reload();
  await openSettings(page, 'Runtime (global)');
  await expect(codex).toHaveAttribute('aria-checked', 'false');
  await expect(codexFork).toHaveAttribute('aria-checked', 'false');
  await page.screenshot({ path: testInfo.outputPath('native-resume-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  // The narrow layout mounts the rows anew, so one found before that is gone.
  await expect(() => codex.scrollIntoViewIfNeeded({ timeout: 1_000 })).toPass();
  await expect(codex).toBeVisible();
  await expect(codexFork).toBeVisible();
  const chipBounds = await chip.boundingBox();
  expect(chipBounds!.x + chipBounds!.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath('native-resume-mobile.png'), fullPage: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  await pickRuntime('Pi');
  await expect(page.getByRole('switch', { name: /Native Resume/ })).toHaveCount(0);
  // Pi forks natively (its descriptor since ee83b5fe5), so its Native Fork switch shows.
  await expect(page.getByRole('switch', { name: 'Native Fork for Pi' })).toHaveAttribute('aria-checked', 'true');
  expect(resumePreferences).toEqual({ codex: false });
  expect(forkPreferences).toEqual({ codex: false });
});
