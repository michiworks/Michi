import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { ChatHub } from '../src/agents/chatHub';
import { configureBotTurns, type BotTurnPort } from '../src/agents/botTurnPort';
import type { AgentSession, AgentTurnInput } from '../src/agents/types';
import type { NormalizedEvent } from '../src/services/chatEvents';
import { chatOwner } from './helpers/owners';

/** Where a turn meets the Bots' work (agents/botTurnPort.ts), in both of the hub's turn paths. */
afterEach(() => configureBotTurns(null));

const sent: Array<AgentTurnInput | undefined> = [];
function session(id: string, end = 'end_turn'): AgentSession {
  return {
    id, owner: chatOwner(id), runtimeId: 'fake', getHistory: () => [], getPendingAssistant: () => undefined, cancel() {},
    async *send(_text: string, input?: AgentTurnInput) {
      sent.push(input);
      if (end === 'throw') throw new Error('runtime failed');
      yield { kind: 'turn_end', stopReason: end } as NormalizedEvent;
    },
  } as AgentSession;
}
function hub(memoryInjector: unknown = null): ChatHub {
  sent.length = 0;
  return new ChatHub({ retentionMs: 1, titleGenerator: null, workspaceIdForNode: () => 'ws', lookupDurableTurn: () => null, pageManifestBuilder: () => '',
    memoryInjector: memoryInjector as never, instructionsInjector: null, delegationInjector: null, persistence: { begin() {}, checkpoint() {}, finalize() {} } });
}
const port = (delivered: string[]): BotTurnPort => ({
  begin: () => false, event() {},
  context: turn => turn.nodeId === 'ordinary' ? null : { text: 'HEADER', delivered() { delivered.push(turn.turnId); } },
});

for (const requested of [false, true]) {
  for (const end of ['end_turn', 'error', 'cancel', 'cancelled', 'throw'] as const) {
    test(`${requested ? 'requested self' : 'ordinary'} turn carries a Bot's header; delivery with ${end}`, async () => {
      const delivered: string[] = [], chat = hub();
      configureBotTurns(port(delivered));
      const args = { chatId: 'main', nodeId: 'main', text: 'wake', ownerUserId: 'owner', session: session('main', end) };
      const started = requested ? await chat.startRequestedSelfTurn({ ...args, turnId: `requested-${end}` }) : await chat.startTurn(args);
      await started.done;
      assert.match(sent[0]?.instructionsContext ?? '', /HEADER/);
      assert.equal(delivered.length, end === 'end_turn' ? 1 : 0);
    });
  }
}

test('an ordinary conversation gets no header in either path, with and without the port', async () => {
  for (const installed of [true, false]) {
    const chat = hub();
    configureBotTurns(installed ? port([]) : null);
    const args = { chatId: 'ordinary', nodeId: 'ordinary', ownerUserId: 'owner', text: 'hello', session: session('ordinary') };
    await (await chat.startTurn(args)).done;
    await (await chat.startRequestedSelfTurn({ ...args, turnId: 'request' })).done;
    assert.deepEqual(sent.map(input => input?.instructionsContext), [undefined, undefined]);
  }
});

test('a Bot\'s turns carry Michi Memory beside the header', async () => {
  const chat = hub({ prepare: (request: { nodeId: string }) => ({ text: `MEMORY for ${request.nodeId}`, delivered() {} }), forget() {} });
  configureBotTurns(port([]));
  const args = { chatId: 'main', nodeId: 'main', ownerUserId: 'owner', text: 'hello', session: session('main') };
  await (await chat.startTurn(args)).done;
  await (await chat.startRequestedSelfTurn({ ...args, turnId: 'wake' })).done;
  assert.deepEqual(sent.map(input => input?.memoryContext), ['MEMORY for main', 'MEMORY for main']);
});

test('bookkeeping that fails neither fails the turn nor hides its events', async () => {
  const chat = hub();
  configureBotTurns({ begin: () => false, context: () => null, event() { throw new Error('database is locked'); } });
  const started = await chat.startTurn({ chatId: 'main', nodeId: 'main', ownerUserId: 'owner', text: 'hello', session: session('main') });
  await started.done;
  assert.equal(sent.length, 1);
});
