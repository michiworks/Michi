// Measure pointerdown to a target message entering the viewport.
export async function measureUI(browser, { url, restart, cases: { big, control, small }, opens, delayMs }) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1 }));
    window.__longTasks = [];
    new PerformanceObserver((list) => { for (const e of list.getEntries()) window.__longTasks.push([e.startTime, e.duration]); })
      .observe({ type: 'longtask', buffered: true });
    // Exact input time: the row's pointerdown, captured before any handler.
    document.addEventListener('pointerdown', () => { window.__t0 = performance.now(); }, true);
  });
  const page = await context.newPage();
  const reads = [];
  page.on('requestfinished', async (req) => {
    const m = req.url().match(/\/trees\/([^/?]+)\/messages(\?.*)?$/);
    if (!m) return;
    const sizes = await req.sizes().catch(() => null);
    const timing = req.timing();
    reads.push({ tree: decodeURIComponent(m[1]), query: m[2] ?? '', bytes: sizes?.responseBodySize ?? null, at: Date.now(), ttfbMs: timing.responseStart, totalMs: timing.responseEnd });
  });
  const consoleLines = [];
  page.on('console', (msg) => { const t = msg.text(); if (/eager-load|message_load_slow/.test(t)) consoleLines.push(t.slice(0, 300)); });

  const sidebar = () => page.locator('.terminal-sidebar');
  async function ensureFolder(folder, title) {
    const row = sidebar().getByText(title, { exact: true }).first();
    if (await row.isVisible().catch(() => false)) return row;
    // The folder may be open with the row scrolled away, or closed: toggle at most twice.
    for (let i = 0; i < 2; i++) {
      await sidebar().getByText(folder, { exact: true }).first().click();
      if (await row.waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false)) return row;
    }
    throw new Error(`no sidebar row ${title}`);
  }

  /** Click `title` and time pointerdown → one of `ids` laid out in the viewport. */
  async function timedOpen(target, ids) {
    const row = await ensureFolder(target.folder, target.title);
    const readsBefore = reads.length;
    await page.evaluate(() => { window.__t0 = undefined; window.__longTasks.length = 0; });
    const watch = page.evaluate((ids) => new Promise((resolve) => {
      const set = new Set(ids);
      const started = performance.now();
      const tick = () => {
        if (window.__t0 !== undefined) {
          for (const el of document.querySelectorAll('.terminal-message-frame[data-msg-id]')) {
            if (!set.has(el.getAttribute('data-msg-id')) || !el.checkVisibility()) continue;
            const r = el.getBoundingClientRect();
            if (r.height > 0 && r.top < innerHeight && r.bottom > 0) { resolve({ ms: performance.now() - window.__t0 }); return; }
          }
        }
        if (performance.now() - started > 30000) { resolve({ ms: null, timeout: true }); return; }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }), ids);
    const [seen] = await Promise.all([watch, row.click()]);
    await page.waitForTimeout(400); // let a duplicate read show up
    const lt = await page.evaluate(() => window.__longTasks.map(([, d]) => d));
    const mine = reads.slice(readsBefore);
    return { ms: seen.ms, timeout: !!seen.timeout, longTaskMs: Math.round(lt.reduce((a, b) => a + b, 0)), longTaskMax: Math.round(Math.max(0, ...lt)),
      reads: mine.length, bytes: mine.reduce((a, r) => a + (r.bytes ?? 0), 0), readDetail: mine.map((r) => ({ tree: r.tree.slice(-4), q: r.query.slice(0, 60), bytes: r.bytes, totalMs: Math.round(r.totalMs) })) };
  }

  async function switchAway() {
    const row = await ensureFolder(small.folder, small.title);
    await row.click();
    await page.waitForTimeout(1200);
  }

  const result = { first: null, switchBig: [], switchControl: [], reload: null, console: consoleLines };
  await page.goto(url);
  await sidebar().getByText(big.folder, { exact: true }).first().waitFor({ timeout: 30000 });
  result.first = await timedOpen(big, big.messageIds);
  for (let i = 0; i < opens; i++) {
    await switchAway();
    result.switchBig.push(await timedOpen(big, big.messageIds));
  }
  for (let i = 0; i < opens; i++) {
    await switchAway();
    result.switchControl.push(await timedOpen(control, control.messageIds));
  }
  // Leave the big thread active, let persistence flush, reload, open it again.
  await timedOpen(big, big.messageIds);
  await page.waitForTimeout(2500);
  // A fresh backend process (same data), as after an app restart: the boot read is cold.
  await restart();
  // Slow boot read: hold each big-tree read past the eager budget (DELAY_MS), as a cold disk,
  // a busy machine or a tunnel would, to see whether opening the thread reads it again.
  if (delayMs > 0) await page.route(`**/trees/${encodeURIComponent(big.tree)}/messages**`, async (route) => {
    await new Promise((r) => setTimeout(r, delayMs));
    await route.continue();
  });
  const readsBeforeReload = reads.length;
  const navStart = Date.now();
  await page.reload();
  await sidebar().getByText(big.folder, { exact: true }).first().waitFor({ timeout: 30000 });
  const shellMs = Date.now() - navStart;
  await page.waitForTimeout(1500); // the boot read of the active tree lands or passes its budget
  const readsBeforeClick = reads.length;
  const open = await timedOpen(big, big.messageIds);
  const bootReads = reads.slice(readsBeforeReload).filter((r) => r.tree === big.tree);
  const bigBeforeClick = reads.slice(readsBeforeReload, readsBeforeClick).filter((r) => r.tree === big.tree).length;
  result.reload = { shellMs, open, bigBeforeClick, bigReadsSinceReload: bootReads.length, bigBytesSinceReload: bootReads.reduce((a, r) => a + (r.bytes ?? 0), 0),
    detail: bootReads.map((r) => ({ q: r.query.slice(0, 60), bytes: r.bytes, totalMs: Math.round(r.totalMs) })) };
  return result;
}
