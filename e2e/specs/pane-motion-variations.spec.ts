import { expect, test, type Page } from '@playwright/test';
import { installMockApi } from '../fixtures/mockApi';

// Opening or closing a pane lands the layout in one frame (owner, 2026-12-08): the new pane's
// content fades in over 120ms while the strip scrolls to it over 220ms, and a closed pane is gone
// in the frame that closes it.

async function boot(page: Page) {
  await installMockApi(page, { custom: async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/agent-runs') { await route.fulfill({json:{runs:[]}}); return true; }
    if (path === '/api/agent-runs/subscribe') { await route.fulfill({contentType:'text/event-stream',body:': keepalive\n\n'}); return true; }
    return false;
  } });
  await page.addInitScript(() => {
    localStorage.clear(); sessionStorage.clear();
    const ids = ['root', 'second', 'third'];
    const paragraph = 'A quiet workspace preserves the reading position and the shape of every paragraph. Closing a branch should retire the conversation as one object, without squeezing words into a narrower column.';
    const nodes = Object.fromEntries(ids.map(id => [id, {
      nodeId:id, kind:'chat', chatId:null, projectId:'motion-ws', title:`${id} conversation`, status:'idle', followUps:[],
      messages:[
        {id:`${id}-q`,role:'user',text:'Compare the pane motion and keep my reading position.',toolCalls:[],createdAt:1},
        {id:`${id}-a`,role:'assistant',text:'',toolCalls:[],createdAt:2,blocks:[{id:`${id}-block`,kind:'answer',rawText:`### Reading without interruption\n\n${paragraph}\n\n\`\`\`typescript\nconst surface = { width: 800, freeze: true };\nconst layout = surface.width;\n\`\`\`\n\n${Array(12).fill(paragraph).join('\n\n')}`} ]},
      ],
    }]));
    localStorage.setItem('michi:migrated','1');
    localStorage.setItem('michi:v1:state',JSON.stringify({version:6,activeProjectId:'motion-ws',nodes,projects:[{
      id:'motion-ws',name:'Pane motion review',chatIds:ids,edges:ids.slice(1).map(target => ({source:'root',target,kind:'branch'})),
      trees:[{id:'tree',rootNodeId:'root',name:'root conversation',createdAt:1,lastActiveAt:1}],activeTreeId:'tree',contexts:[],createdAt:1,
    }]}));
    localStorage.setItem('michi:v1:prefs',JSON.stringify({paneWidthMode:'adaptive',defaultPaneWidth:800,singlePaneContentWidth:480}));
    sessionStorage.setItem('michi:panes:open',JSON.stringify({'motion-ws::tree':['root','second']}));
    sessionStorage.setItem('michi:panes:focus',JSON.stringify({'motion-ws::tree':'root'}));
  });
  await page.goto('/');
  await page.getByText('root conversation',{exact:true}).first().click();
  await expect(page.locator('.terminal-dashboard > [data-node-id]')).toHaveCount(2);
}

async function settled(page: Page, count: number) {
  await expect(page.locator('.terminal-dashboard > [data-node-id]')).toHaveCount(count);
  await expect.poll(() => page.locator('.terminal-dashboard > [data-node-id], .pane-entry-surface, [data-pane-caption-id]')
    .evaluateAll(elements => elements.flatMap(el => el.getAnimations())
      .filter(animation => animation.effect?.getKeyframes().some(frame => 'transform' in frame || 'clipPath' in frame || 'opacity' in frame)).length)).toBe(0);
}

test.use({viewport:{width:1480,height:1000}});

test('opening scrolls to the new pane as its content fades in; closing takes a pane out in one frame',async ({page},info) => {
  const errors: string[] = [];
  page.on('pageerror',error => errors.push(error.message));
  await boot(page);
  const openFrames = await page.getByRole('complementary').getByText('third conversation',{exact:true}).first().evaluate(async element => {
    const strip = document.querySelector<HTMLElement>('.terminal-dashboard')!;
    (element as HTMLElement).click();
    await new Promise(requestAnimationFrame);
    const slot = strip.querySelector<HTMLElement>(':scope > [data-node-id="third"]')!;
    const surface = slot.querySelector<HTMLElement>('.pane-entry-surface')!;
    const entrances = surface.getAnimations().map(animation => ({
      duration: animation.effect?.getTiming().duration,
      easing: animation.effect?.getTiming().easing,
      frames: animation.effect!.getKeyframes().map(frame => ({ opacity: Number(frame.opacity), transform: frame.transform ?? null, filter: frame.filter ?? null })),
    }));
    const trackMotion = [...strip.querySelectorAll(':scope > [data-node-id]'), ...document.querySelectorAll('[data-pane-caption-id], [data-pane-caption-fill]')]
      .flatMap(el => el.getAnimations()).filter(animation => animation.effect?.getKeyframes().some(frame => 'transform' in frame || 'clipPath' in frame || 'opacity' in frame)).length;
    // The strip's own clock: the scroll that brings the new pane into view.
    const clock = strip.getAnimations()[0];
    const frames = [];
    for (let i=0;i<32;i++) {
      await new Promise(requestAnimationFrame);
      const rect = slot.getBoundingClientRect();
      const viewport = strip.getBoundingClientRect();
      frames.push({ scroll: strip.scrollLeft, w: rect.width, left: slot.offsetLeft,
        visible: Math.max(0, Math.min(rect.right, viewport.right) - Math.max(rect.left, viewport.left)),
        progress: clock?.effect?.getComputedTiming().progress ?? null,
        transform: getComputedStyle(surface).transform });
    }
    return { entrances, trackMotion, clock: clock?.effect?.getTiming().duration ?? null, frames };
  });
  expect(openFrames.entrances).toEqual([{ duration: 120, easing: 'cubic-bezier(0.23, 1, 0.32, 1)', frames: [
    { opacity: 0, transform: null, filter: null },
    { opacity: 1, transform: null, filter: null },
  ] }]);
  expect(openFrames.trackMotion).toBe(0);
  expect(openFrames.clock).toBe(220);
  const lastOpen = openFrames.frames.at(-1)!;
  expect(openFrames.frames.some(frame => frame.progress !== null && frame.progress > 0 && frame.progress < 1
    && frame.scroll > 20 && frame.visible > 0 && frame.visible < lastOpen.visible - 10)).toBe(true);
  // The track is at its final width and place from the first frame; only the strip's scroll brings it in.
  expect(openFrames.frames.every(frame => frame.w === lastOpen.w && frame.left === lastOpen.left && frame.transform === 'none')).toBe(true);
  await settled(page,3);

  for (const id of ['third','second']) {
    await page.locator(`[data-pane-caption-id="${id}"]`).click();
    await expect(page.locator(`[data-pane-caption-id="${id}"] .pane-caption`)).toHaveAttribute('data-focused', 'true');
    const captured = await page.evaluate(async id => {
      const strip = document.querySelector<HTMLElement>('.terminal-dashboard')!;
      const slot = strip.querySelector<HTMLElement>(`:scope > [data-node-id="${id}"]`)!;
      (document.activeElement as HTMLElement)?.blur();
      window.dispatchEvent(new KeyboardEvent('keydown',{key:'w',[/Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey']: true,bubbles:true,cancelable:true}));
      const frames = [];
      for (let i=0;i<12;i++) {
        await new Promise(requestAnimationFrame);
        const panes = [...strip.querySelectorAll<HTMLElement>(':scope > [data-node-id]')];
        const cells = [...document.querySelectorAll<HTMLElement>('[data-pane-caption-id], [data-pane-caption-fill]')];
        frames.push({ connected: slot.isConnected, panes: panes.length,
          caption: !!document.querySelector(`[data-pane-caption-id="${id}"]`),
          motion: [...panes, ...cells].flatMap(el => el.getAnimations())
            .filter(animation => animation.effect?.getKeyframes().some(frame => 'transform' in frame || 'clipPath' in frame || 'opacity' in frame)).length,
          body:getComputedStyle(strip).gridTemplateColumns.split(' ').map(parseFloat),
          captions:getComputedStyle(document.querySelector('[data-pane-captions]')!).gridTemplateColumns.split(' ').map(parseFloat),
          error: Math.max(...panes.map(pane =>
            Math.abs(pane.getBoundingClientRect().left - document.querySelector(`[data-pane-caption-id="${pane.dataset.nodeId}"]`)!.getBoundingClientRect().left))),
        });
      }
      return {frames,strip:strip.clientWidth};
    },id);
    await info.attach(`${id}-close-frames`,{body:JSON.stringify(captured,null,2),contentType:'application/json'});
    const left = id === 'third' ? 2 : 1;
    for (const frame of captured.frames) {
      // Gone from the strip and the top bar in the first frame, with nothing left to move, clip or fade.
      expect(frame.connected).toBe(false);
      expect(frame.caption).toBe(false);
      expect(frame.panes).toBe(left);
      expect(frame.motion).toBe(0);
      expect(frame.error).toBeLessThan(2);
      expect(frame.body).toEqual(captured.frames.at(-1)!.body);
      expect(frame.body.length).toBe(frame.captions.length);
      expect(frame.body.every((width,i) => Math.abs(width-frame.captions[i])<2)).toBe(true);
    }
    // Down to one, the survivor fills the strip at once: no staged fade, then expansion.
    if (left === 1) expect(captured.frames[0].body).toEqual([captured.strip]);
    await settled(page,left);
  }

  await page.getByRole('complementary').getByText('second conversation',{exact:true}).first().click();
  await settled(page,2);
  await page.screenshot({path:info.outputPath('panes.png')});
  expect(errors).toEqual([]);
});

test('closing supports reopen, the last pane, reduced motion and narrow windows',async ({page}) => {
  await boot(page);
  await page.locator('[data-pane-caption-id="second"]').click();
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown',{key:'w',[/Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey']: true,bubbles:true,cancelable:true})));
  await page.getByRole('complementary').getByText('second conversation',{exact:true}).first().click();
  await settled(page,2);
  await page.waitForTimeout(400);
  await expect(page.locator('.terminal-dashboard > [data-node-id]')).toHaveCount(2);
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.setViewportSize({width:390,height:844});
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown',{key:'w',[/Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey']: true,bubbles:true,cancelable:true})));
  await settled(page,1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  // A phone is never left without a pane: closing the last one opens the tree's root (usePhonePaneLifecycle).
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown',{key:'w',[/Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey']: true,bubbles:true,cancelable:true})));
  await settled(page,1);
  await expect(page.locator('.terminal-dashboard > [data-node-id="root"]')).toHaveCount(1);
  // On a desktop the last pane closes too.
  await page.setViewportSize({width:1480,height:1000});
  await settled(page,1);
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown',{key:'w',[/Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey']: true,bubbles:true,cancelable:true})));
  await expect(page.locator('.terminal-dashboard')).toHaveCount(0);
});
