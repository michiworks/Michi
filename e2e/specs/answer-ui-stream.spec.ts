import { expect, test, type Page } from '@playwright/test';
import { bootWithWorkspace, installMockApi, type SseEvent } from '../fixtures/mockApi';
import { controlledStreamState, installControlledChatStream, pushChatStream } from '../fixtures/controlledChatStream';
import { COMPOSER_EDITOR } from '../fixtures/shell';
import { ANSWER_UI_SANDBOX_HTML } from '../../backend/src/services/answerUi/sandboxDocument';
import { COMPONENT_SANDBOX_HEADERS } from '../../backend/src/services/pages/sandboxDocument';

// The real sandbox document; every other /api call stays on the mock API.
async function serveSandbox(page: Page) {
  await page.route('**/api/answer-ui-sandbox-wrapper', route => route.fulfill({
    status: 200, headers: COMPONENT_SANDBOX_HEADERS, body: ANSWER_UI_SANDBOX_HTML,
  }));
}

async function boot(page: Page, palette: string, streamEvents?: SseEvent[], reduceMotion = true) {
  await installMockApi(page, streamEvents ? { streamEvents } : {});
  await serveSandbox(page);
  await page.addInitScript(([terminalPalette, reduced]) => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, reduceMotion: reduced, terminalPalette })), [palette, reduceMotion] as const);
  await bootWithWorkspace(page, 'Answer UI');
}

async function ask(page: Page, text: string) {
  await page.locator(COMPOSER_EDITOR).first().fill(text);
  await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
}

const chunk = (text: string): SseEvent => ({ event: 'chunk', data: { text } });

test('a streaming ```ui block works before it is finished and keeps what the reader set', async ({ page }) => {
  await installControlledChatStream(page);
  await boot(page, 'bone');
  await ask(page, 'Scale my recipe');
  await expect.poll(async () => (await controlledStreamState(page)).requests.length).toBe(1);
  // Every frame from here: was the block's code ever on screen before the reader asked for it?
  await page.evaluate(() => {
    const w = window as unknown as { __codeSeen?: boolean };
    w.__codeSeen = false;
    const tick = () => {
      const seen = [...document.querySelectorAll('.terminal-message-assistant [data-michi-code-block]')]
        .some((c) => !c.closest('[data-show-code]') && (c.textContent ?? '').includes('useState'));
      w.__codeSeen ||= seen;
      requestAnimationFrame(tick);
    };
    tick();
  });

  // The control's script, then the control, then nothing more yet: its Card is still open.
  await pushChatStream(page, [chunk('For more bagels, multiply each amount.\n\n```ui\n<script>const [n, setN] = useState(3)</script>\n<Card title="Bagel recipe">\n<Slider label="Bagels" value={n} min={1} max={12} onChange={setN} />\n')]);
  const block = page.locator('[data-michi-answer-ui]');
  const slider = block.getByLabel('Bagels');
  await expect(slider).toBeVisible();
  await expect(block).toHaveAttribute('data-streaming', 'true');
  await slider.fill('7');
  await expect(block.locator('output')).toHaveText('7');

  // The rest arrives, then the fence closes and the answer finishes.
  await pushChatStream(page, [chunk('<Table columns={["Ingredient", "Amount"]} rows={[["Bread flour", `${75 * n} g`], ["Water", `${45 * n} g`]]} />\n</Card>\n')]);
  await expect(block.getByRole('cell', { name: '525 g' })).toBeVisible();
  await pushChatStream(page, [chunk('```\n\nBake at 220 °C.'), { event: 'done', data: { stopReason: 'end_turn' } }], true);
  await expect(page.getByText('Bake at 220 °C.')).toBeVisible();

  const finished = page.locator('[data-michi-answer-ui]');
  await expect(finished).not.toHaveAttribute('data-streaming', 'true');
  await expect(finished.getByLabel('Bagels')).toHaveValue('7');
  await expect(finished.getByRole('cell', { name: '315 g' })).toBeVisible();

  expect(await page.evaluate(() => (window as unknown as { __codeSeen?: boolean }).__codeSeen)).toBe(false);

  // Its code is one click away.
  await finished.hover();
  await finished.getByRole('button', { name: 'Show code' }).click();
  await expect(finished.locator('[data-michi-code-block]')).toContainText('useState(3)');
});

test('each part comes in once while the answer is written, and none again when it ends', async ({ page }) => {
  await installControlledChatStream(page);
  await boot(page, 'bone', undefined, false);
  await page.evaluate(() => {
    const w = window as unknown as { __arrived: string[] };
    w.__arrived = [];
    document.addEventListener('animationstart', (event) => {
      if (event.animationName === 'aui-arrive') w.__arrived.push((event.target as Element).className);
    });
  });
  const arrived = () => page.evaluate(() => (window as unknown as { __arrived: string[] }).__arrived);
  await ask(page, 'Weather');
  await expect.poll(async () => (await controlledStreamState(page)).requests.length).toBe(1);
  await pushChatStream(page, [chunk('Sunny.\n\n```ui\n<Card title="Seattle">\n<Stat label="High" value="53°F" />\n')]);
  const block = page.locator('[data-michi-answer-ui]');
  await expect(block.getByText('53°F')).toBeVisible();
  await expect(block.locator('[data-arriving]')).toHaveCount(0);
  const before = await arrived();
  expect(before[0]).toBe('aui-card');
  await pushChatStream(page, [chunk('<Badge>Fog</Badge>\n</Card>\n```\n\nTake a coat.'), { event: 'done', data: { stopReason: 'end_turn' } }], true);
  await expect(page.getByText('Take a coat.')).toBeVisible();
  await expect(block).not.toHaveAttribute('data-streaming', 'true');
  await expect(block.locator('[data-arriving]')).toHaveCount(0);
  const after = (await arrived()).slice(before.length);
  // The badge may still have been coming in when the block was mounted again; then it carries on.
  expect(after.length).toBeGreaterThan(0);
  expect(new Set(after)).toEqual(new Set(['aui-badge']));
});

test('a block whose program cannot draw stays its code', async ({ page }) => {
  await boot(page, 'bone', [
    chunk('Here.\n\n```ui\n<Marquee>nope</Marquee>\n```\n\nAfter.'),
    { event: 'done', data: { stopReason: 'end_turn' } },
  ]);
  await ask(page, 'Draw');
  await expect(page.getByText('After.')).toBeVisible();
  await expect(page.locator('[data-michi-code-block]')).toContainText('<Marquee>nope</Marquee>');
  await expect(page.locator('[data-michi-answer-ui]')).toHaveCount(0);
});

// Each render takes longer than the gap between two moves or two keys, so several are always on their way.
const SLOW = [
  '```ui',
  '<script>const [n, setN] = useState(0); const [name, setName] = useState(""); for (const end = Date.now() + 60; Date.now() < end;);</script>',
  '<Slider label="Bagels" value={n} min={0} max={50} onChange={setN} />',
  '<Input label="Name" value={name} onChange={setName} />',
  '<Text>{`Program has ${n} for ${name || "nobody"}.`}</Text>',
  '```',
].join('\n');

test('a slow program ends on the last move and the last key, and never takes one back', async ({ page }) => {
  await boot(page, 'bone', [chunk(SLOW), { event: 'done', data: { stopReason: 'end_turn' } }]);
  await ask(page, 'Scale it');
  const block = page.locator('[data-michi-answer-ui]');
  const slider = block.getByLabel('Bagels');
  await expect(slider).toBeVisible();
  // Every value the thumb shows, frame by frame, while it only moves up.
  await slider.evaluate((input: HTMLInputElement) => {
    const w = window as unknown as { __thumb: number[] };
    w.__thumb = [];
    const tick = () => { w.__thumb.push(Number(input.value)); requestAnimationFrame(tick); };
    tick();
  });
  await slider.focus();
  for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowRight', { delay: 5 });
  await expect(block.getByText('Program has 20 for nobody.')).toBeVisible();
  await expect(slider).toHaveValue('20');
  const thumb = await page.evaluate(() => (window as unknown as { __thumb: number[] }).__thumb);
  expect(thumb.filter((value, i) => i > 0 && value < thumb[i - 1])).toEqual([]);

  await block.getByLabel('Name').pressSequentially('Bagel baker', { delay: 15 });
  await expect(block.getByText('Program has 20 for Bagel baker.')).toBeVisible();
  await expect(block.getByLabel('Name')).toHaveValue('Bagel baker');
});

const SHOWCASE = [
  'Portland edges out Seattle on Sunday: warmer and sunnier earlier.',
  '',
  '```ui',
  '<script>const [unit, setUnit] = useState("°F"); const t = f => `${unit === "°F" ? f : Math.round((f - 32) * 5 / 9)}${unit}`;</script>',
  '<Segmented label="Units" options={["°F", "°C"]} value={unit} onChange={setUnit} />',
  '<Grid columns={2}>',
  '  <Card title="Seattle, WA">',
  '    <Row justify="between" align="baseline"><Stat label="High" value={t(53)} /><Badge tone="muted">Fog → Sun</Badge></Row>',
  '    <Progress label="Rain chance" value={10} />',
  '    <Text size="sm" tone="muted">Best sunshine 1–5 PM</Text>',
  '  </Card>',
  '  <Card title="Portland, OR">',
  '    <Row justify="between" align="baseline"><Stat label="High" value={t(56)} /><Badge tone="ok">Mostly sunny</Badge></Row>',
  '    <Progress label="Rain chance" value={5} />',
  '    <Text size="sm" tone="muted">Best sunshine 9 AM–5 PM</Text>',
  '  </Card>',
  '</Grid>',
  '<Chart title="Hourly temperature" kind="line" unit={unit} data={[9, 11, 13, 15, 17].map(h => ({ label: `${h}:00`, Seattle: parseInt(t(44 + h - 9)), Portland: parseInt(t(47 + h - 9)) }))} />',
  '```',
  '',
  'And where the sun sets through the year:',
  '',
  '```ui',
  '<script>const [month, setMonth] = useState(6); const az = 270 + 30 * Math.cos((month - 6) * Math.PI / 6);</script>',
  '<Slider label="Month" value={month} min={1} max={12} step={1} display={["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][month - 1]} onChange={setMonth} />',
  '<Svg width={320} height={140}>',
  '  <Line x1={10} y1={110} x2={310} y2={110} tone="muted" />',
  '  <Path d="M 40 110 A 120 90 0 0 1 280 110" tone="muted" dashed />',
  '  <Circle cx={160 + (az - 270) * 4} cy={104} r={8} tone="warn" filled />',
  '  <Label x={160} y={128} anchor="middle" tone="muted">West</Label>',
  '  <Label x={20} y={128} tone="muted">SW</Label>',
  '  <Label x={300} y={128} anchor="end" tone="muted">NW</Label>',
  '</Svg>',
  '<Text size="sm" tone="muted">Sunset bearing {Math.round(az)}°</Text>',
  '```',
].join('\n');

for (const [palette, width] of [['bone', 1440], ['black', 1440], ['bone', 390]] as const) {
  test(`showcase answer draws in ${palette} at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 1100 });
    await boot(page, palette, [chunk(SHOWCASE), { event: 'done', data: { stopReason: 'end_turn' } }]);
    await ask(page, 'Compare Seattle and Portland this Sunday');
    const blocks = page.locator('[data-michi-answer-ui]');
    await expect(blocks).toHaveCount(2);
    await expect(blocks.first().getByRole('heading', { name: 'Portland, OR' })).toBeVisible();
    await expect(blocks.nth(1).getByText(/Sunset bearing \d+°/)).toBeVisible();
    await blocks.first().getByRole('radio', { name: '°C' }).click();
    await expect(blocks.first().getByRole('radio', { name: '°C' })).toBeChecked();
    // The control sits above what it changes, and the cards follow it.
    await expect(blocks.first().getByText('12°C', { exact: true })).toBeVisible();
    await expect(blocks.first().locator('svg').first()).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(400);
    const answer = page.locator('.terminal-message-assistant').last();
    await answer.screenshot({ path: testInfo.outputPath(`answer-ui-${palette}-${width}.png`), animations: 'disabled' });
    await page.screenshot({ path: `/tmp/answer-ui-shots/answer-ui-${palette}-${width}.png`, fullPage: true, animations: 'disabled' });
  });
}
