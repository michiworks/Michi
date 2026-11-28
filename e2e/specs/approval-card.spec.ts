import { expect, test } from '@playwright/test';
import { bootWithWorkspace, installMockApi } from '../fixtures/mockApi';
import { controlledStreamState, installControlledChatStream, pushChatStream } from '../fixtures/controlledChatStream';
import { COMPOSER_EDITOR } from '../fixtures/shell';

const question = 'Create scheduled job “MyTime check-in”?\nWorkspace: Michi-Remote\nSchedule: Cron "30 18 * * 1-5" in Asia/Tokyo\n'
  + 'Permissions: Trust: tools run without asking for approval\nPrompt: “Run the check-in script once and report the result.”';

const approval = {
  approve: 'Create', decline: 'Cancel', verb: 'Create', subject: 'MyTime check-in',
  week: { days: [1, 2, 3, 4, 5], time: '18:30', zone: 'GMT+9' },
  facts: [
    { icon: 'next', text: 'First run today · in 3h52m' },
    { icon: 'permissions', strong: 'Trust', text: 'runs tools without asking', tone: 'warn' },
    { icon: 'thread', text: 'One thread' },
    { icon: 'notify', text: 'Notify' },
    { icon: 'time-limit', text: '10 minutes' },
    { icon: 'workspace', text: 'Michi-Remote' },
  ],
  body: { text: 'Run the check-in script once and report the result.' },
  note: 'This conversation read outside content',
};

for (const viewport of [{ width: 1100, height: 800 }, { width: 390, height: 844 }]) {
  test(`an approval answers with one press of its choice within a ${viewport.width}px window`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    const responses: Array<Record<string, unknown>> = [];
    await installMockApi(page, {
      custom: async (route) => {
        if (route.request().method() === 'POST' && new URL(route.request().url()).pathname.endsWith('/user-input-response')) {
          responses.push(route.request().postDataJSON());
          await route.fulfill({ json: { ok: true } });
          return true;
        }
        return false;
      },
    });
    await installControlledChatStream(page);
    await bootWithWorkspace(page, 'Approval');
    await page.locator(COMPOSER_EDITOR).first().fill('Schedule the check-in');
    await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
    await expect.poll(async () => (await controlledStreamState(page)).requests.length).toBe(1);
    await pushChatStream(page, [{
      event: 'user_input_request',
      data: {
        requestId: 1,
        interactionId: 'approval:input:1',
        questions: [{ id: 'q', question, header: 'Schedule', options: [{ label: 'Create' }, { label: 'Cancel' }], multiSelect: false, approval }],
      },
    }]);

    const card = page.locator('.ask-card.ask-approval');
    await expect(card.locator('.ask-approval-title')).toHaveText('Create MyTime check-in');
    await expect(card.getByRole('radio')).toHaveCount(0);
    await expect(card.getByRole('button', { name: 'Send' })).toHaveCount(0);
    // The choices, in the permission slot's order: the decline, then the approving one.
    const choices = card.locator('.ask-card-actions').getByRole('button');
    await expect(choices).toHaveCount(2);
    await expect(choices.nth(0)).toHaveAccessibleName('Cancel');
    await expect(choices.nth(1)).toHaveAccessibleName('Create');
    await expect(card.locator('.ask-approval-week > [data-on]')).toHaveCount(5);
    await expect(card.locator('.ask-approval-fact[data-tone="warn"]')).toContainText('Trust');
    // Nothing spills out of the card at this width.
    const overflow = await card.evaluate((el) => [...el.querySelectorAll('*')].some((child) => child.getBoundingClientRect().right > el.getBoundingClientRect().right + 1));
    expect(overflow).toBe(false);
    await page.evaluate(() => document.fonts.ready);
    await card.screenshot({ path: testInfo.outputPath(`approval-${viewport.width}.png`) });

    // Past the arming delay, one press answers.
    await page.waitForTimeout(450);
    await card.getByRole('button', { name: 'Create' }).click();
    await expect.poll(() => responses.length).toBe(1);
    expect(JSON.stringify(responses[0])).toContain('"answer":"Create"');
  });
}
