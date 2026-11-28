/**
 * paneInspectionTools.test.ts — P3-5b: `waitPaneTool`'s own layer (arg shaping, identity
 * binding, INVALID_ARGUMENT surfacing, rendering). `waitPane` itself (the service P3-5 built —
 * check→subscribe→check race, terminal/changed semantics, rate limiting, timeout) is already
 * fully covered by `paneInspectionWait.test.ts`; this file does not re-test that.
 *
 * Reuses this codebase's established monkeypatch convention for a PaneFeed/waitPane-consuming
 * test (paneInspectionSubscribe.test.ts / paneInspectionWait.test.ts's own `stubService`): stub
 * `paneInspectionModule.inspect` and `.authorizeCaller` at the module level, since `waitPane`
 * imports both directly rather than taking them as constructor deps.
 */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';

import {
  PaneInspectionError,
  type ExecutionRef,
  type PaneDescriptorV1,
  type PaneTarget,
} from 'michi-shared';

import * as paneInspectionModule from '../src/services/paneInspection';
import type { PaneInspectionCaller } from '../src/services/paneInspection';
import { PaneInspectionRing } from '../src/services/paneInspectionRing';
import * as paneInspectionRingModule from '../src/services/paneInspectionRing';
import { DISABLED_MESSAGE } from '../src/services/globalContext';
import { configureScriptRunPanes } from '../src/agents/paneInspectionScript';
import { inspectPaneTool, readPaneOutputTool, waitPaneTool, type PaneInspectionToolBinding } from '../src/agents/paneInspectionTools';

// ---------------------------------------------------------------------------
// Fake inspect()/authorizeCaller() — same convention as paneInspectionWait.test.ts.
// ---------------------------------------------------------------------------

let inspectImpl: (caller: PaneInspectionCaller, input: unknown) => PaneDescriptorV1 = () => {
  throw new Error('inspectImpl not configured for this test');
};
let authorizeImpl: (caller: PaneInspectionCaller, target: PaneTarget) => void = () => {};

const originalInspect = paneInspectionModule.inspect;
const originalAuthorize = paneInspectionModule.authorizeCaller;

function stubService(): void {
  (paneInspectionModule as unknown as Record<string, unknown>).inspect = (caller: PaneInspectionCaller, input: unknown) => inspectImpl(caller, input);
  (paneInspectionModule as unknown as Record<string, unknown>).authorizeCaller = (caller: PaneInspectionCaller, target: PaneTarget) => authorizeImpl(caller, target);
}

afterEach(() => {
  (paneInspectionModule as unknown as Record<string, unknown>).inspect = originalInspect;
  (paneInspectionModule as unknown as Record<string, unknown>).authorizeCaller = originalAuthorize;
  inspectImpl = () => { throw new Error('inspectImpl not configured for this test'); };
  authorizeImpl = () => {};
  // Fresh ring per test — waitPane mints/resolves cursors against the module-level singleton.
  Object.assign(paneInspectionRingModule.paneInspectionRing, new PaneInspectionRing({ now: () => 0 }));
});

function baseDescriptor(overrides: Partial<PaneDescriptorV1> = {}): PaneDescriptorV1 {
  return {
    version: 1,
    ref: { backendConnectionId: 'local', paneId: 'node:n-1' },
    target: { kind: 'node', nodeId: 'n-1' },
    kind: 'chat',
    title: 'Sample',
    workspaceId: 'ws-1',
    treeId: null,
    archived: false,
    truncatedFields: [],
    observation: { observedAt: 0, freshness: 'live', cursor: 'ignored' },
    capabilities: { readOutput: true, waitForTerminal: true },
    activity: 'idle',
    execution: { status: 'ready', value: null },
    timeline: { resourceCreatedAt: 0, firstExecutionStartedAt: null },
    presence: { coverage: 'unknown', views: [] },
    conversation: { status: 'ready', value: { messageCount: 1, userMessageCount: 1, assistantMessageCount: 0, completedTurnCount: 0, turnHistoryCoverage: 'complete' } },
    lineage: { status: 'ready', value: { parentNodeId: null, parentRunId: null, originMessageId: null, treeRootNodeId: 'n-1', childNodeIds: [], childrenTruncated: false } },
    runtime: { status: 'ready', value: { runtimeId: null, modelId: null, providerId: null, contextUsagePercentage: null } },
    latestOutput: { status: 'ready', value: null },
    ...overrides,
  };
}

const BINDING: PaneInspectionToolBinding = {
  ownerUserId: 'owner-a',
  workspaceId: 'ws-1',
  backendConnectionId: 'slot-1',
};

const EXECUTION_REF: ExecutionRef = { kind: 'chat_turn', nodeId: 'n-1', turnId: 't-1' };

// ---------------------------------------------------------------------------
// Commit #1's case: a stale cursor returns `changed` immediately, rendered correctly, with the
// caller built from the BINDING rather than any tool argument.
// ---------------------------------------------------------------------------

describe('waitPaneTool — until: changed', () => {
  test('a stale cursor returns reason=changed immediately and renders the result', async () => {
    stubService();
    let seenCaller: PaneInspectionCaller | null = null;
    authorizeImpl = (caller) => { seenCaller = caller; };
    const scope = { ownerUserId: BINDING.ownerUserId!, workspaceId: BINDING.workspaceId!, runOwnerId: null };
    const contentOf = (d: PaneDescriptorV1) => { const { observation, presence, ...rest } = d; return { ...rest, observation: { freshness: observation.freshness }, presence }; };
    const oldDescriptor = baseDescriptor({ title: 'Sample' });
    const newDescriptor = baseDescriptor({ title: 'Renamed' });

    const staleCursor = paneInspectionRingModule.paneInspectionRing.mintInspectionCursor('node:n-1', scope, contentOf(oldDescriptor));
    paneInspectionRingModule.paneInspectionRing.recordContentChange('node:n-1', scope, contentOf(newDescriptor), { kind: 'changed', payload: {}, sizeBytes: 1 });
    inspectImpl = () => newDescriptor;

    const result = await waitPaneTool(BINDING, {
      nodeId: 'n-1',
      until: 'changed',
      cursor: staleCursor,
      // A model-supplied identity override has nowhere to go — WaitPaneToolArgs has no such
      // field — so this is here only to document the invariant, mirroring
      // mcpServerAgentRunOwner.test.ts's own "ignores caller-identity override attempts" cases.
    });

    assert.equal(result.isError, undefined);
    const text = result.content[0].text;
    assert.match(text, /^reason: changed$/m);
    assert.match(text, /^outcome: \(none\)$/m);
    assert.match(text, /title: Renamed/);
    assert.match(text, /^capabilities: readOutput=true waitForTerminal=true$/m);
    assert.equal((seenCaller as PaneInspectionCaller | null)?.ownerUserId, BINDING.ownerUserId);
    assert.equal((seenCaller as PaneInspectionCaller | null)?.workspaceId, BINDING.workspaceId);
  });
});

describe('a branch chat\'s thread Run id', () => {
  test('passed as runId, names its chat: the pane is that node', () => {
    stubService();
    const locators: unknown[] = [];
    inspectImpl = (_caller, input) => { locators.push((input as { locator: unknown }).locator); return baseDescriptor(); };
    assert.equal(inspectPaneTool(BINDING, { runId: 'chat-branch:n-1' }).isError, undefined);
    assert.deepEqual(locators, [{ nodeId: 'n-1' }]);
    // Beside another locator it is two locators, refused as any two are.
    assert.match(inspectPaneTool(BINDING, { runId: 'chat-branch:n-1', nodeId: 'n-2' }).content[0].text, /^INVALID_ARGUMENT/);
    assert.equal(locators.length, 1);
  });
});

// ---------------------------------------------------------------------------
// workflowRunId: what every call with one is checked for before a script run is read
// (paneInspectionScript.ts); workflowRunner.test.ts reads real script runs.
// ---------------------------------------------------------------------------

describe('pane tools with workflowRunId', () => {
  const RUN_ID = 'wfr_known';
  const textOf = (result: { content: Array<{ text: string }> }) => result.content[0].text;
  const originalAssert = paneInspectionModule.assertPaneInspectionCaller;
  const reads: string[] = [];

  beforeEach(() => {
    reads.length = 0;
    configureScriptRunPanes({
      isScriptRun: (ownerUserId, runId) => { reads.push(`${ownerUserId}:${runId}`); return false; },
      describe: () => null,
      subscribe: () => () => {},
    });
    (paneInspectionModule as unknown as Record<string, unknown>).assertPaneInspectionCaller = () => {};
  });

  afterEach(() => {
    configureScriptRunPanes(null);
    (paneInspectionModule as unknown as Record<string, unknown>).assertPaneInspectionCaller = originalAssert;
  });

  test('workflowRunId is not used with a pane locator, and stepId or part only with it', async () => {
    const clash = inspectPaneTool(BINDING, { workflowRunId: RUN_ID, runId: 'run-1' });
    assert.equal(clash.isError, true);
    assert.match(textOf(clash), /^INVALID_ARGUMENT: workflowRunId: is not used with runId \(runId names an Agent Run\)$/);
    assert.match(textOf(inspectPaneTool(BINDING, { nodeId: 'n-1', stepId: 'review' })), /^INVALID_ARGUMENT: stepId: is only used with workflowRunId$/);
    assert.match(textOf(readPaneOutputTool(BINDING, { nodeId: 'n-1', part: 'output' } as never)), /^INVALID_ARGUMENT: part: is only used with workflowRunId$/);
    assert.match(textOf(await waitPaneTool(BINDING, { workflowRunId: ' ' } as never)), /^INVALID_ARGUMENT: workflowRunId: must be a workflow run id/);
    assert.deepEqual(reads, []);
  });

  test('a run that is not a script run of the caller\'s reads as one that does not exist', async () => {
    const missing = 'NOT_FOUND: workflowRunId: no such workflow run in this workspace';
    assert.equal(textOf(inspectPaneTool(BINDING, { workflowRunId: RUN_ID })), missing);
    assert.equal(textOf(readPaneOutputTool(BINDING, { workflowRunId: RUN_ID, stepId: 'review', part: 'prompt' } as never)), missing);
    assert.equal(textOf(await waitPaneTool(BINDING, { workflowRunId: RUN_ID, until: 'run_terminal' } as never)), missing);
    assert.deepEqual(reads, [`${BINDING.ownerUserId}:${RUN_ID}`, `${BINDING.ownerUserId}:${RUN_ID}`, `${BINDING.ownerUserId}:${RUN_ID}`]);
  });

  test('a workspace without AI navigation gets the navigation message and reads nothing', () => {
    (paneInspectionModule as unknown as Record<string, unknown>).assertPaneInspectionCaller = () => {
      throw new PaneInspectionError('NAVIGATION_DISABLED', 'inspect', 'AI navigation is disabled for this workspace.');
    };
    const result = inspectPaneTool(BINDING, { workflowRunId: RUN_ID });
    assert.equal(result.isError, true);
    assert.equal(textOf(result), DISABLED_MESSAGE);
    assert.deepEqual(reads, []);
  });
});
