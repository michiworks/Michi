import { expect, test, type Locator, type Page } from '@playwright/test';
import { bootWithWorkspace, installMockApi, sseBody } from '../fixtures/mockApi';
import { COMPOSER_EDITOR } from '../fixtures/shell';
import { installComposerModels, pickEffort } from '../fixtures/composerModels';

// The model button when its model or effort changes (mocks/effort-motion, A + A,
// 2026-11-29): the dial's needle springs to the new level, and another model's
// mark and name swap in place while the button's width settles.

const MODELS = [
  { id: 'gemini-4-argon', label: 'Gemini 4 Argon', supportsReasoning: true, supportedReasoningLevels: ['low', 'medium', 'high'], defaultReasoning: 'medium' },
  { id: 'anthropic/claude-opus-5-5', label: 'Claude Opus 5.5', supportsReasoning: true, supportedReasoningLevels: ['low', 'medium', 'high', 'max'], defaultReasoning: 'medium' },
  { id: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro Preview', supportsReasoning: false, supportedReasoningLevels: [] },
];

const settled = (trigger: Locator) => expect.poll(() => trigger.evaluate((chip) => ({
  animations: chip.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length,
  leaving: chip.querySelectorAll('[data-leaving]').length, settling: chip.hasAttribute('data-width-settling'), inlineWidth: chip.style.width,
}))).toEqual({ animations: 0, leaving: 0, settling: false, inlineWidth: '' });

const needleAngle = (trigger: Locator) => trigger.evaluate((chip) => {
  const end = chip.querySelector('.composer-model-trigger-gauge')?.querySelectorAll('path')[2]?.getAttribute('d')?.match(/L([\d.-]+) ([\d.-]+)/);
  if (!end) return null;
  const angle = (Math.atan2(Number(end[2]) - 9.5, Number(end[1]) - 8) * 180) / Math.PI;
  return angle < 90 ? angle + 360 : angle;
});

async function boot(page: Page) {
  const { status } = await installComposerModels(page);
  const providers = [{ id: 'openrouter', label: 'OpenRouter', keyLabel: 'API key', envVars: [], defaultModel: 'gemini-4-argon', supportsReasoning: true, hasKey: true }];
  Object.assign(status, { runtime: 'pi', label: 'Pi', provider: 'openrouter', model: 'gemini-4-argon', reasoning: 'medium', providers,
    capabilities: { ...status.capabilities, providerModels: true } });
  for (const endpoint of ['models', 'runtime-catalog']) {
    await page.route(`**/api/agent/${endpoint}*`, (route) => route.fulfill({ json: { models: MODELS, providers, capabilities: status.capabilities, sanitizedModel: null } }));
  }
  await bootWithWorkspace(page, 'Model motion');
  const trigger = page.getByRole('button', { name: /^Model settings:/ });
  // The catalog, and with it the model's name, arrives once the picker opens.
  await trigger.click();
  await expect(trigger).toContainText('Gemini 4 Argon');
  await settled(trigger);
  return { trigger, picker: page.getByRole('dialog', { name: 'Model settings' }) };
}

interface Frame { t: number; width: number; mark: number; name: number; overflow: number; angle: number | null; settling: boolean }

/** Records the button every frame until `read` is called. */
async function record(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __stop: boolean };
    w.__frames = [];
    w.__stop = false;
    const t0 = performance.now();
    const opacity = (els: Element[]) => Math.max(0, ...els.map((el) => Number(getComputedStyle(el).opacity)));
    const tick = () => {
      const chip = document.querySelector<HTMLElement>('.composer-model-trigger');
      if (chip) {
        const labels = [...chip.querySelectorAll('.t-chip-label')];
        const label = labels.find((el) => !el.closest('[data-leaving]'));
        let overflow = 0;
        if (label && getComputedStyle(label).textOverflow === 'ellipsis') {
          const range = document.createRange();
          range.selectNodeContents(label);
          overflow = range.getBoundingClientRect().width - label.getBoundingClientRect().width;
        }
        const d = chip.querySelector('.composer-model-trigger-gauge')?.querySelectorAll('path')[2]?.getAttribute('d');
        const end = d?.match(/L([\d.-]+) ([\d.-]+)/);
        let angle: number | null = null;
        if (end) {
          angle = (Math.atan2(Number(end[2]) - 9.5, Number(end[1]) - 8) * 180) / Math.PI;
          if (angle < 90) angle += 360;
        }
        w.__frames.push({ t: performance.now() - t0, width: chip.getBoundingClientRect().width,
          mark: opacity([...chip.querySelectorAll('.composer-model-mark > span:first-child > span')]),
          name: opacity(labels.map((el) => el.parentElement!)), overflow, angle, settling: chip.hasAttribute('data-width-settling') });
      }
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  return async (): Promise<Frame[]> => page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __stop: boolean };
    w.__stop = true;
    return w.__frames;
  });
}

test('the dial\'s needle sweeps to the new level without passing it, and lands at once under reduced motion', async ({ page }) => {
  const { trigger, picker } = await boot(page);
  const read = await record(page);
  await pickEffort(picker, 'High');
  await expect(trigger.locator('.composer-model-trigger-gauge')).toHaveAttribute('data-effort', '1');
  // The needle runs on motion's frame loop, which getAnimations() does not list.
  await expect.poll(() => needleAngle(trigger)).toBeCloseTo(390, 0);
  await page.waitForTimeout(50);
  const angles = (await read()).map((f) => f.angle!).filter((a, i, all) => i === 0 || a !== all[i - 1]);
  // Medium (270°) to High (390°), through the frames between, never past it.
  expect(angles[0]).toBeCloseTo(270, 0);
  expect(angles.at(-1)).toBeCloseTo(390, 0);
  expect(angles.length, 'frames between the two levels').toBeGreaterThanOrEqual(5);
  angles.slice(1).forEach((a, i) => expect(a, `frame ${i + 1}`).toBeGreaterThanOrEqual(angles[i] - 0.01));
  expect(Math.max(...angles)).toBeLessThanOrEqual(390.01);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  const readReduced = await record(page);
  await pickEffort(picker, 'Low');
  await expect(trigger.locator('.composer-model-trigger-gauge')).toHaveAttribute('data-effort', '0');
  await page.waitForTimeout(150);
  const reduced = [...new Set((await readReduced()).map((f) => Math.round(f.angle!)))];
  expect(reduced).toEqual(expect.arrayContaining([150]));
  expect(reduced.filter((a) => a !== 150 && a !== 390), 'no frame between Low and High').toEqual([]);
});

test('another model swaps its mark and name in place without the button going dark, and its width settles with no ellipsis', async ({ page }) => {
  const { trigger, picker } = await boot(page);
  const pick = async (name: string) => {
    const read = await record(page);
    await picker.getByRole('menuitemradio', { name: new RegExp(`^${name}`) }).first().click();
    await expect(trigger).toContainText(name);
    await settled(trigger);
    await page.waitForTimeout(300);
    return read();
  };

  // Another maker: mark, name and needle (Medium of three to Medium of four).
  let frames = await pick('Claude Opus 5.5');
  await expect(trigger.locator('[data-model-mark]')).toHaveAttribute('data-model-mark', 'claude');
  // Chromium, 2026-11-29: about 0.7 and 0.55 at the one frame before the new ones start; the old timing (an eased exit, a
  // spring fade-in, a delayed name) went to 0.34 and 0.23.
  expect(Math.min(...frames.map((f) => f.mark)), 'the mark never fades out before its successor shows').toBeGreaterThanOrEqual(0.5);
  expect(Math.min(...frames.map((f) => f.name)), 'the name never fades out before its successor shows').toBeGreaterThanOrEqual(0.4);
  expect(Math.max(...frames.map((f) => f.overflow)), 'no frame ellipsizes the name').toBeLessThanOrEqual(0.05);
  await expect.poll(() => needleAngle(trigger).then((a) => Math.round(a!))).toBe(230);

  // A model without effort: the dial's slot closes and the width settles through the frames between.
  frames = await pick('Gemini 3.1 Pro Preview');
  await expect(trigger.locator('.composer-model-trigger-gauge')).toHaveCount(0);
  const widths = [...new Set(frames.map((f) => Math.round(f.width * 10) / 10))];
  expect(widths.length, 'widths between the two').toBeGreaterThanOrEqual(5);
  expect(frames.some((f) => f.settling)).toBe(true);
  expect(Math.max(...frames.map((f) => f.overflow)), 'no frame ellipsizes the name').toBeLessThanOrEqual(0.05);
  await expect(trigger.locator('.t-chip-label')).toHaveCount(1);

  // Reduced motion: the width changes at once.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  frames = await pick('Gemini 4 Argon');
  expect(frames.some((f) => f.settling)).toBe(false);
  expect([...new Set(frames.map((f) => Math.round(f.width)))].length).toBeLessThanOrEqual(3);
});

test('Send stays lit while Stop takes its place on the plate', async ({ page }) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await installMockApi(page, { custom: async (route) => {
    if (!/\/chats\/[^/]+\/message$/.test(new URL(route.request().url()).pathname)) return false;
    if (route.request().postData()?.includes('Hold this reply')) await held;
    await route.fulfill({ contentType: 'text/event-stream', body: sseBody([
      { event: 'chunk', data: { text: 'Ready.' } }, { event: 'done', data: { persisted: true } },
    ]) });
    return true;
  } });
  await bootWithWorkspace(page);
  const editor = page.locator(COMPOSER_EDITOR).first();
  const send = page.getByRole('button', { name: 'Send (Enter)', exact: true });
  await editor.fill('Open the chat');
  await send.click();
  await expect(page.getByText('Ready.', { exact: true })).toBeVisible();
  await editor.fill('Hold this reply');
  try {
    const samples = await send.evaluate(async (plate) => {
      const frames: number[] = [];
      let overlapped = false;
      plate.click();
      const start = performance.now();
      do {
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        const glyphs = [...plate.querySelectorAll('[data-glyph]')];
        overlapped ||= glyphs.length > 1;
        frames.push(Math.max(0, ...glyphs.map((glyph) => Number(getComputedStyle(glyph).opacity) * Number(getComputedStyle(glyph.parentElement!).opacity))));
      } while (performance.now() - start < 350);
      return { overlapped, dimmest: Math.min(...frames) };
    });
    await expect(page.getByRole('button', { name: 'Stop stream', exact: true })).toBeVisible();
    expect(samples.overlapped).toBe(true);
    expect(samples.dimmest).toBeGreaterThanOrEqual(0.5);
  } finally {
    release();
  }
});
