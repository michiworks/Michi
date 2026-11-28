import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePageBlockInput, type PageBlock } from '../src/pages/blocks';
import { applyPageOps, parseAgentPageOps } from '../src/pages/pageEdit';
import { savedPageNotesCount } from '../src/pages/directory';
import { noteAnchorKey, parseNoteAnchor } from '../src/pages/noteAnchors';

const HASH = 'a'.repeat(64);

test('a note pins to a passage, an element or a point, and keeps only its own kind\'s fields', () => {
  assert.deepEqual(parseNoteAnchor({ kind: 'text', exact: 'Draft plan', prefix: 'Try ', suffix: '.', start: 40, hash: HASH }),
    { kind: 'text', exact: 'Draft plan', prefix: 'Try ', suffix: '.', start: 40, hash: HASH });
  assert.deepEqual(parseNoteAnchor({ kind: 'element', selector: 'main > button:nth-of-type(2)', tag: 'button', text: 'Confirm', x: 0.9, y: 0.5 }),
    { kind: 'element', selector: 'main > button:nth-of-type(2)', tag: 'button', text: 'Confirm', x: 0.9, y: 0.5 });
  assert.deepEqual(parseNoteAnchor({ kind: 'point', x: 0, y: 1 }), { kind: 'point', x: 0, y: 1 });

  for (const bad of [
    { kind: 'text', exact: '   ' },
    { kind: 'text', exact: 'x'.repeat(501) },
    { kind: 'text', exact: 'ok', prefix: 'p'.repeat(65) },
    { kind: 'text', exact: 'ok', start: -1 },
    { kind: 'text', exact: 'ok', hash: 'not-a-hash' },
    { kind: 'text', exact: 'ok', x: 0.5 },
    { kind: 'element', selector: 'div', tag: 'DIV', x: 0, y: 0 },
    { kind: 'element', selector: '', tag: 'div', x: 0, y: 0 },
    { kind: 'point', x: 1.2, y: 0 },
    { kind: 'point', x: 0, y: 0, hash: HASH },
    { kind: 'area', x: 0, y: 0 },
  ]) assert.equal(parseNoteAnchor(bad), null, JSON.stringify(bad));
});

test('a Markdown block carries a note\'s anchor and done mark only at the top level', () => {
  const anchor = { kind: 'point', x: 0.25, y: 0.75 };
  assert.deepEqual(parsePageBlockInput({ type: 'markdown', text: 'Brighter', anchor, resolved: true }),
    { type: 'markdown', text: 'Brighter', anchor, resolved: true });
  assert.equal(parsePageBlockInput({ type: 'markdown', text: 'x', resolved: false }), null);
  assert.equal(parsePageBlockInput({ type: 'markdown', text: 'x', anchor: { kind: 'point', x: 2, y: 0 } }), null);
  assert.equal(parsePageBlockInput({ type: 'toggle', title: 'More', blocks: [{ type: 'markdown', text: 'x', anchor }] }), null);
  assert.deepEqual(parsePageBlockInput({ type: 'markdown', text: 'plain' }), { type: 'markdown', text: 'plain' });
});

test('notes at one spot share a key whatever the file looked like when each was added', () => {
  const at = { kind: 'text' as const, exact: 'Draft plan', prefix: 'Try ', suffix: '.' };
  assert.equal(noteAnchorKey({ ...at, start: 3, hash: HASH }), noteAnchorKey({ ...at, start: 90 }));
  assert.notEqual(noteAnchorKey(at), noteAnchorKey({ ...at, suffix: '!' }));
  assert.equal(noteAnchorKey({ kind: 'point', x: 0.12341, y: 0.5 }), noteAnchorKey({ kind: 'point', x: 0.1234, y: 0.5 }));
});

test('a done note stays on the page but no longer counts', () => {
  const page = { collection: 'saved' as const, blocks: [{ type: 'file', path: 'a.md' }, { type: 'markdown', text: '1', resolved: true }, { type: 'markdown', text: '2' }] };
  assert.equal(savedPageNotesCount(page), 1);
});

test('an agent rewording a pinned note keeps its pin; it may pin, move and mark notes done itself', () => {
  const anchor = { kind: 'text', exact: 'about 52–64 days' };
  const blocks = [{ id: 'n1', rev: 2, type: 'markdown', text: 'Check this', anchor }] as unknown as PageBlock[];
  const agent = { actor: 'agent' as const, source: { nodeId: 'node', turnId: 'turn', assistantId: 'a' }, revision: 3, now: 5, newId: () => 'n2' };
  const reworded = applyPageOps(blocks, parseAgentPageOps([{ op: 'update', id: 'n1', expectRev: 2, block: { type: 'markdown', text: 'Check the estimate' } }])!, agent).blocks;
  assert.deepEqual((reworded[0] as unknown as { anchor: unknown }).anchor, anchor);

  const moved = { kind: 'element', selector: '#confirm', tag: 'button', x: 0.5, y: 0.5 };
  const repinned = applyPageOps(blocks, parseAgentPageOps([{ op: 'update', id: 'n1', expectRev: 2, block: { type: 'markdown', text: 'Check this', anchor: moved, resolved: true } }])!, agent).blocks;
  assert.deepEqual(repinned[0], { id: 'n1', rev: 3, type: 'markdown', text: 'Check this', anchor: moved, resolved: true, sources: [agent.source] });

  const added = applyPageOps(blocks, parseAgentPageOps([{ op: 'insert', after: 'n1', block: { type: 'markdown', text: 'Pinned by the agent', anchor: moved } }])!, agent).blocks;
  assert.deepEqual((added[1] as unknown as { anchor: unknown }).anchor, moved);
});
