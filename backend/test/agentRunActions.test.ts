import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import express from 'express';
import {
  AgentDefinitionStatus,
  AgentRunCompletionMode,
  AgentRunEventType,
  AgentRunInvocationMode,
  edgeRowId,
  AgentRunStatus,
  type EffectiveAgentDefinitionV1,
  type RuntimeProfileV1,
} from 'michi-shared';
import { closeDb, getDb, initDb } from '../src/services/db';
import { ChatHub } from '../src/agents/chatHub';
import { AgentRunEventBus } from '../src/agents/runs/agentRunEventBus';
import type { AgentRunCoordinator } from '../src/agents/runs/agentRunCoordinator';
import { agentRunChatTurnId } from '../src/services/agentRunChatIdentity';
import { peekLiveSession, clearAllSessions } from '../src/agents/sessionRegistry';
import { persistResumeBinding } from '../src/services/persistResumeBinding';
import { rebuildInheritance } from '../src/services/sessionRestore';
import { getNode, recoverInterruptedTurns, trimNode } from '../src/services/dbRepository';
import { listInterruptedTurns } from '../src/services/interruptedTurns';
import { structureEvents } from '../src/services/structureEvents';
import { AgentRunActionsService } from '../src/services/agentRunActions';
import { AgentRunsRepository, type CreateAgentRunInput } from '../src/services/agentRunsRepository';
import { mountAgentRunActionRoutes } from '../src/routes/agentRunActions';

const HASH = 'a'.repeat(64);
const definition: EffectiveAgentDefinitionV1 = {
  version: 1,
  name: 'Ephemeral Researcher',
  description: 'Researches durable state',
  instructions: 'Inspect the selected evidence carefully.',
  runtimeProfile: { version: 1, runtimeId: 'pi' },
  fallbackChain: [],
  capabilitySnapshot: { version: 1, entries: [] },
  permissionPolicy: {
    version: 1, preset: 'research', categories: {}, maxDelegationDepth: 1,
    maxConcurrentRuns: 2, maxWallTimeMs: 60_000, maxAttempts: 2,
  },
  contextPolicy: {
    version: 1, includeWorkspaceInstructions: true, allowMessageContext: true,
    allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 20_000,
  },
};

let tmpDir: string;
let idCounts: Record<string, number>;
let server: ReturnType<typeof express.application.listen> | null;

function runInput(operationId: string, parentNodeId: string | null): CreateAgentRunInput {
  return {
    operationId, ownerUserId: 'owner-a', workspaceId: 'ws-a', definitionId: null,
    definitionRevision: null, effectiveDefinition: definition,
    invocationMode: parentNodeId ? AgentRunInvocationMode.Delegated : AgentRunInvocationMode.Manual,
    completionMode: AgentRunCompletionMode.Detach,
    parentRunId: null, parentAttemptId: null, parentNodeId,
    parentTurnId: parentNodeId ? 'turn-parent' : null,
    parentMessageId: parentNodeId ? 'message-parent' : null,
    parentToolCallId: null, task: 'Check the lease implementation',
    contextManifest: { version: 1, entries: [], assembledAt: 1, estimatedChars: 0 },
    expectedResult: null,
    executionEnvironment: {
      version: 1, kind: 'shared_workspace', cwd: '/tmp/ws-a', sourceWorkspaceId: 'ws-a',
      snapshotHash: HASH, createdAt: 1,
    },
    expiresAt: null,
    initialEvent: { type: AgentRunEventType.Assistant, payload: { text: 'Transcript evidence' } },
  };
}

const request = { version: 1 as const, workspaceId: 'ws-a' };
let hub: ChatHub;
let events: AgentRunEventBus;
let repository: AgentRunsRepository;
let control: AgentRunCoordinator;
let cancelled: string[];

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-agent-run-chat-'));
  process.env.MICHI_DATA_DIR = tmpDir;
  closeDb(); initDb(); idCounts = {}; server = null; cancelled = [];
  getDb().prepare("INSERT INTO workspaces (id,name,owner_user_id,created_at,updated_at) VALUES ('ws-a','A','owner-a',1,1),('ws-b','B','owner-b',1,1)").run();
  getDb().prepare("INSERT INTO trees (id,workspace_id,root_node_id,last_active_at,created_at) VALUES ('tree-parent','ws-a','parent-node',1,1)").run();
  getDb().prepare("INSERT INTO nodes (id,workspace_id,tree_id,kind,title,status,created_at) VALUES ('parent-node','ws-a','tree-parent','chat','Parent','idle',1)").run();
  getDb().prepare("INSERT INTO messages (id,node_id,role,content,seq,created_at) VALUES ('message-parent','parent-node','assistant','Parent answer',0,1)").run();
  getDb().prepare("INSERT INTO turns (turn_id,node_id,assistant_message_id,status,last_seq,started_at,updated_at) VALUES ('turn-parent','parent-node','message-parent','completed',0,1,1)").run();
  repository = new AgentRunsRepository();
  events = new AgentRunEventBus();
  control = { events, cancel: async (_owner: string, id: string) => { cancelled.push(id); return true; } } as unknown as AgentRunCoordinator;
  hub = new ChatHub({ retentionMs: 1, titleGenerator: null, memoryInjector: null,
    pageManifestBuilder: () => { throw new Error('A mirrored turn must not prepare a prompt'); } });
});
afterEach(async () => {
  hub.prepareForShutdown(); clearAllSessions();
  if (server) await new Promise<void>(resolve => server!.close(() => resolve()));
  closeDb(); fs.rmSync(tmpDir, { recursive: true, force: true }); mock.restoreAll();
});
function actions() {
  return new AgentRunActionsService({ runs: repository, chat: { hub, coordinator: control },
    nextId: kind => `${kind}-${idCounts[kind] = (idCounts[kind] ?? 0) + 1}` });
}
function end(runId: string, status = AgentRunStatus.Completed) {
  getDb().prepare('UPDATE agent_runs SET status=?, completed_at=? WHERE id=?').run(status, Date.now(), runId);
}
async function settled(nodeId: string) { await hub.whenTurnSettled(agentRunChatTurnId(nodeId)); }

describe('Open as chat', () => {
  test('opens the complete ended Run as one ordinary turn, deduplicates windows and survives a new service', async () => {
    const run = repository.createRun({ ...runInput('open', 'parent-node'), title: 'Check leases' }); end(run.id);
    const before = repository.getRun('owner-a', run.id);
    const service = actions();
    const [first, second] = await Promise.all([service.openAsChat('owner-a', run.id, request, 'a'), service.openAsChat('owner-a', run.id, request, 'b')]);
    await settled(first.nodeId);
    assert.equal(first.nodeId, second.nodeId); assert.equal(first.created, true); assert.equal(second.created, false);
    assert.equal((await actions().openAsChat('owner-a', run.id, request, 'c')).nodeId, first.nodeId);
    const node = getNode(first.nodeId)!;
    assert.equal(node.title, 'Check leases'); assert.equal(node.composer_draft, null);
    assert.equal(node.acp_session_id, null); assert.equal(node.external_session_id, null);
    assert.equal(peekLiveSession(first.nodeId), undefined);
    assert.equal(first.parentNodeId, 'parent-node');
    const rows = getDb().prepare('SELECT role,content,metadata FROM messages WHERE node_id=? ORDER BY seq').all(first.nodeId) as Array<{role:string;content:string;metadata:string}>;
    assert.deepEqual(rows.map(row => [row.role, row.content]), [['user', run.task], ['assistant', 'Transcript evidence']]);
    assert.deepEqual(JSON.parse(rows[0].metadata).startedFrom, { kind:'thread', fromNodeId:'parent-node', fromTitle:'Parent', agentRun:true });
    assert.deepEqual(repository.getRun('owner-a', run.id), before);
    assert.equal(getDb().prepare('SELECT id FROM edges WHERE target_node_id=?').get(first.nodeId)?.id, edgeRowId('branch','parent-node',first.nodeId));
    assert.equal(getDb().prepare('SELECT completion_seq FROM turns WHERE node_id=?').get(first.nodeId)?.completion_seq, null);
  });

  test('deleting the linked conversation permits recreation even with the same idempotency key', async () => {
    const run = repository.createRun(runInput('delete', null)); end(run.id);
    const first = await actions().openAsChat('owner-a', run.id, request, 'same'); await settled(first.nodeId);
    getDb().prepare('UPDATE nodes SET deleted_at=2 WHERE id=?').run(first.nodeId);
    const second = await actions().openAsChat('owner-a', run.id, request, 'same'); await settled(second.nodeId);
    assert.notEqual(first.nodeId, second.nodeId); assert.equal(second.created, true); assert.equal(second.parentNodeId, null);
  });

  test('a running view holds the chat and shutdown detaches it without cancelling or changing the Run', async () => {
    const run = repository.createRun(runInput('running', 'parent-node'));
    getDb().prepare("UPDATE agent_runs SET status='running', started_at=created_at WHERE id=?").run(run.id);
    const opened = await actions().openAsChat('owner-a', run.id, request, 'open');
    assert.equal(hub.isBusy(opened.nodeId), true); assert.equal(hub.holdsSession(opened.nodeId), true);
    hub.prepareForShutdown(); await settled(opened.nodeId);
    assert.deepEqual(cancelled, []); assert.equal(repository.getRun('owner-a', run.id)?.status, 'running');
    recoverInterruptedTurns();
    assert.deepEqual(listInterruptedTurns('owner-a').items, []);
  });

  for (const group of ['trash-test', 'arch-test']) {
    test(`${group}: closing the mirrored chat never cancels its Run`, async () => {
      const run = repository.createRun(runInput(group, 'parent-node'));
      getDb().prepare("UPDATE agent_runs SET status='running', started_at=created_at WHERE id=?").run(run.id);
      const opened = await actions().openAsChat('owner-a', run.id, request, 'open');
      trimNode('ws-a', opened.nodeId, Date.now(), group);
      structureEvents.flush();
      await settled(opened.nodeId);
      assert.deepEqual(cancelled, []);
      assert.equal(repository.getRun('owner-a', run.id)?.status, 'running');
      if (group === 'arch-test') {
        const again = await actions().openAsChat('owner-a', run.id, request, 'again');
        assert.equal(again.nodeId, opened.nodeId);
        assert.equal(again.created, false);
      }
    });
  }

  test('worktree rebuild names the original folder and current application state', async () => {
    const input = runInput('worktree', 'parent-node');
    input.executionEnvironment = { ...input.executionEnvironment, kind:'git_worktree', cwd:'/tmp/run-worktree', baseCommit:'abc' };
    const run = repository.createRun(input); end(run.id);
    const opened = await actions().openAsChat('owner-a', run.id, request, 'open'); await settled(opened.nodeId);
    for (const status of ['pending','applied','discarded']) {
      getDb().prepare('UPDATE agent_runs SET apply_status=? WHERE id=?').run(status,run.id);
      const result = rebuildInheritance({ nodeId: opened.nodeId, row:getNode(opened.nodeId), parentChatId:'parent-node', hasBranchContext:false,userId:'owner-a' });
      assert.match(result.context!, new RegExp(`run-worktree.*${status}`));
      assert.doesNotMatch(result.context!, /Parent answer/);
      assert.equal(result.parentChatId, undefined);
    }
  });

  test('loading the running view saves no native session to resume', async () => {
    const run = repository.createRun(runInput('binding', 'parent-node'));
    getDb().prepare("UPDATE agent_runs SET status='running', started_at=created_at WHERE id=?").run(run.id);
    const opened = await actions().openAsChat('owner-a', run.id, request, 'open');
    await persistResumeBinding(opened.nodeId, peekLiveSession(opened.nodeId)!, { runtimeId: 'pi', modelId: null, providerId: null, reasoning: null }, null);
    assert.equal(getNode(opened.nodeId)?.acp_session_id, null);
    assert.equal(getNode(opened.nodeId)?.fresh_context, 1);
  });

  test('parent Runs and workflow steps resolve to the original conversation', async () => {
    const parent = repository.createRun(runInput('parent-run','parent-node'));
    const attempt = repository.createAttempt({ operationId: 'parent-attempt', ownerUserId: 'owner-a', runId: parent.id, profileIndex: 0, runtimeProfile: definition.runtimeProfile, recoveryEnvelope: null });
    const child = repository.createRun({ ...runInput('child-run',null), invocationMode:AgentRunInvocationMode.Delegated,
      parentRunId:parent.id, parentAttemptId: attempt.id }); end(child.id);
    const opened = await actions().openAsChat('owner-a',child.id,request,'open-child'); await settled(opened.nodeId);
    assert.equal(opened.parentNodeId,'parent-node');
    getDb().prepare(`INSERT INTO multi_model_runs (id,native_id,owner_user_id,workspace_id,caller_node_id,caller_turn_id,status,plan_json,state_json,created_at,updated_at)
      VALUES ('wf','wf','owner-a','ws-a','parent-node','turn-parent','completed','{}','{}',1,1)`).run();
    const step = repository.createRun({ ...runInput('step',null), workflow: { runId: 'wf', effectKey: 'step' } }); end(step.id);
    const workflow = await actions().openAsChat('owner-a',step.id,request,'open-step'); await settled(workflow.nodeId);
    assert.equal(workflow.parentNodeId,'parent-node');
  });

  test('preserves the last actual runtime/model/tier and leaves a Run saved as an agent unchanged', async () => {
    const run = repository.createRun(runInput('profile','parent-node'));
    const profile: RuntimeProfileV1 = { version:1,runtimeId:'claude',modelId:'last-model',serviceTier:'fast' };
    repository.createAttempt({ operationId:'attempt',ownerUserId:'owner-a',runId:run.id,profileIndex:1,runtimeProfile:profile,recoveryEnvelope:null }); end(run.id);
    const opened = await actions().openAsChat('owner-a',run.id,request,'profile'); await settled(opened.nodeId);
    assert.equal(getNode(opened.nodeId)?.runtime_id,'claude'); assert.equal(getNode(opened.nodeId)?.model_id,'last-model');
    assert.equal(getNode(opened.nodeId)?.service_tier,'fast');
    const before = repository.getRun('owner-a',run.id);
    const saved = await actions().saveAsAgent('owner-a',run.id,{...request,name:'Saved'},'save');
    const again = await actions().saveAsAgent('owner-a',run.id,{...request,name:'Saved'},'save');
    assert.equal(saved.definition.status,AgentDefinitionStatus.Draft);
    assert.equal(again.definition.id,saved.definition.id);
    assert.deepEqual(repository.getRun('owner-a',run.id),before);
  });

  test('HTTP contract validates bodies, returns 201/200 and hides cross-owner/workspace ids', async () => {
    const run = repository.createRun(runInput('http','parent-node')); end(run.id);
    const app = express(); app.use(express.json());
    app.use((req: express.Request, _res: express.Response, next: express.NextFunction) => {
      req.user = { id: req.header('x-owner') ?? '', email: 'test@example.invalid' }; next();
    });
    const router = express.Router(); mountAgentRunActionRoutes(router,{actions:actions(),operationId:req=>req.header('Idempotency-Key') ?? 'op'});
    app.use(router); server=app.listen(0,'127.0.0.1'); await once(server,'listening');
    const post = (body:unknown,owner='owner-a',key='op') => fetch(`http://127.0.0.1:${(server!.address() as AddressInfo).port}/agent-runs/${run.id}/open-as-chat`,
      {method:'POST',headers:{'content-type':'application/json','x-owner':owner,'Idempotency-Key':key},body:JSON.stringify(body)});
    assert.equal((await post(request)).status,201); assert.equal((await post(request)).status,200);
    assert.equal((await post(request,'owner-b')).status,404);
    assert.equal((await post({...request,workspaceId:'ws-b'})).status,404);
    assert.equal((await post({version:2,workspaceId:'ws-a'})).status,400);
    assert.equal((await post({version:1})).status,400);
  });
});
