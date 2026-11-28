import { expect, test, type Locator, type Page } from '@playwright/test';
import { bootWithWorkspace, sseBody } from '../fixtures/mockApi';
import { installComposerModels, runtimeCapabilities } from '../fixtures/composerModels';
import { COMPOSER_EDITOR } from '../fixtures/shell';

test('selects Google Gemini 4 Argon with its three effort levels and saves Home defaults', async ({ page }, testInfo) => {
  const { status, ensures } = await installComposerModels(page);
  const providers = [{ id: 'google', label: 'Google AI', keyLabel: 'Gemini API key', envVars: ['GEMINI_API_KEY'], defaultModel: 'gemini-4-argon', supportsReasoning: true, hasKey: true }];
  Object.assign(status, { runtime: 'pi', label: 'Pi', provider: 'google', model: 'gemini-4-argon', reasoning: 'medium', providers,
    capabilities: { ...status.capabilities, providerModels: true, apiKeys: true } });
  for (const endpoint of ['models', 'runtime-catalog']) {
    await page.route(`**/api/agent/${endpoint}*`, async (route) => {
      await route.fulfill({ json: { models: [
        { id: 'gemini-4-argon', label: 'Gemini 4 Argon', supportsReasoning: true, supportedReasoningLevels: ['low', 'medium', 'high'], defaultReasoning: 'medium', contextWindow: 1_048_576 },
        { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro Preview' },
      ], providers, capabilities: status.capabilities, sanitizedModel: null } });
    });
  }
  await bootWithWorkspace(page, 'Argon binding');
  const trigger = page.getByRole('button', { name: /^Model settings:/ });
  await trigger.click();
  const picker = page.getByRole('dialog', { name: 'Model settings' });
  await expect(trigger).toContainText('Gemini 4 Argon');
  await expect(picker.getByRole('button', { name: /Select provider: Google AI/ })).toBeVisible();
  await picker.getByRole('button', { name: /Select model:/ }).click();
  await picker.getByRole('menuitemradio', { name: /^Gemini 4 Argon/ }).click();
  const effort = picker.getByRole('slider', { name: 'Thinking effort' });
  await expect(effort).toHaveAttribute('max', '2');
  await expect(picker.locator('.composer-picker-effort-stops span')).toHaveCount(3);
  await expect(picker.locator('.composer-picker-effort-extents')).toHaveText('LowHigh');
  await expect(picker.getByText('Minimal', { exact: true })).toHaveCount(0);
  await expect(picker.getByText('Max', { exact: true })).toHaveCount(0);
  await effort.focus();
  await effort.press('Home');
  await expect(trigger).toContainText('Low');
  await effort.press('End');
  await expect(trigger).toContainText('High');
  await expect(effort).toHaveValue('2');
  await picker.screenshot({ path: testInfo.outputPath('argon-adaptive-effort.png') });
  await effort.press('ArrowLeft');
  await expect(trigger).toContainText('Medium');
  await page.keyboard.press('Escape');
  await page.locator(COMPOSER_EDITOR).first().fill('Use Gemini Argon');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect.poll(() => ensures.length).toBe(1);
  // Home sends with the saved backend defaults; explicit pane overrides are
  // covered by the existing tests below.
  expect(status).toMatchObject({ runtime: 'pi', provider: 'google', model: 'gemini-4-argon', reasoning: 'medium' });
});

test('shows the Claude catalog label before opening the picker in Home and a new pane', async ({ page }) => {
  const { status, ensures, patches } = await installComposerModels(page);
  status.runtime = 'claude';
  status.label = 'Claude';
  status.model = 'global.anthropic.claude-opus-5-5[1m]';
  const catalogRequests: string[] = [];
  for (const endpoint of ['models', 'runtime-catalog']) {
    await page.route(`**/api/agent/${endpoint}*`, async (route) => {
      // An open picker also reads the runtimes it can switch to; count Claude's.
      const runtime = new URL(route.request().url()).searchParams.get('runtime');
      if (!runtime || runtime === 'claude') catalogRequests.push(endpoint);
      await route.fulfill({ json: { models: [{ id: status.model, label: 'Opus (1M context)' }],
        providers: [], capabilities: status.capabilities, sanitizedModel: null } });
    });
  }
  await page.route('**/api/chats/*/message', async (route) => {
    await route.fulfill({ contentType: 'text/event-stream', body: sseBody([
      { event: 'context_usage', data: { contextUsagePercentage: 85 } },
      { event: 'chunk', data: { text: 'Claude reply.' } },
      { event: 'context_usage', data: { contextUsagePercentage: 62 } },
      { event: 'usage_summary', data: { contextUsagePercentage: 62 } },
      { event: 'done', data: { stopReason: 'end_turn' } },
    ]) });
  });
  await bootWithWorkspace(page, 'Claude composer labels');
  const trigger = page.getByRole('button', { name: /^Model settings:/ });
  await expect(trigger).toContainText('Opus (1M context)');
  await expect(page.getByRole('dialog', { name: 'Model settings' })).toHaveCount(0);
  await expect.poll(() => catalogRequests.length).toBeGreaterThan(0);
  await page.locator(COMPOSER_EDITOR).first().fill('Check the Claude pane label');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect(page.getByText('Claude reply.').first()).toBeVisible();
  await expect(trigger).toContainText('Opus (1M context)');
  await expect(page.getByRole('meter')).toHaveAttribute('aria-valuenow', '62');
  await trigger.click();
  await expect(page.getByRole('dialog', { name: 'Model settings' })).toBeVisible();
  await page.keyboard.press('Escape');
  await trigger.click();
  await expect(page.getByRole('dialog', { name: 'Model settings' })).toBeVisible();
  await page.keyboard.press('Escape');
  // The store separately fetches /models once at startup to sanitize saved IDs.
  // Home and the pane share the snapshot. Each open checks for changes.
  await expect.poll(() => catalogRequests.filter((endpoint) => endpoint === 'runtime-catalog').length).toBe(3);
  await page.locator(COMPOSER_EDITOR).first().fill('Continue with the same model');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect.poll(() => ensures.length).toBe(2);
  expect(ensures[1]).toMatchObject({ runtimeId: 'claude', modelId: 'global.anthropic.claude-opus-5-5[1m]' });
  expect(patches).toEqual([]);
});

test('saves model and effort as Home defaults and preserves the draft', async ({ page }, testInfo) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const { ensures, patches, status } = await installComposerModels(page);
  await bootWithWorkspace(page, 'Composer interaction checks');
  const editor = page.locator(COMPOSER_EDITOR).first();
  await editor.fill('Review the Composer interaction');
  const trigger = page.getByRole('button', { name: /^Model settings:/ });
  await trigger.click();
  const picker = page.getByRole('dialog', { name: 'Model settings' });
  await expect(picker).toBeVisible();
  await expect(picker.getByRole('button').first()).toHaveAttribute('data-picker-page', 'runtime');
  await expect(picker.getByRole('button').nth(1)).toHaveAttribute('data-picker-page', 'model');
  await expect(picker.getByRole('button').first()).toBeFocused();
  await picker.getByRole('button', { name: /Select model:/ }).click();
  await page.getByRole('menuitemradio', { name: 'GPT-5.3 Codex', exact: true }).click();
  await expect(trigger).toContainText('GPT-5.3 Codex');
  const effort = picker.getByRole('slider', { name: 'Thinking effort' });
  await effort.focus();
  await effort.press('ArrowRight');
  await expect(trigger).toContainText('High');
  await expect(effort).toBeFocused();
  await expect(picker).toBeVisible();
  await expect(editor).toHaveText('Review the Composer interaction');
  await page.screenshot({ path: testInfo.outputPath('composer-model-picker-desktop.png'), fullPage: true });
  await picker.screenshot({ path: testInfo.outputPath('composer-model-picker-detail.png') });
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(picker).toBeHidden();
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect.poll(() => ensures.length).toBe(1);
  // Home uses the saved global defaults; pane overrides are exercised below.
  expect(status).toMatchObject({ runtime: 'codex', model: 'gpt-5.3-codex', reasoning: 'high' });
  expect(patches).toEqual([{ model: 'gpt-5.3-codex', expectedRuntime: 'codex' }, { reasoning: 'high', expectedRuntime: 'codex' }]);
  expect(errors).toEqual([]);
});

test('changes a pane runtime without changing global defaults, then loads that runtime catalog', async ({ page }) => {
  const { ensures, patches, catalogRequests } = await installComposerModels(page, { catalogDelay: 100 });
  await bootWithWorkspace(page);
  const editor = page.locator(COMPOSER_EDITOR).first();
  await editor.fill('Start a conversation');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect(page.getByText('Hello from mock kiro.').first()).toBeVisible();
  await page.getByRole('button', { name: /^Model settings:/ }).click();
  const picker = page.getByRole('dialog', { name: 'Model settings' });
  await picker.getByRole('button', { name: /Select runtime:/ }).click();
  await page.getByRole('menuitemradio', { name: 'Claude', exact: true }).click();
  await expect(picker).toBeVisible();
  await expect(picker.getByRole('button', { name: /Select runtime: Claude/ })).toBeVisible();
  await expect.poll(() => catalogRequests.includes('claude')).toBe(true);
  await picker.getByRole('button', { name: /Select model:/ }).click();
  await page.getByRole('menuitemradio', { name: 'Claude Sonnet 4.6', exact: true }).click();
  await expect(picker.getByRole('button', { name: 'Select model: Claude Sonnet 4.6' })).toBeVisible();
  await page.keyboard.press('Escape');
  await editor.fill('Continue with the selected runtime');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect.poll(() => ensures.length).toBe(2);
  expect(ensures[1]).toMatchObject({ runtimeId: 'claude', modelId: 'claude-sonnet-4-6' });
  expect(patches).toHaveLength(0);
});

// A runtime another session loaded is on disk, not in this window's memory.
// Opening the picker reads it, so the switch shows it in its first frame;
// its refresh then updates it in place.
test('switches a pane to a runtime cached on disk without a loading frame, then shows its refresh', async ({ page }) => {
  const start = async (tab: Page) => {
    await tab.emulateMedia({ reducedMotion: 'reduce' });
    const fixture = await installComposerModels(tab);
    fixture.status.modelByRuntime = { claude: 'claude-opus-4-6' };
    return fixture;
  };
  const openPane = async (tab: Page) => {
    await bootWithWorkspace(tab);
    await tab.locator(COMPOSER_EDITOR).first().fill('Start a conversation');
    await tab.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
    await expect(tab.getByText('Hello from mock kiro.').first()).toBeVisible();
    await tab.getByRole('button', { name: /^Model settings:/ }).click();
    return tab.getByRole('dialog', { name: 'Model settings' });
  };
  const switchTo = async (tab: Page, picker: Locator, runtime: string) => {
    await picker.getByRole('button', { name: /Select runtime:/ }).click();
    await tab.getByRole('menuitemradio', { name: runtime, exact: true }).click();
  };
  await start(page);
  const first = await openPane(page);
  await switchTo(page, first, 'Claude');
  await expect(first.getByRole('button', { name: 'Select model: Claude Opus 4.6' })).toBeVisible();
  await expect.poll(() => page.evaluate(async () => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('runtime-catalog-v1');
    for await (const handle of dir.values()) {
      if (handle.kind === 'file' && (await (await handle.getFile()).text()).includes('Claude Opus 4.6')) return true;
    }
    return false;
  })).toBe(true);

  const tab = await page.context().newPage();
  await start(tab);
  const requests: Array<{ runtime: string | null; refresh: boolean }> = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await tab.route('**/api/agent/runtime-catalog*', async (route) => {
    const url = new URL(route.request().url());
    const request = { runtime: url.searchParams.get('runtime'), refresh: url.searchParams.get('refresh') === '1' };
    requests.push(request);
    if (request.runtime !== 'claude' || !request.refresh) { await route.fallback(); return; }
    await gate;
    await route.fulfill({ json: { models: [{ id: 'claude-opus-4-6', label: 'Claude Opus 4.6 Refreshed' }], providers: [],
      capabilities: runtimeCapabilities('claude') } });
  });
  const picker = await openPane(tab);
  // The picker's own catalog revalidates as it opens, beside the read of Claude's file.
  await expect.poll(() => requests.some(({ runtime, refresh }) => runtime === 'codex' && refresh)).toBe(true);
  await tab.evaluate(() => {
    const seen = window as unknown as { sawCatalogLoading: boolean };
    seen.sawCatalogLoading = false;
    new MutationObserver(() => {
      for (const status of document.querySelectorAll('.composer-picker-status')) {
        if (status.textContent?.includes('Loading models')) seen.sawCatalogLoading = true;
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  try {
    await switchTo(tab, picker, 'Claude');
    await expect(picker.getByRole('button', { name: 'Select model: Claude Opus 4.6' })).toBeVisible();
    await expect.poll(() => requests.some(({ runtime, refresh }) => runtime === 'claude' && refresh)).toBe(true);
    expect(await tab.evaluate(() => (window as unknown as { sawCatalogLoading: boolean }).sawCatalogLoading)).toBe(false);
    expect(requests.filter(({ runtime, refresh }) => runtime === 'claude' && !refresh), 'read from its file').toHaveLength(0);
  } finally { release(); }
  await expect(picker.getByRole('button', { name: 'Select model: Claude Opus 4.6 Refreshed' })).toBeVisible();
});

test('offers Ultracode for a Claude pane only, saves it for the chat and marks the model chip', async ({ page }) => {
  const { ultracodeSaves, patches } = await installComposerModels(page);
  await bootWithWorkspace(page);
  const editor = page.locator(COMPOSER_EDITOR).first();
  await editor.fill('Start a conversation');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect(page.getByText('Hello from mock kiro.').first()).toBeVisible();
  const trigger = page.getByRole('button', { name: /^Model settings:/ });
  await trigger.click();
  const picker = page.getByRole('dialog', { name: 'Model settings' });
  await expect(picker.getByRole('switch', { name: /Ultracode/ })).toHaveCount(0);
  await picker.getByRole('button', { name: /Select runtime:/ }).click();
  await page.getByRole('menuitemradio', { name: 'Claude', exact: true }).click();
  const ultracode = picker.getByRole('switch', { name: /Ultracode/ });
  await expect(ultracode).toHaveAttribute('aria-checked', 'false');
  await expect(ultracode).toContainText('A multi-agent workflow for each task');
  await ultracode.click();
  await expect(ultracode).toHaveAttribute('aria-checked', 'true');
  expect(ultracodeSaves).toHaveLength(1);
  expect(ultracodeSaves[0].body).toMatchObject({ enabled: true });
  expect(ultracodeSaves[0].body.graphPrerequisite).toMatchObject({ node: { id: ultracodeSaves[0].nodeId } });
  await page.keyboard.press('Escape');
  await expect(trigger).toHaveAttribute('aria-label', /Ultracode on/);
  await expect(trigger.locator('[data-ultracode="on"]')).toBeVisible();
  expect(patches, 'a chat choice, not a Home default').toHaveLength(0);
  // Back on a runtime without it, neither the switch nor the mark shows.
  await trigger.click();
  await picker.getByRole('button', { name: /Select runtime:/ }).click();
  await page.getByRole('menuitemradio', { name: 'Codex', exact: true }).click();
  await expect(picker.getByRole('button', { name: /Select runtime: Codex/ })).toBeVisible();
  await expect(picker.getByRole('switch', { name: /Ultracode/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(trigger).not.toHaveAttribute('aria-label', /Ultracode/);
  await expect(trigger.locator('[data-ultracode]')).toHaveCount(0);
});

test('offers Ultrafast on Home and saves it before the new chat starts', async ({ page }, testInfo) => {
  const { status, ensures, patches } = await installComposerModels(page);
  const tierSaves: Array<{ nodeId: string; body: Record<string, unknown> }> = [];
  const requestOrder: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST' && /\/chats\/[^/]+\/message$/.test(new URL(request.url()).pathname)) {
      requestOrder.push('message');
    }
  });
  await page.route('**/api/agent/runtime-catalog*', async (route) => {
    await route.fulfill({ json: {
      models: [{ id: status.model, label: 'GPT-5.4', serviceTiers: [{ id: 'ultrafast', name: 'Ultrafast' }] }],
      providers: [], capabilities: status.capabilities,
    } });
  });
  await page.route('**/api/nodes/*/service-tier', async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    const nodeId = decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-2)!);
    tierSaves.push({ nodeId, body });
    requestOrder.push('tier');
    status.defaultServiceTier = body.serviceTier as string | null;
    await route.fulfill({ json: { serviceTier: body.serviceTier } });
  });
  await bootWithWorkspace(page, 'Home speed');
  const trigger = page.getByRole('button', { name: /^Model settings:/ });
  await trigger.click();
  const picker = page.getByRole('dialog', { name: 'Model settings' });
  const ultrafast = picker.getByRole('switch', { name: 'Ultrafast' });
  await expect(ultrafast).toHaveAttribute('aria-checked', 'false');
  await ultrafast.click();
  await expect(ultrafast).toHaveAttribute('aria-checked', 'true');
  await expect(trigger).toHaveAttribute('aria-label', /Ultrafast on/);
  expect(tierSaves).toHaveLength(0);
  await picker.screenshot({ path: testInfo.outputPath('home-ultrafast.png') });
  await page.keyboard.press('Escape');
  await page.locator(COMPOSER_EDITOR).first().fill('Reply quickly');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect(page.getByText('Hello from mock kiro.').first()).toBeVisible();
  expect(requestOrder).toEqual(['tier', 'message']);
  expect(tierSaves).toHaveLength(1);
  expect(tierSaves[0].body).toMatchObject({
    serviceTier: 'ultrafast', graphPrerequisite: { node: { id: tierSaves[0].nodeId } },
  });
  expect(ensures).toHaveLength(1);
  expect(patches).toEqual([]);
  await expect(trigger).toHaveAttribute('aria-label', /Ultrafast on/);
  await page.getByRole('button', { name: 'Go home', exact: true }).click();
  await expect(trigger).toHaveAttribute('aria-label', /Ultrafast on/);
  await trigger.click();
  await expect(ultrafast).toBeChecked();
});

test('discovers Ultrafast when reopening a pane picker after the catalog updates', async ({ page }, testInfo) => {
  const { status } = await installComposerModels(page);
  status.model = 'openai.gpt-6.1-sol';
  const model = { id: status.model, label: 'GPT-6.1 Sol', supportedReasoningLevels: ['low', 'medium', 'high', 'xhigh'], defaultReasoning: 'medium' };
  let catalogUpdated = false;
  let catalogRequests = 0;
  for (const endpoint of ['models', 'runtime-catalog']) {
    await page.route(`**/api/agent/${endpoint}*`, async (route) => {
      if (endpoint === 'runtime-catalog' && new URL(route.request().url()).searchParams.get('runtime') === 'codex') catalogRequests++;
      const models = [catalogUpdated ? { ...model, serviceTiers: [{ id: 'ultrafast', name: 'Ultrafast' }] } : model];
      await route.fulfill({ json: { models, providers: [], capabilities: status.capabilities, sanitizedModel: null } });
    });
  }
  await bootWithWorkspace(page);
  await page.locator(COMPOSER_EDITOR).first().fill('Start the speed tier check');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect(page.getByText('Hello from mock kiro.').first()).toBeVisible();
  const trigger = page.getByRole('button', { name: /^Model settings:/ });
  await trigger.click();
  const picker = page.getByRole('dialog', { name: 'Model settings' });
  await expect(picker.getByRole('button', { name: 'Select model: GPT-6.1 Sol' })).toBeVisible();
  await expect.poll(() => catalogRequests).toBe(1);
  await expect(picker.getByRole('switch', { name: /Ultrafast/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  catalogUpdated = true;
  await trigger.click();
  await expect(picker.getByRole('switch', { name: /Ultrafast/ })).toBeVisible();
  await expect(picker.getByRole('button', { name: 'Select model: GPT-6.1 Sol' })).toBeVisible();
  expect(catalogRequests).toBe(2);
  await picker.screenshot({ path: testInfo.outputPath('ultrafast-catalog-revalidated.png') });
});

test('remembers Ultrafast for new chats and reloads, including switching it off', async ({ page }) => {
  const { status } = await installComposerModels(page);
  for (const endpoint of ['models', 'runtime-catalog']) {
    await page.route(`**/api/agent/${endpoint}*`, async (route) => {
      await route.fulfill({ json: { models: [{
        id: status.model, label: 'Sol', serviceTiers: [{ id: 'ultrafast', name: 'Ultrafast' }],
      }], providers: [], capabilities: status.capabilities, sanitizedModel: null } });
    });
  }
  await page.route('**/api/nodes/*/service-tier', async (route) => {
    const { serviceTier } = route.request().postDataJSON() as { serviceTier: string | null };
    status.defaultServiceTier = serviceTier;
    await route.fulfill({ json: { serviceTier } });
  });
  await bootWithWorkspace(page, 'Remember speed');
  const start = async (text: string) => {
    await page.locator(COMPOSER_EDITOR).first().fill(text);
    await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
    await expect(page.getByText('Hello from mock kiro.').first()).toBeVisible();
    await page.getByRole('button', { name: /^Model settings:/ }).click();
  };
  const picker = page.getByRole('dialog', { name: 'Model settings' });
  const speed = picker.getByRole('switch', { name: 'Ultrafast', exact: true });
  await start('First chat');
  await expect(speed).not.toBeChecked();
  await speed.click();
  await expect(speed).toBeChecked();
  await expect.poll(() => status.defaultServiceTier).toBe('ultrafast');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'New thread', exact: true }).click();
  await start('Second chat');
  await expect(speed).toBeChecked();
  await page.reload();
  await bootWithWorkspace(page, 'After reload');
  await start('Third chat');
  await expect(speed).toBeChecked();
  await speed.click();
  await expect(speed).not.toBeChecked();
  await expect.poll(() => status.defaultServiceTier).toBeNull();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'New thread', exact: true }).click();
  await start('Standard chat');
  await expect(speed).not.toBeChecked();
});

test('supports provider search, trigger toggle, and a failed-save retry', async ({ page }) => {
  await installComposerModels(page, { failSave: true });
  await bootWithWorkspace(page);
  const trigger = page.getByRole('button', { name: /^Model settings:/ });
  await trigger.click();
  const picker = page.getByRole('dialog', { name: 'Model settings' });
  await picker.getByRole('button', { name: /Select runtime:/ }).click();
  await page.getByRole('menuitemradio', { name: 'Pi', exact: true }).click();
  // The pick shows at once; its failed save takes it back and says why.
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Could not switch runtime' })).toContainText('Model settings could not be saved');
  await expect(picker.getByRole('button', { name: 'Select runtime: Codex' })).toBeVisible();
  await picker.getByRole('button', { name: /Select runtime:/ }).click();
  await page.getByRole('menuitemradio', { name: 'Pi', exact: true }).click();
  await expect(picker.getByRole('button', { name: /Select provider:/ })).toBeVisible();
  await picker.getByRole('button', { name: /Select provider:/ }).click();
  await page.getByRole('menuitemradio', { name: 'OpenAI', exact: true }).click();
  await expect(picker.getByRole('button', { name: /Select provider: OpenAI/ })).toBeVisible();
  await picker.getByRole('button', { name: /Select model:/ }).click();
  await page.getByRole('searchbox', { name: 'Search models' }).fill('Model 11');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(trigger).toContainText('Provider Model 11');
  await trigger.click();
  await expect(picker).toBeHidden();
});

test('stays inside a narrow viewport and supports reduced motion', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await installComposerModels(page);
  await bootWithWorkspace(page);
  // Home's composer stays open on a phone; its toolbar is visible at rest.
  await page.locator(COMPOSER_EDITOR).first().click();
  const trigger = page.getByRole('button', { name: /^Model settings:/ });
  await trigger.click();
  const picker = page.getByRole('dialog', { name: 'Model settings' });
  // Catalog hydration can reveal effort and reposition the popover. Compare
  // both rows in one layout snapshot rather than across that transition.
  await expect.poll(() => picker.evaluate((surface) => {
    const runtimeBox = surface.querySelector('[data-picker-page="runtime"]')!.getBoundingClientRect();
    const modelBox = surface.querySelector('[data-picker-page="model"]')!.getBoundingClientRect();
    return runtimeBox.bottom - modelBox.top;
  })).toBeLessThanOrEqual(0);
  const box = await picker.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(8);
  expect(box!.x + box!.width).toBeLessThanOrEqual(382);
  expect(box!.y).toBeGreaterThanOrEqual(8);
  expect(box!.y + box!.height).toBeLessThanOrEqual(836);
  const send = await page.getByRole('button', { name: 'Send (Enter)', exact: true }).boundingBox();
  expect(send!.x + send!.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath('composer-model-picker-mobile.png'), fullPage: true });
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
});

test('adapts effort to model capabilities and sends a valid pane override', async ({ page }, testInfo) => {
  const { ensures } = await installComposerModels(page);
  await bootWithWorkspace(page, 'Adaptive effort');
  const editor = page.locator(COMPOSER_EDITOR).first();
  await editor.fill('Start the model capability check');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect(page.getByText('Hello from mock kiro.').first()).toBeVisible();
  const trigger = page.getByRole('button', { name: /^Model settings:/ });
  await trigger.click();
  const picker = page.getByRole('dialog', { name: 'Model settings' });
  const selectModel = async (name: string) => {
    await picker.getByRole('button', { name: /Select model:/ }).click();
    await picker.getByRole('menuitemradio', { name, exact: true }).click();
    await expect(picker.getByRole('button', { name: `Select model: ${name}` })).toBeVisible();
  };
  await selectModel('Extended model');
  const effort = picker.getByRole('slider', { name: 'Thinking effort' });
  await expect(effort).toHaveAttribute('max', '5');
  await effort.press('End');
  await expect(trigger).toContainText('Max');
  await picker.screenshot({ path: testInfo.outputPath('effort-six-levels.png') });
  await selectModel('Limited model');
  await expect(effort).toHaveAttribute('max', '2');
  await expect(effort).toHaveAttribute('aria-valuetext', 'High');
  await expect(trigger).not.toContainText('Max');
  await selectModel('Fixed model');
  await expect(effort).toHaveCount(0);
  await expect(trigger).not.toContainText('High');
  await selectModel('Instant model');
  await expect(effort).toHaveCount(0);
  await expect(picker.getByText('Thinking effort', { exact: true })).toHaveCount(0);
  await expect(trigger).not.toContainText('High');
  await picker.screenshot({ path: testInfo.outputPath('effort-hidden.png') });
  await page.keyboard.press('Escape');
  await editor.fill('Continue without adjustable effort');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  await expect.poll(() => ensures.length).toBe(2);
  expect(ensures[1]).toMatchObject({ modelId: 'instant', reasoning: null });
});

test('hides effort when the selected provider does not support it', async ({ page }) => {
  await installComposerModels(page);
  await bootWithWorkspace(page);
  const trigger = page.getByRole('button', { name: /^Model settings:/ });
  await trigger.click();
  const picker = page.getByRole('dialog', { name: 'Model settings' });
  await picker.getByRole('button', { name: /Select runtime:/ }).click();
  await picker.getByRole('menuitemradio', { name: 'Pi', exact: true }).click();
  await picker.getByRole('button', { name: /Select provider:/ }).click();
  await picker.getByRole('menuitemradio', { name: 'Local', exact: true }).click();
  await expect(picker.getByRole('slider')).toHaveCount(0);
  await expect(trigger).not.toContainText('Medium');
});

test('keeps search and Back reachable while scrolling and filtering Pi models', async ({ page }, testInfo) => {
  await installComposerModels(page);
  await bootWithWorkspace(page);
  await page.getByRole('button', { name: /^Model settings:/ }).click();
  const picker = page.getByRole('dialog', { name: 'Model settings' });
  await picker.getByRole('button', { name: /Select runtime:/ }).click();
  await picker.getByRole('menuitemradio', { name: 'Pi', exact: true }).click();
  await picker.getByRole('button', { name: /Select model:/ }).click();
  const back = picker.getByRole('button', { name: 'Back to model settings' });
  const search = picker.getByRole('searchbox', { name: 'Search models' });
  await expect(search).toBeFocused();
  await expect(search).toHaveCSS('outline-style', 'none');
  await expect(search).toHaveCSS('box-shadow', 'none');
  // Same quiet field as the workspace / agent menus: no box, divider below.
  await expect(search).toHaveCSS('border-top-width', '0px');
  await expect(search).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(search.locator('xpath=..')).toHaveClass(/\bmichi-menu-search\b/);
  const originalBack = await back.boundingBox();
  const originalSearch = await search.boundingBox();
  const originalPicker = await picker.boundingBox();
  await picker.getByRole('menuitemradio').last().scrollIntoViewIfNeeded();
  await expect(picker.getByRole('menuitemradio').last()).toBeInViewport();
  await expect(back).toBeInViewport();
  await expect(search).toBeInViewport();
  expect(await back.boundingBox()).toEqual(originalBack);
  expect(await search.boundingBox()).toEqual(originalSearch);
  await picker.screenshot({ path: testInfo.outputPath('pi-model-search-scrolled.png') });
  await back.click();
  await expect(picker.getByRole('button', { name: /Select model:/ })).toBeFocused();
  await picker.getByRole('button', { name: /Select model:/ }).click();
  for (const query of ['Model 11', 'no matching model']) {
    await search.fill(query);
    await expect(picker.getByRole('menuitemradio')).toHaveCount(query === 'Model 11' ? 1 : 0);
    expect(await back.boundingBox()).toEqual(originalBack);
    expect(await picker.boundingBox()).toEqual(originalPicker);
    await back.click();
    await expect(picker.getByRole('button', { name: /Select model:/ })).toBeFocused();
    await picker.getByRole('button', { name: /Select model:/ }).click();
    await expect(search).toHaveValue('');
    await expect(search).toBeFocused();
  }
  await search.press('Escape');
  await expect(picker.getByRole('button', { name: /Select model:/ })).toBeFocused();
});

test('excludes the compact searchable picker from native window dragging', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await installComposerModels(page);
  await bootWithWorkspace(page);
  await page.getByRole('button', { name: /^Model settings:/ }).click();
  const picker = page.getByRole('dialog', { name: 'Model settings' });
  await picker.getByRole('button', { name: /Select runtime:/ }).click();
  await picker.getByRole('menuitemradio', { name: 'Pi', exact: true }).click();
  await picker.getByRole('button', { name: /Select model:/ }).click();
  await expect(picker.getByRole('searchbox')).toBeFocused();
  const back = picker.getByRole('button', { name: 'Back to model settings' });
  const box = (await back.boundingBox())!;
  const topbar = page.locator('.terminal-topbar');
  await expect(picker.locator('.composer-picker-content')).toHaveCSS('max-height', '240px');
  // Browser-injected clicks bypass native hit testing. Guard Electron's
  // no-drag exclusion explicitly, then exercise the visible button by pointer.
  await expect(topbar).toHaveCSS('-webkit-app-region', 'drag');
  await expect(picker).toHaveCSS('-webkit-app-region', 'no-drag');
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(back).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await picker.screenshot({ path: testInfo.outputPath('model-picker-back-hover.png') });
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(picker.getByRole('button', { name: /Select model:/ })).toBeFocused();
  await expect(picker.getByRole('searchbox')).toHaveCount(0);
});

for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
  test(`shows two-line runtime, provider and model summaries at ${viewport.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await installComposerModels(page);
    await bootWithWorkspace(page);
    await page.locator(COMPOSER_EDITOR).first().click();
    await page.getByRole('button', { name: /^Model settings:/ }).click();
    const picker = page.getByRole('dialog', { name: 'Model settings' });
    await picker.getByRole('button', { name: /Select runtime:/ }).click();
    await picker.getByRole('menuitemradio', { name: 'Pi', exact: true }).click();
    const rows = picker.locator('[data-picker-page]');
    await expect(rows).toHaveCount(3);
    expect(await rows.evaluateAll((elements) => elements.map((element) => element.getAttribute('data-picker-page')))).toEqual(['runtime', 'provider', 'model']);
    for (const row of await rows.all()) {
      const caption = await row.locator('.composer-picker-caption').boundingBox();
      const value = await row.locator('.composer-picker-value').boundingBox();
      expect(caption!.y + caption!.height).toBeLessThan(value!.y);
      expect(caption!.x).toBe(value!.x);
    }
    const content = picker.locator('.composer-picker-content');
    expect(await content.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeLessThanOrEqual(1);
    const box = await picker.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(8);
    expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width - 8);
    expect(box!.y).toBeGreaterThanOrEqual(8);
    expect(box!.y + box!.height).toBeLessThanOrEqual(viewport.height - 8);
    await picker.screenshot({ path: testInfo.outputPath(`pi-overview-${viewport.width}.png`) });
    await page.screenshot({ path: testInfo.outputPath(`pi-overview-page-${viewport.width}.png`), fullPage: true });
    await picker.getByRole('button', { name: /Select model:/ }).click();
    const back = picker.getByRole('button', { name: 'Back to model settings' });
    const search = picker.getByRole('searchbox');
    await expect(search).toHaveCSS('outline-style', 'none');
    await expect(search).toHaveCSS('box-shadow', 'none');
    await picker.getByRole('menuitemradio').last().scrollIntoViewIfNeeded();
    await expect(back).toBeInViewport();
    await expect(search).toBeInViewport();
    await search.fill('no match');
    await expect(picker.getByRole('status')).toHaveText('No matching models');
    await picker.screenshot({ path: testInfo.outputPath(`pi-search-empty-${viewport.width}.png`) });
    await back.click();
    await expect(picker.getByRole('button', { name: /Select model:/ })).toBeFocused();
  });
}
