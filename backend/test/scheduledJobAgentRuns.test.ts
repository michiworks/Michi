/**
 * Settings › Background › Agents in scheduled runs: a scheduled job's
 * turn (its own, Michi's continuation of it, or a Resume, Continue or Retry
 * the user sent of it) starts subagents only as the setting says. Off (the
 * default) refuses them at every entry; Ask asks for each one where the user
 * sent the turn and refuses where nobody is watching; Allowed leaves them to
 * the chat. The user's own turns in a job's thread are left alone.
 * Temp MICHI_DATA_DIR and config dir per file (isolateUserDirs preload).
 */

import './isolatedConfigDir';
import { after, before, beforeEach, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentRunStatus, type ScheduledJobAgentRuns } from 'michi-shared';
import { createNativeSubagentPolicy } from '../src/agents/nativeSubagentPolicy';
import { chatOwner } from '../src/agents/ownerMapping';
import { forcedChatDecision } from '../src/agents/permissionPolicy';
import { createAgentRunToolBridge } from '../src/agents/runToolBridge';
import { __resetRuntimeToolApprovals, taintedMichiToolGate } from '../src/agents/taintedToolGate';
import type { AgentRunCaller } from '../src/agents/agentRunInvocation';
import { closeDb, getDb, initDb } from '../src/services/db';
import {
  SCHEDULED_SUBAGENT_ASK_REASON, runningTurnAgentRuns, scheduledTurnAgentRuns, scheduledTurnAgentRunsForMessage,
} from '../src/services/scheduledJobs/agentRuns';
import { updateScheduledJobSettings } from '../src/services/scheduledJobs/settings';
import { spawnRefusal } from '../src/services/spawnChild';

const WS = 'ws-a';
const CHAT = 'n-job';

let seq = 0;

/** A turn of the chat whose user message carries `metadata`; `active` makes it the running one. */
function turn(turnId: string, metadata: Record<string, unknown> | null, active = false): string {
  const messageId = `u-${turnId}`;
  getDb().prepare('INSERT INTO messages (id, node_id, role, content, seq, metadata) VALUES (?, ?, \'user\', \'\', ?, ?)')
    .run(messageId, CHAT, ++seq, metadata ? JSON.stringify(metadata) : null);
  getDb().prepare(`INSERT INTO turns (turn_id, node_id, user_message_id, assistant_message_id, status, started_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(turnId, CHAT, messageId, `a-${turnId}`, active ? 'active' : 'completed', seq, seq);
  return messageId;
}

function running(turnId: string): void {
  getDb().prepare("UPDATE turns SET status = CASE WHEN turn_id = ? THEN 'active' ELSE 'completed' END WHERE node_id = ?").run(turnId, CHAT);
}

function setting(agentRuns: ScheduledJobAgentRuns): void {
  updateScheduledJobSettings({ agentRuns });
}

let job: string;
before(() => {
  closeDb();
  initDb();
  getDb().exec(`INSERT INTO workspaces (id, name, owner_user_id, created_at, updated_at) VALUES ('${WS}', 'A', NULL, 1, 1);
    INSERT INTO nodes (id, workspace_id, kind) VALUES ('${CHAT}', '${WS}', 'chat');`);
  job = turn('t-job', { scheduledJobId: 'job-1' });
  const own = turn('t-own', null);
  turn('t-resume', { redoes: { messageId: job } });
  turn('t-auto', { autoContinue: { n: 1, of: 3, reason: 'limit', fromTurnId: 't-job' } });
  turn('t-resume-auto', { autoContinue: { n: 1, of: 3, reason: 'limit', fromTurnId: 't-resume' } });
  turn('t-retry-own', { redoes: { messageId: own } });
  turn('t-redo-missing', { redoes: { messageId: 'u-gone' } });
  turn('t-retry-job', { redoes: { messageId: 'u-replaced', scheduledJobId: 'job-1' } });
});
beforeEach(() => {
  setting('off');
  __resetRuntimeToolApprovals();
});
after(() => closeDb());

describe('which turns are a scheduled job\'s', () => {
  test('the scheduled turn and Michi\'s continuation of it are unattended; a Resume of it and what continues that are the user\'s', () => {
    assert.deepEqual(scheduledTurnAgentRuns(CHAT, 't-job'), { jobId: 'job-1', attended: false, decision: 'refuse', setting: 'off' });
    assert.deepEqual(scheduledTurnAgentRuns(CHAT, 't-auto'), { jobId: 'job-1', attended: false, decision: 'refuse', setting: 'off' });
    assert.deepEqual(scheduledTurnAgentRuns(CHAT, 't-resume'), { jobId: 'job-1', attended: true, decision: 'refuse', setting: 'off' });
    assert.equal(scheduledTurnAgentRuns(CHAT, 't-resume-auto')?.attended, true);
    // A Retry replaced the job's message, so it names the job itself.
    assert.deepEqual(scheduledTurnAgentRuns(CHAT, 't-retry-job'), { jobId: 'job-1', attended: true, decision: 'refuse', setting: 'off' });
  });

  test('the user\'s own turns, a retry of one, a redo of a message that is gone and an unknown turn are no job\'s', () => {
    for (const turnId of ['t-own', 't-retry-own', 't-redo-missing', 't-none']) assert.equal(scheduledTurnAgentRuns(CHAT, turnId), null, turnId);
  });

  test('a turn about to start is read from its message', () => {
    assert.equal(scheduledTurnAgentRunsForMessage(CHAT, { scheduledJobId: 'job-1' })?.decision, 'refuse');
    assert.equal(scheduledTurnAgentRunsForMessage(CHAT, { redoes: { messageId: job } })?.attended, true);
    assert.equal(scheduledTurnAgentRunsForMessage(CHAT, {}), null);
    assert.equal(scheduledTurnAgentRunsForMessage(CHAT, undefined), null);
  });
});

describe('the setting', () => {
  test('Off refuses every job turn; Ask asks only where the user sent it; Allowed allows', () => {
    const decisions = (value: ScheduledJobAgentRuns) => {
      setting(value);
      return ['t-job', 't-auto', 't-resume'].map((turnId) => scheduledTurnAgentRuns(CHAT, turnId)?.decision);
    };
    assert.deepEqual(decisions('off'), ['refuse', 'refuse', 'refuse']);
    assert.deepEqual(decisions('ask'), ['refuse', 'refuse', 'ask']);
    assert.deepEqual(decisions('allow'), ['allow', 'allow', 'allow']);
  });

  test('the running turn is the one asked about', () => {
    running('t-job');
    assert.equal(runningTurnAgentRuns(CHAT)?.decision, 'refuse');
    running('t-own');
    assert.equal(runningTurnAgentRuns(CHAT), null);
  });
});

describe('every entry follows it', () => {
  test('branch chats (spawn_branches, spawn_agent surface thread) are refused in a refused job turn only', () => {
    running('t-job');
    assert.match(spawnRefusal({ parentChatId: CHAT, requested: 1 }) ?? '', /Subagents are off in scheduled jobs/);
    setting('ask');
    assert.match(spawnRefusal({ parentChatId: CHAT, requested: 1 }) ?? '', /nobody is watching it/);
    setting('allow');
    assert.equal(spawnRefusal({ parentChatId: CHAT, requested: 1 }), null);
    setting('off');
    running('t-own');
    assert.equal(spawnRefusal({ parentChatId: CHAT, requested: 1 }), null);
  });

  test('Claude\'s own Agent/Task is refused in a refused job turn, even with Agent Runs off', () => {
    const policy = createNativeSubagentPolicy({ isEnabled: () => false });
    running('t-job');
    const refused = policy(chatOwner(CHAT));
    assert.equal(refused.mode, 'redirect');
    assert.match(refused.mode === 'redirect' ? refused.message : '', /Do the work yourself in this turn/);
    running('t-own');
    assert.deepEqual(policy(chatOwner(CHAT)), { mode: 'allow' });
    setting('allow');
    running('t-job');
    assert.deepEqual(policy(chatOwner(CHAT)), { mode: 'allow' });
  });

  test('Ask forces a card for each start in a Resume the user sent, whatever the mode; nothing else is forced', () => {
    setting('ask');
    running('t-resume');
    const owner = chatOwner(CHAT);
    assert.equal(forcedChatDecision(owner, 'spawn_agent', { input: { taskClass: 'research', task: 'x' } }, true, true)?.reason, SCHEDULED_SUBAGENT_ASK_REASON);
    assert.equal(forcedChatDecision(owner, 'spawn_branches', { input: {} }, false, false)?.decision, 'ask');
    assert.equal(forcedChatDecision(owner, 'Agent', { input: { prompt: 'x' } }, true, false)?.decision, 'ask');
    assert.equal(forcedChatDecision(owner, 'Read', { input: { file_path: '/tmp/x' } }, true, false), null);
    // Unattended, the tool refuses instead of asking.
    running('t-job');
    assert.equal(forcedChatDecision(owner, 'spawn_agent', { input: {} }, true, true), null);
    setting('allow');
    running('t-resume');
    assert.equal(forcedChatDecision(owner, 'spawn_agent', { input: {} }, true, true), null);
  });

  test('Ask asks at the MCP dispatch too (Codex), once per call the runtime gate did not approve', () => {
    setting('ask');
    running('t-resume');
    assert.deepEqual(taintedMichiToolGate(CHAT, 'spawn_agent', {}), { kind: 'ask', reason: SCHEDULED_SUBAGENT_ASK_REASON });
    assert.deepEqual(taintedMichiToolGate(CHAT, 'mcp____michi_internal____spawn_branches', {}), { kind: 'ask', reason: SCHEDULED_SUBAGENT_ASK_REASON });
    running('t-own');
    assert.deepEqual(taintedMichiToolGate(CHAT, 'spawn_agent', {}), { kind: 'run' });
  });

  test('spawn_agent refuses a headless Run in a refused job turn, and starts one otherwise', async () => {
    const spawned: unknown[] = [];
    const caller: AgentRunCaller = { kind: 'conversation', ownerUserId: 'local-user', workspaceId: WS, parentNodeId: CHAT };
    const bridgeFor = (turnId: string) => createAgentRunToolBridge({
      caller,
      activeTurns: { resolve: () => ({ turnId, messageId: `u-${turnId}`, toolCallId: null }) },
      definitions: { discoverEnabled: () => [] },
      coordinator: {
        events: { subscribeAll: () => () => {} },
        async spawn(input: any) {
          spawned.push(input);
          return { id: 'run-1', effectiveDefinition: input.ephemeralDefinition, definitionId: null, definitionRevision: null, task: input.task, status: AgentRunStatus.Queued } as never;
        },
        async start() { return null; },
      } as never,
      repository: { listRuns: () => [] } as never,
      watches: { watchSpawnedRun: () => null } as never,
    });
    const args = { ephemeralDefinition: { name: 'helper', runtimeProfile: { runtimeId: 'codex' } }, task: 'Read the README.' };
    await assert.rejects(bridgeFor('t-job').invoke('spawn_agent', args), /Subagents are off in scheduled jobs/);
    assert.equal(spawned.length, 0);
    await bridgeFor('t-own').invoke('spawn_agent', args);
    assert.equal(spawned.length, 1);
    setting('allow');
    await bridgeFor('t-job').invoke('spawn_agent', args);
    assert.equal(spawned.length, 2);
  });
});
