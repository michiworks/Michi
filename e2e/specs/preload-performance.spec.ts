import { test, expect, type Page, type Route } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { installMockApi } from '../fixtures/mockApi';

/**
 * What the sidebar preload (useSidebarPreload) buys and costs, with it on and
 * off (Save-Data turns it off), over a simulated link:
 *
 *   MICHI_PRELOAD_PERF=1 E2E_PRODUCTION=1 E2E_PORT=4530 \
 *     npx playwright test --config e2e/playwright.config.ts e2e/specs/preload-performance.spec.ts --workers=1
 *
 * Only tree message reads cross the link (one shared pipe: rtt, then bytes at
 * its bandwidth, one response at a time); the rest of the mock API answers at
 * once. Profiles: `local` (short threads, read whole on open) and `tunnel`
 * (a remote-like 200 ms / 1.5 MB/s link, threads long enough to open on their
 * first page). Results go to e2e/.perf/preload-*.json and the test output.
 */

test.skip(process.env.MICHI_PRELOAD_PERF !== '1', 'Set MICHI_PRELOAD_PERF=1 to run the preload performance suite.');
test.describe.configure({ mode: 'serial' });
test.setTimeout(600_000);

const REPLICATES = Number(process.env.MICHI_PERF_REPLICATES ?? 3);
const OUT_DIR = process.env.MICHI_PERF_OUT ?? path.join(process.cwd(), 'e2e', '.perf');
const LABEL = process.env.MICHI_PERF_LABEL ?? 'preload';

interface Profile { name: string; rttMs: number; bytesPerMs: number; messages: number; idleMs: number }
const PROFILES: Profile[] = [
  { name: 'local', rttMs: 2, bytesPerMs: 200_000, messages: 40, idleMs: 5_000 },
  { name: 'tunnel', rttMs: 200, bytesPerMs: 1_500, messages: 320, idleMs: 12_000 },
];
const WORKSPACES = 3;
const THREADS = 4;
// One click 2 s after load, at the end of the preload's queue (over the tunnel
// the preload is still reading then); three once it is done; then one reopen,
// which reads nothing in either mode: the floor, render alone.
const DURING_TARGET = 'w2t3';
const AFTER_TARGETS = ['w0t2', 'w1t1', 'w2t2'];

const threadIds = Array.from({ length: WORKSPACES }, (_, w) => Array.from({ length: THREADS }, (_, t) => `w${w}t${t}`));
const marker = (id: string) => `Newest answer in ${id}`;

function assistantText(id: string, i: number): string {
  const para = `Paragraph ${i} of ${id}: the answer walks through the change, why it is needed and what it touches, with enough prose to look like a real reply. `;
  return [`### Step ${i}`, para.repeat(6), '```ts', `export const step${i} = (input: number) => input * ${i};`, '```', para.repeat(3)].join('\n\n');
}

function rows(id: string, count: number) {
  return Array.from({ length: count }, (_, i) => {
    const last = i === count - 1;
    const user = i % 2 === 0;
    return {
      id: `${id}-m${i}`, node_id: id, role: user ? 'user' : 'assistant', seq: i, created_at: 1_000 + i,
      content: last ? `${marker(id)}. ${assistantText(id, i)}` : user ? `Question ${i} about ${id}: what should change next?` : assistantText(id, i),
    };
  });
}

function workspaces(messages: number) {
  // Recent, so none folds into Earlier; ws0 on top, then by recency.
  const now = Date.now();
  return threadIds.map((ids, w) => ({
    workspace: { id: `ws${w}`, name: `Workspace ${w}`, created_at: now - 3_600_000 - w * 1_000, active_tree_id: `tree-${ids[0]}` },
    trees: ids.map((id, t) => ({
      id: `tree-${id}`, workspace_id: `ws${w}`, root_node_id: id, name: `Thread ${id}`,
      created_at: now - 3_600_000, last_active_at: now - (w * THREADS + t) * 60_000,
    })),
    nodes: ids.map((id) => ({
      id, tree_id: `tree-${id}`, workspace_id: `ws${w}`, kind: 'chat', title: `Thread ${id}`,
      created_at: 1, message_count: messages, last_assistant_at: 2, status: 'idle',
    })),
    edges: [], messages: [], artifacts: [],
  }));
}

interface Read { tree: string; kind: 'preload' | 'first-page' | 'whole' | 'older' | 'other'; bytes: number; startedAt: number; doneAt: number }

/** One shared link: a response starts after the round trip and once the one before it is through. */
class Link {
  private freeAt = 0;
  readonly reads: Read[] = [];
  constructor(private readonly profile: Profile) {}
  async deliver(read: Omit<Read, 'startedAt' | 'doneAt'>): Promise<void> {
    const startedAt = Date.now();
    const doneAt = Math.max(startedAt + this.profile.rttMs, this.freeAt) + read.bytes / this.profile.bytesPerMs;
    this.freeAt = doneAt;
    this.reads.push({ ...read, startedAt, doneAt });
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, doneAt - startedAt)));
  }
}

function treeHandler(profile: Profile, link: Link) {
  const all = new Map(threadIds.flat().map((id) => [id, rows(id, profile.messages)]));
  return async (route: Route): Promise<boolean> => {
    const url = new URL(route.request().url());
    const match = url.pathname.match(/\/trees\/tree-(w\d+t\d+)\/messages$/);
    if (!match) return false;
    const id = match[1]!;
    const messages = all.get(id)!;
    const limit = url.searchParams.get('limit');
    let body: unknown;
    let kind: Read['kind'];
    if (limit === null) {
      kind = 'whole';
      body = { messages };
    } else {
      const n = Number(limit);
      const beforeSeq = url.searchParams.get('beforeSeq');
      const older = beforeSeq !== null;
      kind = older ? 'older' : n === 6 ? 'preload' : n === 15 ? 'first-page' : 'other';
      const end = older ? messages.findIndex((m) => m.seq === Number(beforeSeq)) : messages.length;
      const page = messages.slice(Math.max(0, end - n), end);
      const more = end - page.length > 0;
      body = { messages: page, pages: [{ nodeId: id, total: messages.length, before: more ? { seq: page[0]!.seq, id: page[0]!.id } : null }] };
    }
    const json = JSON.stringify(body);
    await link.deliver({ tree: id, kind, bytes: Buffer.byteLength(json) });
    await route.fulfill({ status: 200, contentType: 'application/json', body: json });
    return true;
  };
}

async function boot(page: Page, profile: Profile, preload: boolean): Promise<Link> {
  const link = new Link(profile);
  await installMockApi(page, { workspaces: workspaces(profile.messages), custom: treeHandler(profile, link) });
  await page.addInitScript(({ saveData, expanded }) => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({
      onboardingCompletedAt: 1, sidebarCollapsed: false, sidebarView: 'structure',
      sidebarExpanded: { workspaces: expanded, threads: {}, branches: {} },
    }));
    if (saveData) Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } });
    const w = window as unknown as { __longTasks: Array<{ start: number; duration: number }> };
    w.__longTasks = [];
    try {
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) w.__longTasks.push({ start: entry.startTime, duration: entry.duration });
      }).observe({ type: 'longtask', buffered: true });
    } catch { /* not every browser has it */ }
  }, { saveData: !preload, expanded: Object.fromEntries(threadIds.map((_, w) => [`ws${w}`, true])) });
  await page.goto('/');
  await expect(page.locator(`.terminal-sidebar [data-sidebar-row="${DURING_TARGET}"]`)).toBeVisible({ timeout: 30_000 });
  return link;
}

/** Click a sidebar row; ms from the click to its newest message in the DOM. */
async function open(page: Page, id: string): Promise<number> {
  await page.evaluate(({ id, text }) => {
    const w = window as unknown as { __open: { clickAt: number | null; seenAt: number | null } };
    w.__open = { clickAt: null, seenAt: null };
    document.addEventListener('click', () => { w.__open.clickAt ??= performance.now(); }, { capture: true, once: true });
    const seen = () => !!document.querySelector(`.terminal-dashboard [data-node-id="${id}"]`)?.textContent?.includes(text);
    const observer = new MutationObserver(() => {
      if (w.__open.clickAt !== null && seen()) { w.__open.seenAt = performance.now(); observer.disconnect(); }
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  }, { id, text: marker(id) });
  await page.locator(`.terminal-sidebar [data-sidebar-row="${id}"]`).click();
  await page.waitForFunction(() => (window as unknown as { __open: { seenAt: number | null } }).__open.seenAt !== null, undefined, { timeout: 60_000 });
  return page.evaluate(() => {
    const { clickAt, seenAt } = (window as unknown as { __open: { clickAt: number; seenAt: number } }).__open;
    return Math.round(seenAt - clickAt);
  });
}

async function heapMb(page: Page): Promise<number> {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('Performance.enable');
  const { metrics } = await cdp.send('Performance.getMetrics');
  await cdp.detach();
  return Math.round((metrics.find((m) => m.name === 'JSHeapUsedSize')?.value ?? 0) / 1e5) / 10;
}

interface Run {
  profile: string;
  preload: boolean;
  replicate: number;
  openEarlyMs: number;
  openAfterIdleMs: number[];
  reopenMs: number;
  idleReads: number;
  idleKb: number;
  idleLongTaskMs: number;
  idleLongTaskMaxMs: number;
  heapAfterIdleMb: number;
}

const runs: Run[] = [];
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)]! : 0;
};

for (const profile of PROFILES) {
  for (const preload of [false, true]) {
    test(`${profile.name}: preload ${preload ? 'on' : 'off'}`, async ({ browser, baseURL }) => {
      const newPage = () => browser.newPage({ baseURL, viewport: { width: 1440, height: 900 } });
      for (let replicate = 0; replicate < REPLICATES; replicate++) {
        // A click soon after load, at the end of the preload's queue: over the tunnel it shares the link with it.
        const during = await newPage();
        await boot(during, profile, preload);
        await during.waitForTimeout(2_000);
        const openEarlyMs = await open(during, DURING_TARGET);
        await during.close();

        // Idle long enough for the preload to finish, then open threads it read.
        const page = await newPage();
        const link = await boot(page, profile, preload);
        const idleFrom = await page.evaluate(() => performance.now());
        const wallFrom = Date.now();
        await page.waitForTimeout(profile.idleMs);
        const idle = link.reads.filter((read) => read.startedAt >= wallFrom);
        const longTasks = (await page.evaluate(() => (window as unknown as { __longTasks: Array<{ start: number; duration: number }> }).__longTasks))
          .filter((task) => task.start >= idleFrom);
        const heapAfterIdleMb = await heapMb(page);
        const openAfterIdleMs: number[] = [];
        for (const id of AFTER_TARGETS) openAfterIdleMs.push(await open(page, id));
        const reopenMs = await open(page, AFTER_TARGETS[0]!);
        await page.close();

        runs.push({
          profile: profile.name, preload, replicate, openEarlyMs, openAfterIdleMs, reopenMs,
          idleReads: idle.length, idleKb: Math.round(idle.reduce((sum, read) => sum + read.bytes, 0) / 1024),
          idleLongTaskMs: Math.round(longTasks.reduce((sum, task) => sum + task.duration, 0)),
          idleLongTaskMaxMs: Math.round(Math.max(0, ...longTasks.map((task) => task.duration))),
          heapAfterIdleMb,
        });
      }
    });
  }
}

test.afterAll(() => {
  if (runs.length === 0) return;
  const summary = PROFILES.flatMap((profile) => [false, true].map((preload) => {
    const mine = runs.filter((run) => run.profile === profile.name && run.preload === preload);
    return {
      profile: profile.name, preload: preload ? 'on' : 'off', runs: mine.length,
      openAfterIdleMs: median(mine.flatMap((run) => run.openAfterIdleMs)),
      openEarlyMs: median(mine.map((run) => run.openEarlyMs)),
      reopenMs: median(mine.map((run) => run.reopenMs)),
      idleReads: median(mine.map((run) => run.idleReads)),
      idleKb: median(mine.map((run) => run.idleKb)),
      idleLongTaskMs: median(mine.map((run) => run.idleLongTaskMs)),
      idleLongTaskMaxMs: median(mine.map((run) => run.idleLongTaskMaxMs)),
      heapAfterIdleMb: median(mine.map((run) => run.heapAfterIdleMb)),
    };
  }));
  mkdirSync(OUT_DIR, { recursive: true });
  const file = path.join(OUT_DIR, `preload-${LABEL}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  writeFileSync(file, JSON.stringify({ label: LABEL, production: process.env.E2E_PRODUCTION === '1', profiles: PROFILES, summary, runs }, null, 2));
  console.log(`\nPreload performance (medians), ${file}`);
  console.table(summary);
});
