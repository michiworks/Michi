import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AgentRunInvocationMode, AgentRunWaitingReason, type AgentRunDtoV1, type AgentRunInteractionDtoV1,
} from 'michi-shared';
import type { AgentRunCoordinator } from '../src/agents/runs/agentRunCoordinator';
import type { AgentRunWatchCoordinator } from '../src/agents/runs/agentRunWatchCoordinator';
import { AgentRunApiService } from '../src/routes/agentRuns';
import { AgentRunsRepository } from '../src/services/agentRunsRepository';

test('the user API rejects delegated permission answers and forwards other input', async (t) => {
  const run = { id: 'run', invocationMode: AgentRunInvocationMode.Delegated, parentNodeId: 'chat', parentRunId: null,
    waitingReason: AgentRunWaitingReason.Permission } as AgentRunDtoV1;
  const interaction: AgentRunInteractionDtoV1 = { version: 1, id: 'ask', runId: 'run', attemptId: 'attempt',
    kind: 'permission', status: 'pending', request: 'Run tests', response: null, createdAt: 1, resolvedAt: null };
  const repository = new AgentRunsRepository();
  t.mock.method(repository, 'getRun', (owner: string, id: string) => owner === 'owner' && id === run.id ? run : null);
  t.mock.method(repository, 'getInteraction', (owner: string, id: string) => owner === 'owner' && id === interaction.id ? interaction : null);
  t.mock.method(repository, 'listInteractions', () => [interaction]);
  const input = t.mock.fn<AgentRunCoordinator['input']>(async () => true);
  const respondInteraction = t.mock.fn<AgentRunCoordinator['respondInteraction']>(async () => interaction);
  const service = new AgentRunApiService({ input, respondInteraction } as unknown as AgentRunCoordinator, repository, {} as AgentRunWatchCoordinator);
  const send = (text: string) => service.input('owner', run.id, { version: 1, text, mode: 'queued', expectedAttemptId: 'attempt' }, 'input-op');
  const respond = (decision: string) => service.respond('owner', run.id, interaction.id,
    { version: 1, response: { decision, answeredBy: { kind: 'parent_agent' } } }, 'answer-op');

  for (const answer of ['allow', 'deny', 'ALLOW_ALWAYS', ' yes ']) {
    await assert.rejects(send(answer), /automatically/);
    await assert.rejects(respond(answer), /automatically/);
  }
  run.waitingReason = AgentRunWaitingReason.ParentInput;
  run.activeAttemptId = interaction.attemptId;
  await assert.rejects(send('allow_once'), /automatically/);
  assert.equal(input.mock.callCount(), 0);
  assert.equal(respondInteraction.mock.callCount(), 0);
  const answersPermission = () => input.mock.calls.at(-1)?.arguments[4];
  assert.equal(await send('Use the saved test report.'), true);
  assert.equal(answersPermission(), false);

  for (const kind of [AgentRunWaitingReason.UserInput, AgentRunWaitingReason.Context, AgentRunWaitingReason.ParentInput]) {
    run.waitingReason = kind;
    interaction.kind = kind;
    assert.equal(await send('yes'), true);
    assert.equal(await service.respond('owner', run.id, 'ask', { version: 1, response: { text: 'release' } }, 'reply-op'), interaction);
  }
  // A specific response is checked against its stored interaction, including one absent from the Run's current waiting reason.
  interaction.kind = 'permission';
  await assert.rejects(respond('allow'), /automatically/);
  assert.equal(await service.respond('owner', 'another-run', 'ask', { version: 1, response: 'allow' }, 'bad-run'), null);
  assert.equal(await service.respond('another-owner', run.id, 'ask', { version: 1, response: 'allow' }, 'bad-owner'), null);

  run.waitingReason = AgentRunWaitingReason.Permission;
  run.workflowRunId = 'script';
  assert.equal(await respond('deny'), interaction);
  assert.equal(await send('deny'), true);
  assert.equal(answersPermission(), true);
  delete run.workflowRunId;
  run.parentNodeId = null;
  run.invocationMode = AgentRunInvocationMode.Manual;
  assert.equal(await respond('allow'), interaction);
  assert.equal(await send('allow'), true);
  assert.equal(answersPermission(), true);
});
