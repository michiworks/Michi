import { describe, expect, it } from 'vitest';
import { applyTurnEvent, createDurableTurn, type PlanEntry } from 'michi-shared';
import { mapMessageRow } from './chatHydration';
import { projectAssistantStreamEvent } from './assistantBlocks';

const plan: PlanEntry[] = [
  { content: 'Write tests', priority: 'medium', status: 'completed' },
  { content: 'Implement tool', priority: 'medium', status: 'in_progress' },
];

/** Durable projection -> stored metadata -> hydration, as the backend and frontend do it. */
function roundTrip(entries: PlanEntry[]) {
  let turn = createDurableTurn({ turnId: 't', assistantId: 'a', nodeId: 'n', workspaceId: 'w', displayUserText: 'q', startedAt: 1 });
  turn = applyTurnEvent(turn, { event: 'chunk', data: { text: 'Answer', seq: 1 } });
  turn = applyTurnEvent(turn, { event: 'plan', data: { entries: plan, seq: 2 } });
  turn = applyTurnEvent(turn, { event: 'plan', data: { entries, seq: 3 } });
  const durable = turn.assistantMessage;
  const hydrated = mapMessageRow({ id: 'a', role: 'assistant', content: 'Answer', blocks: JSON.stringify(durable.blocks),
    metadata: JSON.stringify({ ...durable.metadata, plan: durable.plan }) });
  return { durable, hydrated };
}

describe('plan persistence', () => {
  it('hydrates the latest plan', () => {
    const { durable, hydrated } = roundTrip(plan);
    expect(durable.plan).toEqual(plan);
    expect(hydrated.plan).toEqual(plan);
  });

  it('keeps a cleared plan', () => {
    const { durable, hydrated } = roundTrip([]);
    expect(durable.plan).toEqual([]);
    expect(hydrated.plan).toEqual([]);
  });

  it('a live plan event replaces the message plan, including with an empty list', () => {
    const message = mapMessageRow({ id: 'a', role: 'assistant', content: 'Answer', metadata: JSON.stringify({ plan }) });
    const cleared = projectAssistantStreamEvent(message, 'w', { event: 'plan', data: { entries: [] } });
    expect(cleared.plan).toEqual([]);
  });
});
