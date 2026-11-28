import { expect, test, type Page } from '@playwright/test';
import { installMockApi, sseBody, type SseEvent } from '../fixtures/mockApi';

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
async function boot(page: Page, waiting: readonly Waiting[], answered: string[] = []): Promise<string[]> {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const streaming = [...waiting, finished];
  await page.clock.install({ time: NOW });
  await page.setViewportSize({ width: 1440, height: 900 });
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

test('an approval at the head shows its command, Deny before Allow once, and answering it gives the keyboard back', async ({ page }) => {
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
  await expect(choices).toHaveText(['Deny', 'Allow once'].map((label) => new RegExp(`^${label}`)));
  // Its title opens the conversation, and shows the keyboard its whole ring.
  await corner.getByRole('button', { name: 'Deny' }).focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(corner.getByRole('button', { name: 'Open Push dev' })).toBeFocused();
  expect(await focusRing(page)).toEqual({ drawn: true, clippedBy: [] });

  const composer = page.locator('.home-page [contenteditable="true"]').first();
  await composer.focus();
  await corner.getByRole('button', { name: 'Allow once' }).focus();
  await page.keyboard.press('Enter');
  await expect(corner).toHaveCount(0);
  expect(answered).toEqual(['push:allow']);
  await expect(composer).toBeFocused();
  expect(errors).toEqual([]);
});
