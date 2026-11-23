import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prepareShowBlocks } from '../src/agents/showBlocks';
import { buildMcpServerForSlot } from '../src/services/mcpServer';
import { buildPiTools } from '../src/agents/pi/piTools';
import { loadPiTypebox } from '../src/agents/pi/piAi';
import { configureRuntimeDeps, __resetRuntimeDeps } from '../src/agents/runtimeDeps';
import { chatOwner } from './helpers/owners';

const poll = { type: 'poll', question: 'Which day?', options: ['Mon', 'Tue'] };
const stats = { blocks: [{ type: 'stat', label: 'Open', value: '3' }] };
const ALREADY_ASKS = /^show_blocks failed: blocks\[0\] asks for an answer, but an earlier call already shows a block to answer in this reply; /;

test('show_blocks gives every block an id of its own and builds the fallback text once', () => {
  const shown = prepareShowBlocks({ blocks: [poll, { type: 'stat', label: 'Open', value: '3' }], title: 'Plan' });
  assert.ok(shown.ok);
  const ids = shown.payload.blocks.map((block) => (block as { id: string }).id);
  assert.equal(ids.length, 2);
  assert.ok(ids.every((id) => /^cb-[0-9a-f-]{36}$/.test(id)));
  assert.notEqual(ids[0], ids[1]);
  assert.deepEqual(shown.payload.blocks.map(({ id: _id, ...content }: any) => content), [poll, { type: 'stat', label: 'Open', value: '3' }]);
  assert.equal(shown.payload.title, 'Plan');
  assert.equal(shown.payload.fallbackText, 'Plan\n\nWhich day?\n- Mon\n- Tue\n\nOpen: 3');
  assert.equal(shown.text, 'Showed 2 blocks to the user. Their answer arrives as their next message; end your turn and wait for it.');
});

test('blocks with nothing to answer only report that they were shown', () => {
  const shown = prepareShowBlocks({ blocks: [{ type: 'stat', label: 'Open', value: '3' }] });
  assert.ok(shown.ok);
  assert.equal('title' in shown.payload, false);
  assert.equal(shown.text, 'Showed 1 block to the user.');
});

test('a refused call tells the agent which field or rule is wrong', () => {
  const shown = prepareShowBlocks({ blocks: [{ type: 'poll', question: 'Q', options: ['one'] }] });
  assert.ok(!shown.ok);
  assert.match(shown.error, /^show_blocks failed: blocks\[0\]: This poll block is not valid: options needs at least 2 items\./);
  const twice = prepareShowBlocks({ blocks: [poll, { type: 'actions', buttons: [{ label: 'Go', prompt: 'go' }] }] });
  assert.ok(!twice.ok);
  assert.equal(twice.error, 'show_blocks failed: blocks[0] and blocks[1] each ask for an answer; a reply asks for one answer at a time: '
    + 'show one form, poll, choice or actions block, end your turn, and ask the next after the user answers');
});

test("a turn's reply shows one block to answer across its calls", () => {
  const session = {};
  const turn = { session, turnId: 'turn-1' };
  // A refused call and figures ask nothing.
  assert.ok(!prepareShowBlocks({ blocks: [{ type: 'poll', question: 'Q', options: ['one'] }] }, turn).ok);
  assert.ok(prepareShowBlocks(stats, turn).ok);
  assert.ok(prepareShowBlocks({ blocks: [poll] }, turn).ok);
  const again = prepareShowBlocks({ blocks: [poll] }, turn);
  assert.ok(!again.ok);
  assert.match(again.error, ALREADY_ASKS);
  assert.ok(prepareShowBlocks(stats, turn).ok);
  // Another session's turn, a call outside a turn and the next turn may ask.
  assert.ok(prepareShowBlocks({ blocks: [poll] }, { session: {}, turnId: 'turn-1' }).ok);
  assert.ok(prepareShowBlocks({ blocks: [poll] }, { session, turnId: null }).ok);
  assert.ok(prepareShowBlocks({ blocks: [poll] }, { session, turnId: 'turn-2' }).ok);
});

test('the MCP and Pi tools each hold a turn to one block to answer', async (t) => {
  let turnId = '';
  const getActivePageTurnAttribution = () => ({ turnId, assistantId: `a-${turnId}` });
  const slot = {
    slotId: 'slot', nodeId: null, workspaceId: null, ownerUserId: null, parentChatId: '__pending__', cwd: os.tmpdir(),
    exposedToolNames: new Set(['show_blocks']), getActivePageTurnAttribution,
  };
  const mcpTool = (buildMcpServerForSlot(slot as never) as any)._registeredTools.show_blocks;

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-show-blocks-'));
  t.after(() => {
    __resetRuntimeDeps();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  configureRuntimeDeps({
    historyStore: { getNode: () => null, listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null } as any,
    agentConfig: { getAgentConfig: () => ({ runtime: 'pi', provider: 'x', modelByRuntime: {}, reasoningByRuntime: {} }), resolveModel: () => '', resolveReasoning: () => undefined } as any,
    dataDir,
  });
  const { Type } = await loadPiTypebox();
  const piTool = buildPiTools({
    bridge: {} as any, cwd: dataDir, parentChatId: 'p', workspaceId: null, enableFollowUps: false,
    imageQuota: { usedBytes: 0, limitBytes: 1 } as any, seenPaths: new Set<string>(), Type,
    owner: chatOwner('n'), emitImage: () => {}, getActivePageTurnAttribution,
  }).find((tool: any) => tool.name === 'show_blocks');

  const calls = { mcp: (args: unknown) => mcpTool.handler(args, {}), pi: (args: unknown) => piTool.execute('call', args) };
  for (const [name, call] of Object.entries(calls)) {
    turnId = `${name}-turn-1`;
    assert.notEqual((await call({ blocks: [poll] })).isError, true, name);
    const again = await call({ blocks: [poll] });
    assert.equal(again.isError, true, name);
    assert.match(again.content[0].text, ALREADY_ASKS);
    turnId = `${name}-turn-2`;
    assert.notEqual((await call({ blocks: [poll] })).isError, true, name);
  }
});
