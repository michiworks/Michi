import { expect, test } from '@playwright/test';
import type { AnswerUiProgram } from '../../frontend/src/lib/answerUi/sandboxBridge';
import { ANSWER_UI_SANDBOX_HTML } from '../../backend/src/services/answerUi/sandboxDocument';
import { COMPONENT_SANDBOX_HEADERS } from '../../backend/src/services/pages/sandboxDocument';
import { installMockApi } from '../fixtures/mockApi';

declare global {
  interface Window { answerUiSandboxTest: AnswerUiProgram }
}

test('Answer UI keeps streamed state in an opaque offline worker and recovers after a timeout', async ({ page }) => {
  await installMockApi(page);
  const requests: string[] = [];
  await page.route('https://answer-ui-canary.invalid/**', route => {
    requests.push(route.request().url());
    return route.fulfill({ status: 200, body: 'export default 1' });
  });
  await page.route('**/api/answer-ui-sandbox-wrapper', route => route.fulfill({
    status: 200, headers: COMPONENT_SANDBOX_HEADERS, body: ANSWER_UI_SANDBOX_HTML,
  }));
  await page.route('**/answer-ui-test', route => route.fulfill({
    contentType: 'text/html',
    body: `<!doctype html><body><script type="module">
      import { answerUiProgram } from '/src/lib/answerUi/sandboxBridge.ts';
      window.answerUiSandboxTest = answerUiProgram('sandbox-test');
    </script>`,
  }));
  await page.goto('/answer-ui-test');
  await page.waitForFunction(() => !!window.answerUiSandboxTest);
  const code = `const [value, setValue] = useState(5);
    return [h('Slider', { value, onChange: setValue })];`;
  await page.evaluate(code => window.answerUiSandboxTest.run(code), code);
  await expect.poll(() => page.evaluate(() => window.answerUiSandboxTest.snapshot().status)).toBe('ready');
  const iframe = page.locator('iframe');
  await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts');
  const sandbox = page.frames().find(frame => frame.url().endsWith('/answer-ui-sandbox-wrapper'))!;
  expect(await sandbox.evaluate(() => window.origin)).toBe('null');
  expect(await sandbox.evaluate(() => document.body.textContent?.trim().startsWith('(() =>'))).toBe(true);
  await page.evaluate(() => {
    const node = window.answerUiSandboxTest.snapshot().nodes![0];
    if (typeof node !== 'string') window.answerUiSandboxTest.event((node.p.onChange as { $fn: number }).$fn, [19]);
  });
  await expect.poll(() => page.evaluate(() => window.answerUiSandboxTest.snapshot().nodes)).toMatchObject([{ p: { value: 19 } }]);
  await page.evaluate(code => window.answerUiSandboxTest.run(`${code}\n// longer streamed version`), code);
  await expect.poll(() => page.evaluate(() => window.answerUiSandboxTest.snapshot())).toMatchObject({ status: 'ready', rev: 2, nodes: [{ p: { value: 19 } }] });
  await page.evaluate(() => window.answerUiSandboxTest.run(`
    const g = ({}).constructor.constructor('return this')();
    import('https://answer-ui-canary.invalid/module.js').catch(() => {});
    return [h('Text', {}, [typeof g.fetch, typeof g.Worker, typeof g.importScripts, typeof g.document, typeof g.parent].join(','))];
  `));
  await expect.poll(() => page.evaluate(() => window.answerUiSandboxTest.snapshot().nodes)).toMatchObject([
    { c: ['undefined,undefined,undefined,undefined,undefined'] },
  ]);
  expect(requests).toEqual([]);
  await page.evaluate(() => window.answerUiSandboxTest.run('while (true) {}'));
  await expect.poll(() => page.evaluate(() => window.answerUiSandboxTest.snapshot().error)).toBe('The program took too long');
  await page.evaluate(code => window.answerUiSandboxTest.run(code), code);
  await expect.poll(() => page.evaluate(() => window.answerUiSandboxTest.snapshot())).toMatchObject({
    status: 'ready', nodes: [{ p: { value: 5 } }],
  });
  await expect(iframe).toHaveCount(1);
  expect(requests).toEqual([]);
});
