import { writeFileSync } from 'node:fs';

export async function profileOpen(browser, { url, cases: { big, small }, prefix }) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1 })));
  await page.goto(url);
  const sb = page.locator('.terminal-sidebar');
  async function caseRow(item) {
    const row = sb.getByText(item.title, { exact: true }).first();
    if (!await row.isVisible()) await sb.getByText(item.folder, { exact: true }).first().click();
    await row.waitFor();
    return row;
  }
  await sb.getByText(big.folder, { exact: true }).first().waitFor();
  const bigRow = await caseRow(big);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.setSamplingInterval', { interval: 200 });

  async function profiled(label) {
    await cdp.send('Profiler.start');
    await bigRow.click();
    await page.waitForTimeout(2500);
    const { profile } = await cdp.send('Profiler.stop');
    writeFileSync(`${prefix}-${label}.cpuprofile`, JSON.stringify(profile));
    const byId = new Map(profile.nodes.map((n) => [n.id, n]));
    const self = new Map();
    const dt = profile.timeDeltas;
    profile.samples.forEach((id, i) => {
      const n = byId.get(id); const f = n.callFrame;
      const key = `${f.functionName || '(anon)'} ${f.url.split('/').pop()}:${f.lineNumber}`;
      self.set(key, (self.get(key) ?? 0) + (dt[i] ?? 0) / 1000);
    });
    const idle = [...self].filter(([k]) => /^\((idle|program|garbage collector)\)/.test(k));
    const busy = [...self].filter(([k]) => !/^\((idle|program)\)/.test(k)).reduce((a, [, v]) => a + v, 0);
    const top = [...self].filter(([k]) => !/^\((idle|program)\)/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, 25);
    console.log(`--- ${label}: busy ${busy.toFixed(0)} ms`, idle.map(([k, v]) => `${k.split(' ')[0]} ${v.toFixed(0)}`).join(', '));
    for (const [k, v] of top) console.log(`${v.toFixed(1).padStart(7)} ms ${(v / busy * 100).toFixed(1).padStart(5)}%  ${k}`);
  }
  await profiled('first');
  for (let i = 0; i < 2; i++) { await (await caseRow(small)).click(); await page.waitForTimeout(1200); }
  await profiled('cached');
}

export async function explore(browser, url, screenshot) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript(() => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1 })));
  const reads = [];
  page.on('response', async (r) => { if (/\/trees\/[^/]+\/messages/.test(r.url())) reads.push(`${r.status()} ${r.url().replace(/^.*\/api/, '')} ${(await r.body().catch(() => Buffer.alloc(0))).length}`); });
  await page.goto(url);
  await page.waitForTimeout(6000);
  await page.screenshot({ path: screenshot });
  console.log(JSON.stringify({
    sidebar: (await page.locator('.terminal-sidebar').innerText().catch(() => '')).slice(0, 1500),
    frames: await page.locator('.terminal-message-frame').count(),
    storage: await page.evaluate(() => Object.keys(localStorage)),
    reads,
  }, null, 1));
}
