import { deflateSync, crc32 } from 'node:zlib';
import { test, expect } from '@playwright/test';
import { installMockApi, bootWithWorkspace } from '../fixtures/mockApi';
import { COMPOSER_EDITOR } from '../fixtures/shell';

/** A 640×400 gradient PNG, large enough to zoom and pan. */
function gradientPng(width = 640, height = 400): Buffer {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) {
      rows[row + 1 + x * 3] = Math.round((x / width) * 255);
      rows[row + 2 + x * 3] = Math.round((y / height) * 255);
      rows[row + 3 + x * 3] = 160;
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4);
  header[8] = 8; header[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

test('the image viewer zooms, saves and copies the image', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const png = gradientPng();
  await installMockApi(page, {
    streamEvents: [
      { event: 'artifact_saved', data: { name: 'screenshot', filePath: '.attachments/shot.png', size: png.length, contextId: 'ctx-image' } },
      { event: 'chunk', data: { text: 'Saved the screenshot.' } },
      { event: 'done', data: { stopReason: 'end_turn' } },
    ],
    custom: async (route) => {
      if (!new URL(route.request().url()).pathname.endsWith('/shot.png')) return false;
      await route.fulfill({ status: 200, contentType: 'image/png', body: png });
      return true;
    },
  });
  await bootWithWorkspace(page);
  await page.locator(COMPOSER_EDITOR).first().fill('Save a screenshot');
  await page.getByRole('button', { name: /Send \(Enter\)/ }).click();
  await expect(page.getByText('Saved the screenshot.')).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Shift+A');
  await page.getByText('screenshot', { exact: true }).click();

  const viewer = page.getByRole('dialog', { name: 'screenshot' });
  const image = viewer.locator('img.lightbox-image');
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth)).toBe(640);
  const fitted = await image.boundingBox();

  await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(400); await page.screenshot({ path: '/tmp/lb-fit.png' }); // TMP
  await viewer.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(async () => (await image.boundingBox())?.width).toBeCloseTo(fitted!.width * 1.5, 0);
  await page.waitForTimeout(400); await viewer.getByRole('button', { name: 'Copy image' }).hover(); await page.waitForTimeout(700); await page.screenshot({ path: '/tmp/lb-zoom.png' }); // TMP
  await viewer.getByRole('button', { name: /^Fit to window/ }).click();
  await expect.poll(async () => (await image.boundingBox())?.width).toBeCloseTo(fitted!.width, 0);

  // The wheel zooms about the pointer, and the dialog stays open.
  await page.mouse.move(fitted!.x + fitted!.width / 2, fitted!.y + fitted!.height / 2);
  await page.mouse.wheel(0, -300);
  await expect.poll(async () => (await image.boundingBox())!.width).toBeGreaterThan(fitted!.width * 1.2);
  await expect(viewer).toBeVisible();
  await page.keyboard.press('0');

  const download = page.waitForEvent('download');
  await viewer.getByRole('button', { name: 'Save image' }).click();
  expect((await download).suggestedFilename()).toBe('screenshot.png');

  await viewer.getByRole('button', { name: 'Copy image' }).click();
  await expect(viewer.getByRole('status')).toHaveText('Copied');
  const copied = await page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return item.types;
  });
  expect(copied).toContain('image/png');
});
