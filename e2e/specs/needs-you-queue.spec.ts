import { expectDecisionSize } from '../fixtures/decisionSize';
import { expect, test, type Page } from '@playwright/test';
import { installMockApi, sseBody, type SseEvent } from '../fixtures/mockApi';
import { approvalArmed } from '../fixtures/approvalArm';

/**
 * UX-AT-07: what waits on the user is one queue in the notice corner, the
 * longest wait first, questions and tool approvals together, each with how
 * long it has waited. An approval the corner shows raises no toast of its
 * own. Opening an item from the corner moves no other wait ahead of it.
 * An approval at the head shows what it runs, and is answered in place.
 */
const NOW = Date.UTC(2026, 10, 26, 9, 0, 0);
const MINUTE = 60_000;
const workspaceId = 'queue-ws';

interface Waiting { id: string; title: string; waited: number; event: string; data: object }

const conversations: readonly Waiting[] = [
  { id: 'report', title: 'Weekly report', waited: 130 * MINUTE, event: 'user_input_request', data: { requestId: 1, questions: [{ question: 'Send it now?', options: [], multiSelect: false }] } },
  { id: 'bug', title: 'Bug triage', waited: 40 * MINUTE, event: 'user_input_request', data: { requestId: 2, questions: [{ question: 'Which bug first?', options: [], multiSelect: false }] } },
  { id: 'push', title: 'Push dev', waited: 8 * MINUTE, event: 'permission_request', data: { requestId: 3, title: 'git push origin dev', options: [
    { optionId: 'deny', name: 'Deny', kind: 'reject_once' }, { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
  ] } },
];
/** A fourth conversation that finishes meanwhile: its toast is the sign the attention policy has spoken. */
const finished = { id: 'notes', title: 'Release notes' };

/** Home, with each conversation's stream replaying its wait, and `finished`'s turn ending. Returns the page errors. */
async function boot(page: Page, waiting: readonly Waiting[], answered: string[] = [], viewport = { width: 1440, height: 900 }): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const streaming = [...waiting, finished];
  await page.clock.install({ time: NOW });
  await page.setViewportSize(viewport);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => {
    localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1 }));
    localStorage.setItem('michi:migrated', '1');
  });
  await installMockApi(page, {
    workspaces: [{
      workspace: { id: workspaceId, name: 'Waiting work', active_tree_id: `tree-${waiting[0].id}`, created_at: 1 },
      trees: streaming.map(({ id, title }) => ({ id: `tree-${id}`, workspace_id: workspaceId, root_node_id: id, name: title, created_at: 1, last_active_at: 1 })),
      nodes: streaming.map(({ id, title }) => ({
        id, kind: 'chat', workspace_id: workspaceId, tree_id: `tree-${id}`, acp_session_id: id, runtime_id: 'mock',
        title, status: 'streaming', created_at: 1, last_applied_turn_id: `turn-${id}`, last_applied_seq: 4,
      })),
      edges: [],
      messages: streaming.flatMap(({ id }) => [
        { id: `u-${id}`, node_id: id, role: 'user', content: 'Go on', seq: 0, created_at: 1 },
        { id: `a-${id}`, node_id: id, role: 'assistant', content: id === finished.id ? '**Release notes are ready.**\nAll changes are listed.' : 'Working on it.', seq: 1, created_at: 2 },
      ]),
      artifacts: [],
    }],
    custom: async (route) => {
      const path = new URL(route.request().url()).pathname.replace(/^.*\/api/, '');
      const response = /^\/chats\/([^/]+)\/permission-response$/.exec(path);
      if (response && route.request().method() === 'POST') {
        answered.push(`${response[1]}:${(route.request().postDataJSON() as { optionId: string }).optionId}`);
        await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
        return true;
      }
      const ended = [finished.id, ...answered.map((answer) => answer.split(':')[0])].find((id) => path === `/chats/${id}/stream`);
      if (ended) {
        const done = { event: 'done', data: { stopReason: 'end_turn', turnId: `turn-${ended}`, seq: 5, assistantId: `a-${ended}`, observedAt: NOW } } as unknown as SseEvent;
        await route.fulfill({ status: 200, contentType: 'text/event-stream', body: sseBody([done]) });
        return true;
      }
      const conversation = waiting.find(({ id }) => path === `/chats/${id}/stream`);
      if (!conversation) return false;
      // The hub's recovery frame: the request as it was first sent, with when it was observed.
      const frame = { event: conversation.event, data: {
        ...conversation.data, turnId: `turn-${conversation.id}`, seq: 5, assistantId: `a-${conversation.id}`, observedAt: NOW - conversation.waited,
      } } as unknown as SseEvent;
      await route.fulfill({ status: 200, contentType: 'text/event-stream', body: sseBody([frame]) });
      return true;
    },
  });
  await page.goto('/');
  await expect(page.locator('.home-page')).toBeVisible();
  return errors;
}

/**
 * Whether the focused control shows its focus ring, and the boxes around it that clip some
 * of it: none, or the ring is thinner than ST-07 allows. Read once its card has slid in
 * (NoticeMotion) and the ring's own transition has ended.
 */
async function focusRing(page: Page): Promise<{ drawn: boolean; clippedBy: string[] }> {
  await expect.poll(() => page.evaluate(() => {
    const card = document.activeElement?.closest('.shell-notice')?.getBoundingClientRect();
    return !!card && card.right <= window.innerWidth;
  })).toBe(true);
  return page.evaluate(async () => {
    const ending = document.getAnimations().filter((animation) => animation.effect?.getComputedTiming().endTime !== Infinity);
    await Promise.all(ending.map((animation) => animation.finished.catch(() => undefined)));
    const control = document.activeElement as HTMLElement;
    const style = getComputedStyle(control);
    const reach = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
    const box = control.getBoundingClientRect();
    const clippedBy: string[] = [];
    for (let around = control.parentElement; around; around = around.parentElement) {
      const clip = getComputedStyle(around);
      if (clip.overflowX === 'visible' && clip.overflowY === 'visible') continue;
      const edge = around.getBoundingClientRect();
      const left = edge.left + around.clientLeft;
      const top = edge.top + around.clientTop;
      if (box.left - reach < left || box.top - reach < top
        || box.right + reach > left + around.clientWidth || box.bottom + reach > top + around.clientHeight) {
        clippedBy.push(`${around.tagName.toLowerCase()}.${[...around.classList].join('.')}`);
      }
    }
    return { drawn: control.matches(':focus-visible') && style.outlineStyle !== 'none', clippedBy };
  });
}

test('questions and approvals wait in one queue, oldest first, and an approval in it raises no toast', async ({ page }) => {
  const errors = await boot(page, conversations);
  const corner = page.getByRole('region', { name: 'Needs you queue', exact: true });
  await expect(corner.getByRole('heading', { name: 'Weekly report' })).toBeVisible();
  await expect(corner).toContainText('2h 10m');
  await expect(corner).toContainText('Send it now?');
  await expect(corner).toContainText('+2 more');
  const rows = corner.getByRole('button', { name: /, (question|approval), waiting/ });
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toHaveAccessibleName('Bug triage, question, waiting 40 minutes');
  await expect(rows.nth(1)).toHaveAccessibleName('Push dev, approval, waiting 8 minutes');

  // Past the attention policy's delay (policy.ts DELAY_MS) the finished turn's toast shows; the
  // approval's tone and OS notification may go out, but no toast repeats what the corner shows.
  await page.clock.fastForward(2_000);
  await expect(page.getByRole('button', { name: 'Release notes Release notes are ready.', exact: true })).toBeVisible();
  await expect(corner).toBeVisible();
  await expect(page.getByText('Tool approval needed')).toHaveCount(0);
  await expect(page.getByText('Agent needs your input')).toHaveCount(0);

  // A row opens its conversation, with the approval in its permission slot; the oldest wait stays on top.
  await rows.nth(1).click();
  const pane = page.locator('.terminal-pane[data-node-id="push"]');
  await expect(pane.getByRole('group', { name: 'Permission request' })).toBeVisible();
  await expect(corner.getByRole('heading', { name: 'Weekly report' })).toBeVisible();
  await expect(corner.getByRole('button', { name: /^Push dev, approval/ })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('the whole queue under All N scrolls only up and down, and its rows show their whole ring', async ({ page }) => {
  const later = [5, 4].map((minutes) => ({
    id: `later-${minutes}`, title: `Waited ${minutes}m`, waited: minutes * MINUTE, event: 'user_input_request',
    data: { requestId: 10 + minutes, questions: [{ question: 'Go on?', options: [], multiSelect: false }] },
  }));
  const errors = await boot(page, [...conversations, ...later]);
  const corner = page.getByRole('region', { name: 'Needs you queue', exact: true });
  const all = corner.getByRole('button', { name: 'All 4' });
  await all.focus();
  await page.keyboard.press('Enter');
  await expect(corner.getByRole('button', { name: 'Fewer' })).toHaveAttribute('aria-expanded', 'true');
  const rows = corner.getByRole('button', { name: /, (question|approval), waiting/ });
  await expect(rows).toHaveCount(4);
  await page.keyboard.press('Tab');
  await expect(rows.nth(0)).toBeFocused();
  expect(await focusRing(page)).toEqual({ drawn: true, clippedBy: [] });
  expect(await corner.getByRole('list').evaluate((list) => list.scrollWidth - list.clientWidth)).toBe(0);
  expect(errors).toEqual([]);
});

test('an approval at the head shows its command, Allow once before Deny, and answering it gives the keyboard back', async ({ page }) => {
  // Claude's shape: a generic title, the command in the detail, Allow sent before Deny.
  const answered: string[] = [];
  const errors = await boot(page, [{ id: 'push', title: 'Push dev', waited: 8 * MINUTE, event: 'permission_request', data: {
    requestId: 3, title: 'Approve Bash?', detail: 'git push origin dev', options: [
      { optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
    ],
  } }], answered);
  const corner = page.getByRole('region', { name: 'Needs you queue', exact: true });
  await expect(corner.getByRole('heading', { name: 'Push dev' })).toBeVisible();
  await expect(corner).toContainText('Approve Bash?');
  await expect(corner.locator('.ask-notice-detail')).toHaveText('git push origin dev');
  const choices = corner.getByRole('button', { name: /^(Deny|Allow once)$/ });
  // The desktop's order (owner 2026-12-23): Allow once, the one primary, then Deny.
  await expect(choices).toHaveText(['Allow once', 'Deny'].map((label) => new RegExp(`^${label}`)));
  await expect(choices.first()).toHaveClass(/ui-btn--primary/);
  await expectDecisionSize(choices);
  // Shrink, one step under the decisions: 28px.
  expect((await corner.getByRole('button', { name: 'Shrink Needs you' }).boundingBox())!.height).toBeGreaterThanOrEqual(28);
  // Its title opens the conversation, and shows the keyboard its whole ring.
  await corner.getByRole('button', { name: 'Allow once' }).focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(corner.getByRole('button', { name: 'Open Push dev' })).toBeFocused();
  expect(await focusRing(page)).toEqual({ drawn: true, clippedBy: [] });

  const composer = page.locator('.home-page [contenteditable="true"]').first();
  await composer.focus();
  await approvalArmed(page);
  await corner.getByRole('button', { name: 'Allow once' }).focus();
  await page.keyboard.press('Enter');
  await expect(corner).toHaveCount(0);
  expect(answered).toEqual(['push:allow']);
  await expect(composer).toBeFocused();
  expect(errors).toEqual([]);
});

const PHONE = { width: 390, height: 844 };
const later = (minutes: number): Waiting => ({
  id: `later-${minutes}`, title: `Waited ${minutes}m`, waited: minutes * MINUTE, event: 'user_input_request',
  data: { requestId: 10 + minutes, questions: [{ question: 'Go on?', options: [], multiSelect: false }] },
});

for (const count of [1, 5]) test(`on a phone the card holds the longest wait alone and keeps clear of Home's composer (${count} waiting)`, async ({ page }) => {
  const waiting = [...conversations, later(5), later(4)].slice(0, count);
  const errors = await boot(page, waiting, [], PHONE);
  const corner = page.getByRole('region', { name: 'Needs you queue', exact: true });
  await expect(corner.getByRole('heading', { name: 'Weekly report' })).toBeVisible();
  await expect(corner.getByRole('button', { name: /, (question|approval), waiting/ })).toHaveCount(0);
  const clear = async () => {
    const card = (await corner.boundingBox())!;
    // Inset 8px from both edges.
    expect(Math.round(card.x)).toBe(8);
    expect(Math.round(card.x + card.width)).toBe(PHONE.width - 8);
    const first = (await page.locator('.home-page > *').first().boundingBox())!;
    const composer = (await page.locator('.home-page .terminal-composer').first().boundingBox())!;
    expect(first.y).toBeGreaterThanOrEqual(card.y + card.height);
    expect(composer.y).toBeGreaterThanOrEqual(card.y + card.height);
  };
  await expect.poll(async () => (await corner.boundingBox())?.x).toBe(8);
  await clear();
  if (count === 1) {
    await expect(corner.getByRole('button', { name: /more$/ })).toHaveCount(0);
  } else {
    const more = corner.getByRole('button', { name: `+${count - 1} more` });
    await expectDecisionSize(more);
    await more.click();
    const rows = corner.getByRole('button', { name: /, (question|approval), waiting/ });
    await expect(rows).toHaveCount(count - 1);
    for (const row of await rows.all()) expect((await row.boundingBox())!.height).toBe(48);
    await clear();
  }
  expect(errors).toEqual([]);
});

test('on a phone an open conversation keeps the card as its tab, with its count, and a tap opens it', async ({ page }) => {
  const errors = await boot(page, [...conversations, later(5)], [], PHONE);
  const corner = page.getByRole('region', { name: 'Needs you queue', exact: true });
  await corner.getByRole('button', { name: /answer the agent's question/ }).click();
  await expect(page.locator('.terminal-pane[data-node-id="report"]')).toBeVisible();
  const tab = page.getByRole('button', { name: 'Needs you, 3' });
  await expect(tab).toBeVisible();
  await expect(corner).toHaveCount(0);
  expect((await tab.boundingBox())!.height).toBe(44);
  await tab.click();
  await expect(corner.getByRole('heading', { name: 'Bug triage' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('on a phone a long command reads in up to 40% of the screen, its edge fading only while more is below', async ({ page }) => {
  const long = Array.from({ length: 24 }, (_, i) => `echo "step ${i + 1}: check every link in the release notes"`).join(' && \\\n  ');
  const errors = await boot(page, [{ id: 'push', title: 'Push dev', waited: 8 * MINUTE, event: 'permission_request', data: {
    requestId: 3, title: 'Approve Bash?', detail: long, options: [
      { optionId: 'deny', name: 'Deny', kind: 'reject_once' }, { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
    ],
  } }], [], PHONE);
  const detail = page.getByRole('region', { name: 'Needs you queue', exact: true }).locator('.ask-notice-detail');
  const fade = () => detail.evaluate((el) => getComputedStyle(el, '::after').opacity);
  expect(Math.round((await detail.boundingBox())!.height)).toBe(Math.round(PHONE.height * 0.4));
  await expect.poll(fade).toBe('1');
  const height = (await detail.boundingBox())!.height;
  await detail.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await expect.poll(fade).toBe('0');
  expect((await detail.boundingBox())!.height).toBe(height);
  // In the conversation's own permission slot, the same.
  await page.getByRole('button', { name: 'Open Push dev' }).click();
  const slot = page.locator('.terminal-pane[data-node-id="push"] .t-permission-detail');
  await expect(slot).toBeVisible();
  expect(Math.round((await slot.boundingBox())!.height)).toBe(Math.round(PHONE.height * 0.4));
  await expect.poll(() => slot.evaluate((el) => getComputedStyle(el, '::after').opacity)).toBe('1');
  expect(errors).toEqual([]);
});

test.describe('a phone on its side', () => {
  test.use({ hasTouch: true, isMobile: true });
  test('a long request and what waits after it stay within the screen', async ({ page }) => {
    const long = Array.from({ length: 24 }, (_, i) => `echo "step ${i + 1}: check every link in the release notes"`).join(' && \\\n  ');
    const errors = await boot(page, [{ id: 'push', title: 'Push dev', waited: 8 * MINUTE, event: 'permission_request', data: {
      requestId: 3, title: 'Approve Bash?', detail: long, options: [
        { optionId: 'deny', name: 'Deny', kind: 'reject_once' }, { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
      ],
    } }, later(4), later(5), later(6), later(7)], [], { width: 844, height: 390 });
    const card = page.locator('.shell-notice--ask');
    await expect(card).toBeVisible();
    await card.locator('button[aria-expanded="false"]').click();
    await expect(card.getByRole('button', { name: /^Waited 5m/ })).toBeAttached();
    const box = (await card.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(390);
    for (const name of [/^Waited 4m/, /Allow once/]) {
      const button = card.getByRole('button', { name });
      await button.scrollIntoViewIfNeeded();
      await expect(button).toBeInViewport({ ratio: 1 });
    }
    expect(errors).toEqual([]);
  });
});

test('a command that fits shows no fade, and on a desktop its box stays 96px at most', async ({ page }) => {
  const long = Array.from({ length: 12 }, (_, i) => `echo step ${i + 1}`).join('\n');
  const errors = await boot(page, [
    { id: 'push', title: 'Push dev', waited: 8 * MINUTE, event: 'permission_request', data: { requestId: 3, title: 'Approve Bash?', detail: 'git push origin dev', options: [
      { optionId: 'deny', name: 'Deny', kind: 'reject_once' }, { optionId: 'once', name: 'Allow once', kind: 'allow_once' } ] } },
    { id: 'tag', title: 'Tag release', waited: 4 * MINUTE, event: 'permission_request', data: { requestId: 4, title: 'Approve Bash?', detail: long, options: [
      { optionId: 'deny', name: 'Deny', kind: 'reject_once' }, { optionId: 'once', name: 'Allow once', kind: 'allow_once' } ] } },
  ]);
  const detail = page.getByRole('region', { name: 'Needs you queue', exact: true }).locator('.ask-notice-detail');
  await expect(detail).toHaveText('git push origin dev');
  expect(await detail.evaluate((el) => getComputedStyle(el, '::after').opacity)).toBe('0');
  // The fade takes no room: the box is its text's height.
  expect(await detail.evaluate((el) => el.scrollHeight === el.clientHeight)).toBe(true);
  await page.getByRole('button', { name: 'Open Push dev' }).click();
  await page.getByRole('button', { name: 'Open Tag release' }).click();
  const slot = page.locator('.terminal-pane[data-node-id="tag"] .t-permission-detail');
  await expect(slot).toBeVisible();
  expect((await slot.boundingBox())!.height).toBeLessThanOrEqual(96);
  expect(errors).toEqual([]);
});

for (const phone of [false, true]) test(`a Recent row says what its conversation waits for, on one line (${phone ? 'phone drawer' : 'desktop'})`, async ({ page }, info) => {
  const long: Waiting = { id: 'copy', title: 'Sync the two copies', waited: 20 * MINUTE, event: 'user_input_request', data: { requestId: 7, questions: [{
    question: 'Which copy wins when both machines changed the same page since the last sync?\nThe local one is newer.', options: [], multiSelect: false,
  }] } };
  const command: Waiting = { id: 'prune', title: 'Tidy worktrees', waited: 5 * MINUTE, event: 'permission_request', data: {
    requestId: 8, title: 'Approve bash?', detail: 'Command: git worktree prune', options: [{ optionId: 'once', name: 'Allow once', kind: 'allow_once' }],
  } };
  const errors = await boot(page, [conversations[0], long, command], [], phone ? PHONE : undefined);
  if (phone) await page.getByRole('button', { name: 'Open sidebar', exact: true }).click();
  await page.locator('.terminal-sidebar').getByRole('tab', { name: /^Recent/ }).click();
  const row = (id: string) => page.locator(`.terminal-sidebar [data-sidebar-row="${id}"]`);
  const line = (id: string) => row(id).locator('[data-row-workspace]');
  await expect(line('report')).toHaveText('Waiting work·Send it now?');
  await expect(line('prune')).toHaveText('Waiting work·Run git worktree prune');
  await expect(row('prune')).toHaveAccessibleName('Tidy worktrees, Waiting work, needs you: Run git worktree prune');
  await expect(line('copy')).toContainText('·Which copy wins when both machines changed');
  await expect(line('copy')).not.toContainText('The local one');
  await expect(line(finished.id)).toHaveText('Waiting work');
  await page.evaluate(() => document.fonts.ready);
  const fit = await line('copy').evaluate((element) => {
    const [name, question] = ['.sb-workspace-name', '.sb-attn'].map((selector) => element.querySelector<HTMLElement>(selector)!);
    return { nameWhole: name.scrollWidth <= name.clientWidth, cut: question.scrollWidth > question.clientWidth,
      inside: question.getBoundingClientRect().right <= element.getBoundingClientRect().right + 0.5, overflow: getComputedStyle(question).textOverflow };
  });
  expect(fit).toEqual({ nameWhole: true, cut: true, inside: true, overflow: 'ellipsis' });
  // As tall as a row that waits for nothing.
  const height = async (id: string) => (await row(id).boundingBox())!.height;
  expect(await height('copy')).toBe(await height(finished.id));
  if (!phone) {
    await row('copy').hover();
    const more = (await row('copy').locator('.row-kebab button').boundingBox())!;
    const question = (await line('copy').locator('.sb-attn').boundingBox())!;
    expect(question.x + question.width).toBeLessThanOrEqual(more.x);
  }
  await page.screenshot({ path: info.outputPath('recent-asks.png') });
  expect(errors).toEqual([]);
});
