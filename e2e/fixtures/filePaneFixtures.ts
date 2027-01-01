import { expect, type Page, type Route } from '@playwright/test';
import { bootWithWorkspace, installMockApi } from './mockApi';
import { COMPOSER_EDITOR } from './shell';

/** A file of the mock workspace: its text, or an image's or a PDF's data URL. */
export interface MockFile { content: string; imageMime?: string; size?: number; modifiedAt?: number }

export interface FilePaneOptions {
  /** Merged over michi:v1:prefs. */
  prefs?: Record<string, unknown>;
  /** Held open instead of answered when it says so: the spec fulfils the route. */
  hold?: (path: string, route: Route) => boolean;
}

/** Boots a chat whose reply links every file, serves them from `files`, and tells the app when one changes on disk. */
export async function bootWithFiles(page: Page, files: Record<string, MockFile>, { prefs = {}, hold }: FilePaneOptions = {}) {
  let watch: Route | null = null;
  let watched: string[] = [];
  const reads: string[] = [];
  await page.addInitScript((saved) => localStorage.setItem('michi:v1:prefs', JSON.stringify({ onboardingCompletedAt: 1, sidebarCollapsed: true, ...saved })), prefs);
  await installMockApi(page, {
    streamEvents: [
      { event: 'chunk', data: { text: Object.keys(files).map((path) => `- [open ${path}](${path})`).join('\n') } },
      { event: 'done', data: { stopReason: 'end_turn' } },
    ],
    custom: async (route: Route) => {
      const url = new URL(route.request().url());
      const path = url.pathname.replace(/^.*\/api/, '');
      const method = route.request().method();
      if (method === 'GET' && /^\/workspaces\/[^/]+\/watch\/stream$/.test(path)) { watch = route; return true; }
      if (method === 'POST' && /^\/workspaces\/[^/]+\/watch$/.test(path)) {
        watched = route.request().postDataJSON().paths;
        await route.fulfill({ json: { watching: watched } });
        return true;
      }
      if (method === 'GET' && /^\/artifacts\/[^/]+\/read$/.test(path)) {
        const name = url.searchParams.get('path')!;
        reads.push(name);
        if (hold?.(name, route)) return true;
        const file = files[name];
        if (!file) { await route.fulfill({ status: 404, body: '' }); return true; }
        await route.fulfill({ json: readAnswer(name, file) });
        return true;
      }
      return false;
    },
  });
  await bootWithWorkspace(page);
  await page.locator(COMPOSER_EDITOR).first().fill('show me the files');
  await page.getByRole('button', { name: /Send \(Enter\)/ }).click();
  await expect(page.getByRole('link', { name: `open ${Object.keys(files)[0]}`, exact: true })).toBeVisible();
  return {
    pane: page.locator('[data-pane-kind="file"]'),
    body: page.locator('[data-file-body]'),
    reads,
    open: (path: string) => page.getByRole('link', { name: `open ${path}`, exact: true }).click(),
    /** The file changes, or goes (null), on disk. */
    onDisk: async (path: string, file: MockFile | null) => {
      // The backend tells of the paths it was asked to watch, and no other.
      await expect.poll(() => watch !== null && watched.includes(path)).toBe(true);
      if (file) files[path] = file;
      else delete files[path];
      const stream = watch!;
      watch = null;
      await stream.fulfill({
        contentType: 'text/event-stream',
        body: `: connected\n\nevent: ${file ? 'artifact_changed' : 'artifact_removed'}\ndata: ${JSON.stringify({ filePath: path })}\n\n`,
      });
    },
  };
}

export const readAnswer = (path: string, file: MockFile) => ({
  content: file.content, path, basename: path.split('/').pop(), extension: path.split('.').pop(),
  size: file.size ?? file.content.length, modifiedAt: file.modifiedAt ?? Date.now(), ...(file.imageMime ? { imageMime: file.imageMime } : {}),
});
