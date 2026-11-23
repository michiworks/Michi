import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileKindForPath, pageKindOf, savedPageIdFor, savedPageNotesCount, savedPageSource } from '../src/pages/directory';
import { parseChatStreamEvent } from '../src/chatStreamEvents';

const saved = (blocks: Array<Record<string, unknown> & { type: string }>) => ({ collection: 'saved' as const, blocks });

test('a saved page is the file or link its first block names; its later blocks are notes', () => {
  assert.equal(pageKindOf(saved([{ type: 'file', path: 'mocks/card.html' }, { type: 'markdown', text: 'note' }])), 'html');
  assert.equal(pageKindOf(saved([{ type: 'file', path: 'plan.md' }])), 'markdown');
  assert.equal(pageKindOf(saved([{ type: 'file', path: 'shot.PNG' }])), 'image');
  assert.equal(pageKindOf(saved([{ type: 'file', path: 'build.zip' }])), 'file');
  assert.equal(pageKindOf(saved([{ type: 'link', url: 'https://example.com', title: 'x' }])), 'link');
  assert.equal(savedPageNotesCount(saved([{ type: 'file', path: 'a.md' }, { type: 'markdown', text: '1' }, { type: 'markdown', text: '2' }])), 2);
  assert.deepEqual(savedPageSource(saved([{ type: 'file', path: 'a.md' }])), { kind: 'file', path: 'a.md' });
});

test('a native page stays a page whatever its first block, and has no notes of its own', () => {
  const native = { collection: null, blocks: [{ type: 'file', path: 'card.html' }, { type: 'markdown', text: 'x' }] };
  assert.equal(pageKindOf(native), 'page');
  assert.equal(savedPageNotesCount(native), 0);
  assert.equal(savedPageSource(native), null);
  assert.equal(pageKindOf(saved([{ type: 'markdown', text: 'lost its file' }])), 'page');
});

test('saved page ids follow the context id, so backfill and sync are idempotent', () => {
  assert.equal(savedPageIdFor('ctx-1'), 'pg-ctx-ctx-1');
  assert.equal(fileKindForPath('docs/a.markdown'), 'markdown');
  assert.equal(fileKindForPath('index.htm'), 'html');
});

test('artifact events carry the page id only when the backend sends one', () => {
  const withPage = parseChatStreamEvent('artifact_saved', JSON.stringify({ name: 'n', filePath: 'f.md', pageId: 'pg-ctx-1' }));
  assert.equal((withPage?.data as { pageId?: string }).pageId, 'pg-ctx-1');
  const without = parseChatStreamEvent('artifact_updated', JSON.stringify({ name: 'n', filePath: 'f.md' }));
  assert.equal('pageId' in (without?.data as object), false);
});
