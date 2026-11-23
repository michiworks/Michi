import { expect, test } from '@playwright/test';
import { bootWithWorkspace, installMockApi } from '../fixtures/mockApi';
import { controlledStreamState, installControlledChatStream, pushChatStream } from '../fixtures/controlledChatStream';
import { COMPOSER_EDITOR } from '../fixtures/shell';

const code = 'JSON.stringify([...document.querySelectorAll(".terminal-pane__transcript")].map(s => ({ height: s.clientHeight, total: s.scrollHeight, scroll: s.scrollTop, padding: getComputedStyle(s).paddingBottom })))';
const question = `请在 \`Console\` 运行下面这段代码，并把结果粘到输入框。它只读取页面尺寸。\n\n\`\`\`js\n${code}\n\`\`\``;

for (const viewport of [{ width: 1100, height: 800 }, { width: 390, height: 844 }]) {
  test(`question code renders and copies within a ${viewport.width}px window`, async ({ page }) => {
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
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (text: string) => { (window as any).__copiedQuestionCode = text; } },
      });
    });
    await bootWithWorkspace(page, 'Question code');
    await page.locator(COMPOSER_EDITOR).first().fill('Check the page dimensions');
    await page.getByRole('button', { name: 'Send (Enter)', exact: true }).click();
    await expect.poll(async () => (await controlledStreamState(page)).requests.length).toBe(1);
    await pushChatStream(page, [{
      event: 'user_input_request',
      data: {
        requestId: 1,
        interactionId: 'code:input:1',
        questions: [
          { id: 'dimensions', question, header: '页面尺寸', options: [], multiSelect: false },
          { id: 'next', question: 'Next snippet:\n```text\nheight: 320\n```', options: [], multiSelect: false },
        ],
      },
    }]);

    const card = page.locator('.ask-card:not(.ask-resolved)');
    const active = card.locator('.ask-question[data-active="true"]');
    const copy = active.getByRole('button', { name: 'Copy code' });
    await expect(copy).toBeVisible();
    await expect(active.locator('p code')).toHaveText('Console');
    await expect(active.locator('pre code')).toHaveText(code);
    await expect(active.locator('.ask-card-qmarkdown')).not.toContainText('```');
    await copy.click();
    await expect.poll(() => page.evaluate(() => (window as any).__copiedQuestionCode)).toBe(code);
    expect(responses).toHaveLength(0);

    const geometry = await active.evaluate((el) => {
      const viewport = el.closest('.ask-viewport')!;
      const body = el.querySelector('.ask-card-qmarkdown')!;
      const pre = el.querySelector('pre')!;
      return {
        questionBottom: el.getBoundingClientRect().bottom,
        viewportBottom: viewport.getBoundingClientRect().bottom,
        bodyWidth: body.clientWidth,
        bodyScrollWidth: body.scrollWidth,
        codeWeight: getComputedStyle(pre).fontWeight,
      };
    });
    expect(geometry.bodyScrollWidth).toBeLessThanOrEqual(geometry.bodyWidth + 1);
    expect(geometry.codeWeight).toBe('400');
    expect(geometry.questionBottom).toBeLessThanOrEqual(geometry.viewportBottom + 1);

    const hiddenCopy = card.locator('.ask-question[inert]').getByRole('button', { name: 'Copy code', includeHidden: true });
    expect(await hiddenCopy.evaluate((el) => { (el as HTMLElement).focus(); return document.activeElement === el; })).toBe(false);
    await card.getByRole('button', { name: 'Next question' }).click();
    await expect(active.locator('pre code')).toHaveText('height: 320');
    await expect(active).not.toHaveAttribute('inert');
    await active.getByRole('button', { name: 'Copy code' }).click();
    await expect.poll(() => page.evaluate(() => (window as any).__copiedQuestionCode)).toBe('height: 320');
    await card.getByRole('button', { name: 'Previous question' }).click();
    await expect(active.locator('pre code')).toHaveText(code);
    await active.getByPlaceholder('Other — type your own…').fill('height=320');
    await card.getByRole('button', { name: 'Next question' }).click();
    await card.getByRole('button', { name: 'Submit all', exact: true }).click();
    await expect.poll(() => responses.length).toBe(1);
    expect(responses[0]).toMatchObject({ answers: [
      { id: 'dimensions', question, answer: 'height=320' },
      { id: 'next', answer: '' },
    ] });
  });
}
