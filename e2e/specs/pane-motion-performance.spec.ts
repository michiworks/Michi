import { expect, test, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';
import { writeFileSync } from 'node:fs';
import { openThreadFromSidebar } from '../fixtures/shell';

async function boot(page: Page, count = 2, widthMode = 'adaptive') {
  await installMockApi(page, { custom: async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/agent-runs') { await route.fulfill({ json: { runs: [] } }); return true; }
    if (path === '/api/agent-runs/subscribe') {
      await route.fulfill({ contentType: 'text/event-stream', body: ': keepalive\n\n' }); return true;
    }
    return false;
  } });
  await page.addInitScript(({ count, widthMode }) => {
    localStorage.clear(); sessionStorage.clear();
    const ids = ['root', 'second', 'third', 'fourth'];
    const paragraph = 'A quiet workspace preserves the reading position and the shape of every paragraph. Pane changes should keep code readable and apply the final text width once, without squeezing words through intermediate columns.';
    const answer = Array.from({ length: 30 }, (_, i) => `### Section ${i + 1}\n\n${paragraph}\n\n\`\`\`typescript\nconst pane = { width: 800, index: ${i} };\nconst result = items.map(item => ({ ...item, pane }));\n\`\`\`\n\n${paragraph}`).join('\n\n');
    const nodes = Object.fromEntries(ids.map(id => [id, {
      nodeId: id, kind: 'chat', chatId: null, projectId: 'motion-ws', title: `${id} conversation`, status: 'idle', followUps: [],
      messages: [
        { id: `${id}-q`, role: 'user', text: 'Review the pane motion.', toolCalls: [], createdAt: 1 },
        { id: `${id}-a`, role: 'assistant', text: '', toolCalls: [], createdAt: 2,
          blocks: [{ id: `${id}-block`, kind: 'answer', rawText: answer }] },
      ],
    }]));
    localStorage.setItem('michi:migrated', '1');
    localStorage.setItem('michi:v1:state', JSON.stringify({ version: 6, activeProjectId: 'motion-ws', nodes, projects: [{
      id: 'motion-ws', name: 'Pane motion measurement', chatIds: ids,
      edges: ids.slice(1).map(target => ({ source: 'root', target, kind: 'branch' })),
      trees: [{ id: 'tree', rootNodeId: 'root', name: 'root conversation', createdAt: 1, lastActiveAt: 1 }], activeTreeId: 'tree', contexts: [], createdAt: 1,
    }] }));
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ paneWidthMode: widthMode, defaultPaneWidth: 800, singlePaneContentWidth: null }));
    sessionStorage.setItem('michi:panes:open', JSON.stringify({ 'motion-ws::tree': ids.slice(0, count) }));
    sessionStorage.setItem('michi:panes:focus', JSON.stringify({ 'motion-ws::tree': 'root' }));
  }, { count, widthMode });
  await page.goto('/');
  await openThreadFromSidebar(page, 'root conversation');
  await expect(page.locator('.terminal-dashboard > [data-node-id]')).toHaveCount(count);
  await expect(page.locator('.terminal-dashboard .prose p').first()).toBeAttached();
  await page.waitForTimeout(700);
}

async function sample(page: Page, action: 'open' | 'close', count: number) {
  return page.evaluate(async ({ action, count }) => {
    const strip = document.querySelector<HTMLElement>('.terminal-dashboard')!;
    // Only a single known paragraph is observed, never all transcript descendants.
    const paragraph = strip.querySelector<HTMLElement>('[data-msg-id="root-a"] .prose p')!;
    const initial = paragraph.getBoundingClientRect().width;
    const start = performance.now();
    let previousTime = start;
    if (action === 'open') {
      const row = [...document.querySelectorAll<HTMLElement>('aside *')].find(el => el.textContent === `${count === 1 ? 'second' : 'third'} conversation`);
      row!.click();
    } else {
      (document.activeElement as HTMLElement)?.blur();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', [/Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey']: true, bubbles: true, cancelable: true }));
    }
    const frames = [];
    for (let i = 0; i < 36; i++) {
      await new Promise(requestAnimationFrame);
      const time = performance.now();
      const panes = [...strip.querySelectorAll<HTMLElement>(':scope > [data-node-id]')];
      // Each caption's title and, beneath it, its fill move with the pane.
      const error = Math.max(...panes.flatMap(pane => [
        document.querySelector<HTMLElement>(`[data-pane-caption-id="${pane.dataset.nodeId}"]`)!,
        document.querySelector<HTMLElement>(`[data-pane-caption-fill="${pane.dataset.nodeId}"]`)!,
      ].map(caption => Math.abs(pane.getBoundingClientRect().left - caption.getBoundingClientRect().left))));
      frames.push({ time: time - start, delta: time - previousTime, width: paragraph.getBoundingClientRect().width, scroll: strip.scrollLeft, error,
        widths: panes.map(pane => pane.getBoundingClientRect().width),
        scale: panes.map(pane => new DOMMatrixReadOnly(getComputedStyle(pane).transform).a),
      });
      previousTime = time;
    }
    return { initial, frames, changes: frames.filter((f, i) => Math.abs(f.width - (i ? frames[i - 1].width : initial)) > .1).length };
  }, { action, count });
}

test.use({ viewport: { width: 1480, height: 1000 } });

// Opening or closing a pane lands the strip's layout in one frame (owner, 2026-12-08): no track or
// caption slides, resizes, clips or fades. Only a new pane's content fades in, and the strip scrolls
// to a pane that has just opened. Phones (≤700px) show one pane with no caption strip.

/**
 * Records every WAAPI animation started on an element with `className` that was left to run (not
 * cancelled before it finished): its keyframes and timing. The fade of a new pane's or the panel's
 * content is one of these, and a busy first frame can leave no painted frame of it to sample.
 */
async function recordAnimations(page: Page, className: string) {
  await page.addInitScript((className) => {
    const started: { owner: string | null; frames: unknown; duration: unknown; easing: unknown; cancelled: boolean }[] = [];
    (window as unknown as { __started: typeof started }).__started = started;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (this: Element, frames: Keyframe[] | PropertyIndexedKeyframes | null, options?: number | KeyframeAnimationOptions) {
      const animation = animate.call(this, frames, options);
      if (this.classList.contains(className)) {
        const timing = typeof options === 'object' ? options : {};
        const entry = { owner: this.closest<HTMLElement>('[data-node-id]')?.dataset.nodeId ?? null, frames, duration: timing.duration, easing: timing.easing, cancelled: false };
        started.push(entry);
        let finished = false;
        animation.addEventListener('finish', () => { finished = true; });
        animation.addEventListener('cancel', () => { if (!finished) entry.cancelled = true; });
      }
      return animation;
    };
  }, className);
  return () => page.evaluate(() => (window as unknown as { __started: { owner: string | null; frames: unknown; duration: unknown; easing: unknown; cancelled: boolean }[] }).__started
    .filter((entry) => !entry.cancelled).map(({ cancelled: _cancelled, ...entry }) => entry));
}

/**
 * What the strip paints in each frame after `act`: the tracks and their captions, what animates on
 * them, and where the strip stands. `opened` adds the new pane's content and its wrapper.
 */
async function frames(page: Page, act: { close?: string; closeFocused?: boolean; open?: string }, opened?: string) {
  return page.evaluate(async ({ act, opened }) => {
    const strip = document.querySelector<HTMLElement>('.terminal-dashboard')!;
    if (act.open) {
      [...document.querySelectorAll<HTMLElement>('aside *')].find(el => el.textContent === `${act.open} conversation`)!.click();
    } else if (act.close) {
      document.querySelector<HTMLElement>(`[aria-label="Close ${act.close} conversation"]`)!.click();
    } else {
      (document.activeElement as HTMLElement)?.blur();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', [/Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey']: true, bubbles: true, cancelable: true }));
    }
    // What would move, clip, resize or fade its element (reduced motion leaves 0.01ms colour transitions, which do not).
    // After the frame's own style and layout, so each sample is what that frame painted: a scroll timeline read
    // inside requestAnimationFrame still holds the offset the frame began with.
    const painted = () => new Promise<void>(resolve => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => resolve();
      channel.port2.postMessage(null);
    });
    const moves = (animation: Animation) => !!animation.effect?.getKeyframes().some(frame => ['transform', 'translate', 'clipPath', 'opacity', 'width', 'left'].some(property => property in frame));
    // The strip's scroll reads its progress from a clock. A sample every 22ms of that clock, however long a frame takes here.
    const scrollClock = () => strip.getAnimations().find(animation => !(animation instanceof CSSTransition));
    const frames = [];
    for (let i = 0; i < 30; i++) {
      const clock = scrollClock();
      if (clock) {
        clock.pause();
        if (i * 22 < Number(clock.effect!.getTiming().duration)) clock.currentTime = i * 22;
        else clock.finish();
      }
      await new Promise(requestAnimationFrame);
      await painted();
      const panes = [...strip.querySelectorAll<HTMLElement>(':scope > [data-node-id]')];
      const cells = [...document.querySelectorAll<HTMLElement>('[data-pane-caption-id], [data-pane-caption-fill]')];
      const surface = opened ? strip.querySelector<HTMLElement>(`:scope > [data-node-id="${opened}"] > .pane-entry-surface`) : null;
      frames.push({
        ids: panes.map(pane => pane.dataset.nodeId!),
        // In the strip's own coordinates, so its scroll does not move them.
        tracks: panes.map(pane => ({ left: pane.offsetLeft, width: pane.offsetWidth })),
        captions: [...document.querySelectorAll<HTMLElement>('[data-pane-caption-id]')].map(cell => cell.dataset.paneCaptionId!),
        // On a track or a caption cell itself, not inside it.
        trackMotion: [...panes, ...cells].flatMap(el => el.getAnimations()).filter(moves).length,
        restyled: [...panes, ...cells].filter(el => {
          const style = getComputedStyle(el);
          return style.transform !== 'none' || style.clipPath !== 'none' || style.opacity !== '1';
        }).length,
        captionError: Math.max(0, ...panes.flatMap(pane => [
          document.querySelector<HTMLElement>(`[data-pane-caption-id="${pane.dataset.nodeId}"]`),
          document.querySelector<HTMLElement>(`[data-pane-caption-fill="${pane.dataset.nodeId}"]`),
        ].map(caption => (caption ? Math.abs(pane.getBoundingClientRect().left - caption.getBoundingClientRect().left) : Infinity)))),
        scroll: strip.scrollLeft,
        // The strip's own clock, not the 0.01ms CSS transitions reduced motion leaves on it.
        clock: strip.getAnimations().filter(animation => !(animation instanceof CSSTransition)).map(animation => animation.effect?.getTiming().duration),
        wrapper: surface ? { opacity: getComputedStyle(surface.parentElement!).opacity, background: getComputedStyle(surface.parentElement!).backgroundColor } : null,
        content: surface ? { opacity: Number(getComputedStyle(surface).opacity), transform: getComputedStyle(surface).transform, animations: surface.getAnimations().length } : null,
      });
    }
    return frames;
  }, { act, opened });
}

type Frames = Awaited<ReturnType<typeof frames>>;

/** Every frame, from the first, shows the final tracks, with nothing moving, clipping or fading on a track or a caption. */
function expectOneFrame(sampled: Frames, ids: string[]) {
  const last = sampled.at(-1)!;
  expect(last.ids).toEqual(ids);
  for (const frame of sampled) {
    expect(frame.ids, JSON.stringify(sampled[0])).toEqual(ids);
    expect(frame.captions).toEqual(ids);
    expect(frame.tracks).toEqual(last.tracks);
    expect(frame.trackMotion).toBe(0);
    expect(frame.restyled).toBe(0);
    expect(frame.captionError).toBeLessThan(2);
  }
}

const THE_FADE = { owner: 'third', frames: [{ opacity: 0 }, { opacity: 1 }], duration: 120, easing: 'cubic-bezier(0.23, 1, 0.32, 1)' };

for (const id of ['root', 'second']) {
  test(`closing ${id} down to one pane lands in one frame: no fade, no staged expansion`, async ({ page }, info) => {
    await page.setViewportSize({ width: 1480, height: 900 });
    await boot(page, 2);
    await page.locator(`[data-pane-caption-id="${id}"]`).evaluate(el => (el as HTMLElement).click());
    await expect(page.locator(`[data-pane-caption-id="${id}"] .pane-caption`)).toHaveAttribute('data-focused', 'true');
    const survivor = id === 'root' ? 'second' : 'root';
    const sampled = await frames(page, { close: id });
    await info.attach('close-to-one', { body: JSON.stringify(sampled, null, 2), contentType: 'application/json' });
    expectOneFrame(sampled, [survivor]);
    // The survivor fills the strip from that first frame, and the strip never moves.
    const strip = await page.locator('.terminal-dashboard').evaluate(el => el.clientWidth);
    expect(sampled.every(frame => frame.tracks[0].width === strip && frame.scroll === 0 && frame.clock.length === 0)).toBe(true);
    await page.screenshot({ path: info.outputPath('closed.png') });
  });
}

for (const scenario of [
  { count: 3, id: 'third' },
  { count: 4, id: 'fourth' },
  { count: 4, id: 'second' },
]) test(`closing ${scenario.id} among ${scenario.count} panes lands in one frame, with no covering slide`, async ({ page }, info) => {
  await page.setViewportSize({ width: 1480, height: 900 });
  await boot(page, scenario.count);
  await page.locator(`[data-pane-caption-id="${scenario.id}"]`).evaluate(el => (el as HTMLElement).click());
  await expect(page.locator(`[data-pane-caption-id="${scenario.id}"] .pane-caption`)).toHaveAttribute('data-focused', 'true');
  const before = await page.locator('.terminal-dashboard > [data-node-id]').evaluateAll((panes, id) => panes
    .filter(pane => (pane as HTMLElement).dataset.nodeId !== id).map(pane => ({ id: (pane as HTMLElement).dataset.nodeId!, width: (pane as HTMLElement).offsetWidth })), scenario.id);
  const sampled = await frames(page, { closeFocused: true });
  await info.attach('close-among-several', { body: JSON.stringify(sampled, null, 2), contentType: 'application/json' });
  expectOneFrame(sampled, before.map(pane => pane.id));
  // Three panes left keep their 800px; two left are halves of the strip, from that first frame.
  const strip = await page.locator('.terminal-dashboard').evaluate(el => el.clientWidth);
  expect(sampled[0].tracks.map(track => track.width)).toEqual(before.map(pane => (before.length === 2 ? strip / 2 : pane.width)));
  // The reveal of the pane that takes focus is a jump.
  expect(sampled.every(frame => frame.scroll === sampled[0].scroll && frame.clock.length === 0)).toBe(true);
  await page.screenshot({ path: info.outputPath('closed.png') });
});

for (const reduced of [false, true]) {
  test(`opening a pane lands every track and caption in the first frame; ${reduced ? 'under reduced motion its content is there too, with no fade, and the strip jumps to it' : 'only its content fades in, and the strip scrolls to it'}`, async ({ page }, info) => {
    if (reduced) await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 1480, height: 900 });
    const fades = await recordAnimations(page, 'pane-entry-surface');
    await boot(page, 2);
    const sampled = await frames(page, { open: 'third' }, 'third');
    await info.attach('open', { body: JSON.stringify(sampled, null, 2), contentType: 'application/json' });
    expectOneFrame(sampled, ['root', 'second', 'third']);
    // The new pane's wrapper is opaque from the first frame; what it holds goes from 0 to 1 over 120ms, in place.
    // Reduced motion is no motion: nothing fades.
    expect(await fades()).toEqual(reduced ? [] : [THE_FADE]);
    for (const frame of sampled) {
      expect(frame.wrapper!.opacity).toBe('1');
      expect(frame.wrapper!.background).not.toBe('rgba(0, 0, 0, 0)');
      expect(frame.content!.transform).toBe('none');
    }
    expect(sampled.at(-1)!.content).toMatchObject({ opacity: 1, animations: 0 });
    const opacities = sampled.map(frame => frame.content!.opacity);
    expect(opacities.every((opacity, i) => i === 0 || opacity >= opacities[i - 1])).toBe(true);
    // Three 800px panes overflow the strip: the new one is scrolled to, over 220ms unless motion is reduced.
    const scrolls = sampled.map(frame => frame.scroll);
    expect(scrolls.at(-1)).toBeGreaterThan(100);
    expect(scrolls.every((scroll, i) => i === 0 || scroll >= scrolls[i - 1] - 0.5)).toBe(true);
    if (reduced) {
      expect(new Set(scrolls).size).toBe(1);
      expect(sampled.every(frame => frame.clock.length === 0)).toBe(true);
    } else {
      expect(sampled[0].clock).toEqual([220]);
      expect(scrolls.filter(scroll => scroll > 20 && scroll < scrolls.at(-1)! - 20).length).toBeGreaterThan(1);
      expect(sampled.at(-1)!.clock).toEqual([]);
    }
    await page.screenshot({ path: info.outputPath('opened.png') });
  });
}

for (const count of [1, 2]) test(`long transcript ${count}->${count + 1} layout measurement and scrolled caption alignment`, async ({ page }, info) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await boot(page, count);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
  const results = [];
  for (let repeat = 0; repeat < 3; repeat++) {
    for (const action of ['open', 'close'] as const) {
      await page.locator('.terminal-dashboard > [data-node-id="root"] .term-scrollbar').first().evaluate(async el => {
        el.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -100 }));
        el.scrollTop = 0;
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
      });
      const before = await metrics();
      if (process.env.PANE_CPU_PROFILE === '1') {
        await cdp.send('Profiler.enable');
        await cdp.send('Profiler.start');
      }
      const sampled = await sample(page, action, count);
      if (process.env.PANE_CPU_PROFILE === '1') {
        const { profile } = await cdp.send('Profiler.stop');
        writeFileSync(info.outputPath(`${action}-${repeat}.cpuprofile`), JSON.stringify(profile));
      }
      expect(sampled.initial).toBeGreaterThan(100);
      const after = await metrics();
      const result = { repeat, action, widthChanges: sampled.changes,
        firstFrameMs: sampled.frames[0].time,
        maxFrameMs: Math.max(...sampled.frames.map(f => f.delta)),
        framesOver33: sampled.frames.filter(f => f.delta > 33.4).length,
        layoutCount: after.LayoutCount - before.LayoutCount,
        layoutMs: (after.LayoutDuration - before.LayoutDuration) * 1000,
        maxCaptionError: Math.max(...sampled.frames.map(f => f.error)), frames: sampled.frames };
      results.push(result);
      if (process.env.PANE_MOTION_BASELINE !== '1') {
        expect(result.widthChanges).toBeLessThanOrEqual(1);
        expect(result.maxCaptionError).toBeLessThan(2);
        expect(sampled.frames.every(f => f.scale.every(scale => Math.abs(scale - 1) < .001))).toBe(true);
      }
    }
  }
  await info.attach('motion-metrics', { body: JSON.stringify(results, null, 2), contentType: 'application/json' });
  writeFileSync(info.outputPath('metrics.json'), JSON.stringify(results, null, 2));
  console.log('PANE_METRICS', JSON.stringify(results.map(({ frames: _frames, ...metrics }) => metrics)));
  await page.screenshot({ path: info.outputPath('desktop.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(350);
  await expect(page.locator('.terminal-dashboard')).toBeVisible();
  expect(errors).toEqual([]);
  await page.screenshot({ path: info.outputPath('mobile.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

for (const native of [true, false]) test(`scrolled middle close reveals its predecessor and retains vertical reading position (${native ? 'native' : 'fallback'})`, async ({ page }) => {
  if (!native) await page.addInitScript(() => Object.defineProperty(window, 'ScrollTimeline', { value: undefined }));
  await boot(page, 4);
  const result = await page.evaluate(async () => {
    const strip = document.querySelector<HTMLElement>('.terminal-dashboard')!;
    const caption = document.querySelector<HTMLElement>('[data-pane-caption-id="second"]')!;
    caption.click();
    await new Promise(requestAnimationFrame);
    strip.scrollLeft = 550;
    const scroller = strip.querySelector<HTMLElement>('[data-node-id="root"] .term-scrollbar')!;
    scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: -100 }));
    scroller.scrollTop = 100;
    await new Promise(requestAnimationFrame);
    const before = { left: strip.scrollLeft, top: scroller.scrollTop };
    (document.activeElement as HTMLElement)?.blur();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'w', [/Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey']: true, bubbles: true, cancelable: true }));
    const frames = [];
    for (let i = 0; i < 24; i++) {
      await new Promise(requestAnimationFrame);
      const panes = [...strip.querySelectorAll<HTMLElement>(':scope > [data-node-id]')];
      const painted = panes.map(pane => pane.getBoundingClientRect());
      frames.push({ left: strip.scrollLeft, top: scroller.scrollTop, panes: panes.length,
        overlap: painted.some((rect, i) => i > 0 && painted[i - 1].right > rect.left + 1),
        error: Math.max(...panes.map(pane => Math.abs(pane.getBoundingClientRect().left
          - document.querySelector(`[data-pane-caption-id="${pane.dataset.nodeId}"]`)!.getBoundingClientRect().left))),
      });
    }
    return { before, frames };
  });
  expect(result.before.top).toBeGreaterThan(0);
  expect(result.frames.every(f => !f.overlap && f.error < 2 && Math.abs(f.top - result.before.top) < 2), JSON.stringify(result)).toBe(true);
  // The closed pane is gone and its predecessor shown in the first frame: the strip jumps there and stays.
  expect(result.frames[0].panes).toBe(3);
  expect(result.frames[0].left).toBeLessThan(result.before.left);
  expect(result.frames.every(f => f.left === result.frames[0].left), JSON.stringify(result)).toBe(true);
  await page.getByRole('complementary').getByText('second conversation', { exact: true }).first().click();
  await expect(page.locator('.terminal-dashboard > [data-node-id]')).toHaveCount(4);
  await page.waitForTimeout(260);
  await expect(page.locator('.terminal-dashboard > [data-node-id]')).toHaveCount(4);
});

test('closing the last of 4 panes shows its neighbour in the first frame', async ({ page }, info) => {
  await boot(page, 4);
  await page.locator('[data-pane-caption-id="fourth"]').evaluate(el => (el as HTMLElement).click());
  await expect(page.locator('[data-pane-caption-id="fourth"] .pane-caption')).toHaveAttribute('data-focused', 'true');
  const before = await page.locator('.terminal-dashboard').evaluate(async strip => {
    strip.scrollLeft = strip.scrollWidth - strip.clientWidth;
    await new Promise(requestAnimationFrame);
    return strip.scrollLeft;
  });
  const sampled = await frames(page, { closeFocused: true });
  await info.attach('close-last', { body: JSON.stringify(sampled, null, 2), contentType: 'application/json' });
  expectOneFrame(sampled, ['root', 'second', 'third']);
  expect(sampled[0].scroll).toBeLessThan(before - 10);
  expect(sampled.every(frame => frame.scroll === sampled[0].scroll && frame.clock.length === 0)).toBe(true);
});

for (const mode of ['fixed', 'half', 'adaptive']) test(`${mode} sizing, immediate manual resize and custom width preservation`, async ({ page }) => {
  await boot(page, 2, mode);
  const panes = page.locator('.terminal-dashboard > [data-node-id]');
  // Fixed panes take the 800px default; half (and adaptive with two panes) split the strip.
  const available = () => page.locator('.terminal-dashboard').evaluate(el => el.clientWidth);
  const gap = await page.locator('.terminal-dashboard').evaluate(el => parseFloat(getComputedStyle(el).columnGap) || 0);
  const half = (await available() - gap) / 2;
  await expect.poll(() => panes.first().evaluate(el => el.getBoundingClientRect().width)).toBe(mode === 'fixed' ? 800 : half);
  const handle = panes.first().getByTitle('Drag to resize · Double-click to reset');
  const box = (await handle.boundingBox())!;
  const before = await panes.first().evaluate(el => el.getBoundingClientRect().width);
  // A width set by hand is a whole number of pixels.
  const resized = Math.round(before - 80);
  await page.mouse.move(box.x + 4, box.y + 180);
  await page.mouse.down();
  await page.mouse.move(box.x - 76, box.y + 180, { steps: 4 });
  await expect.poll(() => panes.first().evaluate(el => el.getBoundingClientRect().width)).toBe(resized);
  expect(await panes.first().evaluate(el => el.getAnimations().length)).toBe(0);
  await page.mouse.up();
  await page.getByRole('complementary').getByText('third conversation', { exact: true }).first().click();
  await expect(panes).toHaveCount(3);
  await expect.poll(() => panes.first().evaluate(el => el.getBoundingClientRect().width)).toBe(resized);
  await expect.poll(() => panes.last().evaluate(el => el.getBoundingClientRect().width)).toBe(mode === 'half' ? half : 800);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => {
    const strip = await available();
    const width = await panes.last().evaluate(el => el.getBoundingClientRect().width);
    // Phones show every pane at full width, whatever the sizing mode.
    return width - strip;
  }).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
