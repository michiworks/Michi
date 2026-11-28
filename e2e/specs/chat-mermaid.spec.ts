import { expect, test, type Page } from '@playwright/test';
import { bootWithWorkspace, installMockApi } from '../fixtures/mockApi';
import { COMPOSER_EDITOR } from '../fixtures/shell';

const STATE = [
  'stateDiagram-v2',
  '  [*] --> pending: 来源在自己的事务里写入',
  '  pending --> begun: 对话空闲，轮次落库（= 投递成功）',
  '  begun --> settled: 跑完 / 失败 / 取消 / 被重启打断（不重跑）',
  '  settled --> [*]',
].join('\n');

async function drawInAnswer(page: Page, code: string) {
  await installMockApi(page, { streamEvents: [
    { event: 'chunk', data: { text: `Lifecycle.\n\n\`\`\`mermaid\n${code}\n\`\`\`` } },
    { event: 'done', data: { stopReason: 'end_turn' } },
  ] });
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, reduceMotion: true, terminalPalette: 'monokai' })));
  await bootWithWorkspace(page, 'Diagrams');
  await page.locator(COMPOSER_EDITOR).first().fill('Draw it');
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
  const svg = page.locator('.michi-mermaid-svg svg');
  await expect(svg).toBeVisible();
  return svg;
}

test('a state diagram draws its start, end and transition words in the ink on a dark palette', async ({ page }) => {
  const svg = await drawInAnswer(page, STATE);
  const colors = await svg.evaluate((root) => {
    const fill = (selector: string) => getComputedStyle(root.querySelector(selector)!).fill;
    return {
      ink: getComputedStyle(root.querySelector('.nodeLabel')!).color,
      start: fill('circle.state-start'),
      endDot: fill('.node[id*="_end-"]>g>g>path'),
      endRing: getComputedStyle(root.querySelector('.node[id*="_end-"]>g>path')!).stroke,
      words: [...root.querySelectorAll('.edgeLabel p')].map(p => getComputedStyle(p).color),
    };
  });
  expect(colors.start).toBe(colors.ink);
  expect(colors.endDot).toBe(colors.ink);
  expect(colors.endRing).toBe(colors.ink);
  expect(colors.words.length).toBe(3);
  for (const color of colors.words) expect(color).toBe(colors.ink);
});

test('a long label wraps inside its box when it measures a fraction off the wrap width', async ({ page }) => {
  // A label box half a pixel wider than the wrap width, as fractional text
  // metrics can measure it.
  await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style');
    style.textContent = 'foreignObject > div { box-sizing: content-box !important; padding-right: 0.5px !important }';
    document.head.append(style);
  }));
  const svg = await drawInAnswer(page, STATE);
  const overflow = await svg.evaluate((root) => [...root.querySelectorAll('.edgeLabel foreignObject')].filter(box => box.textContent).map((box) => {
    const range = document.createRange();
    range.selectNodeContents(box);
    const words = range.getBoundingClientRect();
    return { text: box.textContent, past: words.right - box.getBoundingClientRect().right };
  }));
  expect(overflow.length).toBe(3);
  for (const label of overflow) expect(label.past, label.text ?? '').toBeLessThanOrEqual(1);
});
