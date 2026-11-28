import { expect, it } from 'vitest';
import { sessionModeCatalog } from './sessionModeCatalog';

const catalog = [{ id: 'vibe', name: 'Default' }];

it('uses the loaded Kiro catalog when a session temporarily reports no agents', () => {
  expect(sessionModeCatalog({ runtimeId: 'kiro', availableModes: [] }, catalog, 'kiro')).toBe(catalog);
  expect(sessionModeCatalog({ runtimeId: 'kiro', availableModes: [] }, catalog, 'crew')).toEqual([]);
});

it('a Claude chat lists its own Default and Plan modes even when the workspace catalog is Kiro\'s', () => {
  const claude = [{ id: 'default', name: 'Default' }, { id: 'plan', name: 'Plan' }];
  expect(sessionModeCatalog({ runtimeId: 'claude', availableModes: claude }, catalog, 'kiro')).toBe(claude);
  // An Agent Run session reports no modes.
  expect(sessionModeCatalog({ runtimeId: 'claude', availableModes: [] }, catalog, 'claude')).toEqual([]);
});

it("lists nothing for a pane whose runtime has no live modes and is not the loaded catalog's", () => {
  const kiro = [{ id: 'vibe', name: 'Default' }];
  expect(sessionModeCatalog(undefined, kiro, 'kiro', 'pi')).toEqual([]);
  expect(sessionModeCatalog(undefined, kiro, 'kiro', 'kiro')).toBe(kiro);
});

it('ignores a session snapshot that belongs to another runtime', () => {
  const kiro = [{ id: 'vibe', name: 'Default' }];
  const codex = [{ id: 'plan', name: 'Plan' }];
  expect(sessionModeCatalog({ runtimeId: 'kiro', availableModes: kiro }, [], 'codex', 'codex')).toEqual([]);
  expect(sessionModeCatalog({ runtimeId: 'kiro', availableModes: kiro }, codex, 'codex', 'codex')).toBe(codex);
});
