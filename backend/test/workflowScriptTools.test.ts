/**
 * What agents and the UI see of script workflows: propose_workflow and the
 * workflowRunId fields of the pane tools exist only while Settings ›
 * Experimental › Workflows is on (off, the catalog is today's, which the MCP
 * golden pins); the tool answers a refused script with each problem; the
 * plan card's routes require the run's features, its owner and the UI token.
 */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import type { WorkflowRunDtoV1 } from 'michi-shared';
import { listEnabledBuiltinTools } from '../src/agents/builtinTools';
import { proposeWorkflowTool, runWorkflowTool } from '../src/agents/workflowScriptTool';
import { setupWorkflowScriptRunRoutes } from '../src/routes/workflowScripts';
import { scriptWorkflowsFeature } from '../src/services/workflows/featureGate';
import { ScriptWorkflowError } from '../src/services/workflows/service';
import { offerUiTokenToParent } from '../src/services/uiToken';

const ON = { enableScriptWorkflows: true, enableAgentRuns: true };

describe('script workflow tools', () => {
  after(() => { scriptWorkflowsFeature.apply(null); });

  test('off, no tool surface has propose_workflow, run_workflow or workflowRunId; on, they appear without a restart', () => {
    scriptWorkflowsFeature.apply(null);
    const off = listEnabledBuiltinTools();
    assert.equal(off.some((tool) => tool.name === 'propose_workflow' || tool.name === 'run_workflow'), false);
    assert.equal('workflowRunId' in off.find((tool) => tool.name === 'inspect_pane')!.parameters.object, false);
    // Agent Runs must be on too.
    scriptWorkflowsFeature.apply({ enableScriptWorkflows: true });
    assert.equal(listEnabledBuiltinTools().some((tool) => tool.name === 'propose_workflow'), false);

    scriptWorkflowsFeature.apply(ON);
    const on = listEnabledBuiltinTools();
    const propose = on.find((tool) => tool.name === 'propose_workflow');
    assert.ok(propose);
    assert.deepEqual(Object.keys(propose.parameters.object), ['script', 'args']);
    const run = on.find((tool) => tool.name === 'run_workflow');
    assert.ok(run);
    assert.deepEqual(Object.keys(run.parameters.object), ['name', 'args', 'agents', 'limits']);
    for (const name of ['inspect_pane', 'read_pane_output', 'wait_pane']) {
      const tool = on.find((candidate) => candidate.name === name)!;
      assert.match(tool.parameters.object.workflowRunId.description ?? '', /from propose_workflow's result/, name);
      assert.match(tool.description, /a workflow's (run|step)/, name);
    }
    scriptWorkflowsFeature.apply(null);
    assert.deepEqual(listEnabledBuiltinTools(), off, 'off again, the catalog is the one before');
  });

  test('propose_workflow and run_workflow answer a refusal with each problem, and say when the backend has no workflows', async () => {
    const caller = { ownerUserId: 'u', workspaceId: 'w', nodeId: 'n', turnId: null, isAgentRun: false };
    const problems = [{ path: 'meta.uses', message: 'The script calls gate() but meta.uses does not name it', fix: 'Add "gate" to meta.uses' }];
    const ran: unknown[] = [];
    const port = {
      propose: async () => { throw new ScriptWorkflowError('script_invalid', 'bad', 400, problems); },
      run: async (_caller: unknown, args: unknown) => { ran.push(args); throw new ScriptWorkflowError('not_found', 'no such template', 404); },
      refusal: (error: unknown) => error instanceof ScriptWorkflowError ? { code: error.code, message: error.message, ...(error.problems ? { problems: error.problems } : {}) } : null,
    };
    const refused = await proposeWorkflowTool(caller, { script: 'x' }, port);
    assert.equal(refused.isError, true);
    assert.deepEqual(JSON.parse(refused.content[0].text), { status: 'error', code: 'script_invalid', message: 'bad', problems });
    const notFound = await runWorkflowTool(caller, { name: 'nope' }, port);
    assert.deepEqual([notFound.isError, JSON.parse(notFound.content[0].text), ran], [true, { status: 'error', code: 'not_found', message: 'no such template' }, [{ name: 'nope' }]]);
    for (const tool of [proposeWorkflowTool, runWorkflowTool]) {
      assert.equal(JSON.parse((await tool(caller, {}, null)).content[0].text).code, 'unavailable');
    }
  });
});

describe('POST /workflow-scripts/:runId/start|edit|cancel|apply|discard|steps/:key/retry|stop|compare/edit|replace', () => {
  const RUN = { id: 'wfr_0123456789abcdef01234567', status: 'running' } as unknown as WorkflowRunDtoV1;
  const calls: unknown[][] = [];
  let enabled = true;
  let server: Server;
  let base = '';
  let uiToken = '';

  before(async () => {
    offerUiTokenToParent({ send: (message) => { uiToken = (message as { token: string }).token; return true; } });
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { user: { id: unknown } }).user = { id: req.headers['x-user'] }; next(); });
    app.use('/api', setupWorkflowScriptRunRoutes({
      service: {
        isScriptRun: (owner, runId) => enabled && owner === 'alice' && runId === RUN.id,
        retryStep: async (_owner, runId, key) => {
          if (key === 'running') throw new ScriptWorkflowError('refused', 'This step is running', 409);
          calls.push(['retry', runId, key]);
          return RUN;
        },
        stopStep: async (_owner, runId, key) => {
          if (key === 'done') throw new ScriptWorkflowError('refused', 'This step is completed. Only a step that is waiting to start, running or waiting can be stopped', 409);
          calls.push(['stop', runId, key]);
          return RUN;
        },
        compareEdit: async (_owner, runId, input) => {
          if (input.expectedRevision === 1) throw new ScriptWorkflowError('revision_mismatch', 'The script changed since you read it', 409);
          calls.push(['compareEdit', runId, input]);
          return RUN;
        },
        compareReplace: async (_owner, runId, input) => {
          if (input.key === 't1') throw new ScriptWorkflowError('refused', 'Codex · GPT-6.1 is still answering: stop it first, then give it another model', 409);
          calls.push(['compareReplace', runId, input]);
          return RUN;
        },
        start: async (owner, runId, opts) => {
          if (owner !== 'alice' || runId !== RUN.id) throw new ScriptWorkflowError('not_found', 'No such workflow run', 404);
          calls.push(['start', runId, opts]);
          return RUN;
        },
        edit: async (owner, runId, input) => {
          if (owner !== 'alice') throw new ScriptWorkflowError('not_found', 'No such workflow run', 404);
          if (input.script === 'bad') throw new ScriptWorkflowError('script_invalid', 'meta.name: wrong', 400, [{ path: 'meta.name', message: 'wrong', fix: 'Name it' }]);
          calls.push(['edit', runId, input]);
          return RUN;
        },
        cancel: async (owner, runId) => {
          if (owner !== 'alice') throw new ScriptWorkflowError('not_found', 'No such workflow run', 404);
          calls.push(['cancel', runId]);
          return RUN;
        },
        changes: async (owner, runId, action) => {
          if (owner !== 'alice') throw new ScriptWorkflowError('not_found', 'No such workflow run', 404);
          if (action === 'discard') throw new ScriptWorkflowError('not_ended', 'Its changes can be applied or discarded once the workflow ends', 409);
          calls.push([action, runId]);
          return RUN;
        },
      },
    }));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  });
  after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const post = async (path: string, body: unknown, user = 'alice', token = uiToken) => {
    const res = await fetch(`${base}${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-user': user, 'x-michi-ui-token': token }, body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() as Record<string, unknown> };
  };

  test('Start and edit reach the service for the owner; problems come back with the 400', async () => {
    assert.deepEqual(await post(`/workflow-scripts/${RUN.id}/start`, { expectedRevision: 2 }), { status: 200, body: { run: RUN } });
    assert.deepEqual(calls.at(-1), ['start', RUN.id, { expectedRevision: 2 }]);
    assert.equal((await post(`/workflow-scripts/${RUN.id}/edit`, { script: 'export const meta = {}' })).status, 200);
    assert.deepEqual(calls.at(-1), ['edit', RUN.id, { script: 'export const meta = {}', expectedRevision: undefined }]);
    assert.deepEqual(await post(`/workflow-scripts/${RUN.id}/edit`, { script: 'bad' }),
      { status: 400, body: { error: 'meta.name: wrong', code: 'script_invalid', problems: [{ path: 'meta.name', message: 'wrong', fix: 'Name it' }] } });
    assert.equal((await post(`/workflow-scripts/${RUN.id}/edit`, {})).status, 400);
    assert.equal((await post(`/workflow-scripts/${RUN.id}/start`, { expectedRevision: 'x' })).status, 400);
  });

  test('Cancel, and Apply and Discard of the changes, reach the service; its refusal comes back', async () => {
    assert.deepEqual(await post(`/workflow-scripts/${RUN.id}/cancel`, {}), { status: 200, body: { run: RUN } });
    assert.deepEqual(calls.at(-1), ['cancel', RUN.id]);
    assert.deepEqual(await post(`/workflow-scripts/${RUN.id}/apply`, {}), { status: 200, body: { run: RUN } });
    assert.deepEqual(calls.at(-1), ['apply', RUN.id]);
    assert.deepEqual(await post(`/workflow-scripts/${RUN.id}/discard`, {}),
      { status: 409, body: { error: 'Its changes can be applied or discarded once the workflow ends', code: 'not_ended' } });
    assert.equal((await post(`/workflow-scripts/${RUN.id}/cancel`, {}, 'bob')).status, 404);
  });

  test("another owner's run, or a malformed id, is 404; everything is 404 while Workflows is off", async () => {
    assert.equal((await post(`/workflow-scripts/${RUN.id}/start`, {}, 'bob')).status, 404);
    assert.equal((await post('/workflow-scripts/mm_1/start', {})).status, 404);
    enabled = false;
    try {
      const before = calls.length;
      assert.deepEqual(await post(`/workflow-scripts/${RUN.id}/start`, {}), { status: 404, body: { error: 'not_found' } });
      assert.equal((await post(`/workflow-scripts/${RUN.id}/edit`, { script: 'x' })).status, 404);
      assert.equal(calls.length, before);
    } finally {
      enabled = true;
    }
  });

  test('retry receives the decoded effect key and enforces run ownership and eligibility', async () => {
    const key = 'say|nested/reviewer|abcd|1';
    const path = `/workflow-scripts/${RUN.id}/steps/${encodeURIComponent(key)}/retry`;
    assert.deepEqual(await post(path, {}), { status: 200, body: { run: RUN } });
    assert.deepEqual(calls.at(-1), ['retry', RUN.id, key]);
    assert.equal((await post(path, {}, 'alice', '')).status, 403);
    assert.equal((await post(path, {}, 'bob')).status, 404);
    assert.equal((await post(`/workflow-scripts/${RUN.id}/steps/running/retry`, {})).status, 409);
    enabled = false;
    try { assert.equal((await post(path, {})).status, 404); } finally { enabled = true; }
  });

  test('stop of one step receives the decoded effect key; a settled step\'s refusal comes back; it needs the owner and the UI token', async () => {
    const key = 'say|t2|abcd|1|retry1';
    const path = `/workflow-scripts/${RUN.id}/steps/${encodeURIComponent(key)}/stop`;
    assert.deepEqual(await post(path, {}), { status: 200, body: { run: RUN } });
    assert.deepEqual(calls.at(-1), ['stop', RUN.id, key]);
    assert.deepEqual(await post(`/workflow-scripts/${RUN.id}/steps/done/stop`, {}), {
      status: 409, body: { error: 'This step is completed. Only a step that is waiting to start, running or waiting can be stopped', code: 'refused' },
    });
    const before = calls.length;
    assert.equal((await post(path, {}, 'alice', '')).status, 403);
    assert.equal((await post(path, {}, 'bob')).status, 404);
    enabled = false;
    try { assert.equal((await post(path, {})).status, 404); } finally { enabled = true; }
    assert.equal(calls.length, before);
  });

  test('compare/edit hands each op to the service as its body says, and refuses a malformed one with 400', async () => {
    const edit = `/workflow-scripts/${RUN.id}/compare/edit`;
    const pick = { runtimeId: 'codex', modelId: 'gpt-6.2' };
    const cases: Array<[Record<string, unknown>, Record<string, unknown>]> = [
      [{ expectedRevision: 2, op: 'add', pick }, { op: 'add', pick: { runtimeId: 'codex', providerId: null, modelId: 'gpt-6.2' }, expectedRevision: 2 }],
      [{ expectedRevision: 2, op: 'remove', key: 't2' }, { op: 'remove', key: 't2', expectedRevision: 2 }],
      [{ expectedRevision: 2, op: 'replace', key: 'synth', pick: { runtimeId: 'pi', providerId: 'google', modelId: null } },
        { op: 'replace', key: 'synth', pick: { runtimeId: 'pi', providerId: 'google', modelId: null }, expectedRevision: 2 }],
      [{ op: 'context', key: 't1', context: 'fork' }, { op: 'context', key: 't1', context: 'fork', expectedRevision: undefined }],
    ];
    for (const [body, input] of cases) {
      assert.deepEqual(await post(edit, body), { status: 200, body: { run: RUN } });
      assert.deepEqual(calls.at(-1), ['compareEdit', RUN.id, input]);
    }
    assert.deepEqual(await post(edit, { expectedRevision: 1, op: 'remove', key: 't2' }),
      { status: 409, body: { error: 'The script changed since you read it', code: 'revision_mismatch' } });
    const before = calls.length;
    for (const body of [
      { op: 'rename', key: 't1' }, { op: 'add' }, { op: 'add', pick: { runtimeId: '' } }, { op: 'add', pick: { runtimeId: 'codex', modelId: 5 } },
      { op: 'remove' }, { op: 'replace', pick }, { op: 'context', key: 't1', context: 'forked' }, { op: 'remove', key: 't2', expectedRevision: 'x' },
    ]) {
      assert.equal((await post(edit, body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await post(edit, cases[0][0], 'alice', '')).status, 403);
    assert.equal((await post(edit, cases[0][0], 'bob')).status, 404);
    assert.equal(calls.length, before);
  });

  test('compare/replace hands a branch and a pick to the service; its refusal comes back; it needs the owner and the UI token', async () => {
    const replace = `/workflow-scripts/${RUN.id}/compare/replace`;
    assert.deepEqual(await post(replace, { key: 't2', pick: { runtimeId: 'codex', modelId: 'gpt-6.2' } }), { status: 200, body: { run: RUN } });
    assert.deepEqual(calls.at(-1), ['compareReplace', RUN.id, { key: 't2', pick: { runtimeId: 'codex', providerId: null, modelId: 'gpt-6.2' } }]);
    assert.deepEqual(await post(replace, { key: 't1', pick: { runtimeId: 'kiro' } }), {
      status: 409, body: { error: 'Codex · GPT-6.1 is still answering: stop it first, then give it another model', code: 'refused' },
    });
    const before = calls.length;
    assert.equal((await post(replace, { pick: { runtimeId: 'kiro' } })).status, 400);
    assert.equal((await post(replace, { key: 't2' })).status, 400);
    assert.equal((await post(replace, { key: 't2', pick: { runtimeId: 'kiro' } }, 'alice', '')).status, 403);
    assert.equal((await post(replace, { key: 't2', pick: { runtimeId: 'kiro' } }, 'bob')).status, 404);
    assert.equal(calls.length, before);
  });
});
