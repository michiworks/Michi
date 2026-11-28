import assert from 'node:assert/strict';
import { test } from 'node:test';
import { folderWithin, foldersWithin, normalizeWritableFolder, readWritableFolders } from '../src/index';

test('a writable folder is written one way: relative, POSIX, without dots or a trailing slash', () => {
  for (const [given, folder] of [['docs', 'docs'], ['./docs/', 'docs'], [' e2e\\specs ', 'e2e/specs'], ['a//b/./c/', 'a/b/c']]) {
    assert.deepEqual(normalizeWritableFolder(given), { ok: true, folder });
  }
  for (const given of ['', ' ', '.', './', '/etc', '~/notes', 'C:\\x', '../x', 'a/../../b', 'a\u0000b', 'x'.repeat(257), 7]) {
    const result = normalizeWritableFolder(given);
    assert.equal(result.ok, false, JSON.stringify(given));
    if (!result.ok) assert.ok(result.message && result.fix);
  }
  const whole = normalizeWritableFolder('.');
  assert.ok(!whole.ok && /"write"/.test(whole.fix));
});

test('a folder list keeps the order given, drops repeats and folders inside another, and holds 1-8', () => {
  assert.deepEqual(readWritableFolders(['mocks', 'docs/specs', 'docs', 'mocks/']), { ok: true, folders: ['mocks', 'docs'] });
  for (const value of [undefined, 'docs', [], Array.from({ length: 9 }, (_, index) => `f${index}`), ['docs', '..']]) {
    assert.equal(readWritableFolders(value).ok, false, JSON.stringify(value));
  }
});

test('a folder is within another when it is the same folder or below it, never a name that only starts the same', () => {
  assert.equal(folderWithin('docs', 'docs'), true);
  assert.equal(folderWithin('docs/specs', 'docs'), true);
  assert.equal(folderWithin('docsx', 'docs'), false);
  assert.equal(folderWithin('docs', 'docs/specs'), false);
  assert.equal(foldersWithin(['docs/a', 'mocks'], ['docs', 'mocks']), true);
  assert.equal(foldersWithin(['docs', 'e2e'], ['docs']), false);
});
