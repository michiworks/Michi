/**
 * Tests for Step 3 of Claude Code Runtime:
 *   - McpSlotRegistry (extended with transport ownership)
 *   - the follow-up tool; the removed approve tool stays gone
 *
 * Uses node:test (Node 22+) + ts-node.
 * Run: cd backend && npm test -- --test-name-pattern mcpServerStep3
 *
 * Strategy: direct handler invocation via McpServer._registeredTools[name].handler
 * to avoid spinning up a real HTTP server for unit-level tool tests.
 * McpSlotRegistry is tested by exercising its public API directly.
 */

import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
    McpSlotRegistry,
    buildMcpServerForSlot,
} from '../src/services/mcpServer';
import * as paneInspectionTools from '../src/agents/paneInspectionTools';
import { runOwner } from './helpers/owners';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Minimal no-op callbacks that satisfy McpSlotCallbacks. */
function makeCallbacks() {
    return {
        onSpawnBranches: async () => [],
        onSaveArtifact: () => null,
        onUpdateArtifact: () => null,
        onShowImage: () => ({ error: 'unsupported in test' }),
    };
}

function getToolHandler(
    registry: McpSlotRegistry,
    slotId: string,
    toolName: string,
): (args: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text: string }> }> {
    const slot = registry.get(slotId)!;
    const server = buildMcpServerForSlot(slot);
    const registeredTools = (server as unknown as {
        _registeredTools: Record<string, { handler: (a: Record<string, unknown>) => Promise<unknown> }>;
    })._registeredTools;
    const toolEntry = registeredTools[toolName];
    assert.ok(toolEntry, `${toolName} tool must be registered on the McpServer`);
    return toolEntry.handler as (args: Record<string, unknown>) => Promise<{
        content: Array<{ type: string; text: string }>;
    }>;
}

// ---------------------------------------------------------------------------
// Suite: McpSlotRegistry
// ---------------------------------------------------------------------------

describe('McpSlotRegistry', () => {
    let registry: McpSlotRegistry;

    beforeEach(() => {
        registry = new McpSlotRegistry();
    });

    test('generic Agent tools honor the session capability allow-list', () => {
        const slot = registry.create('attempt-tools', '/tmp', 'owner-a', {
            ...makeCallbacks(),
            agentRuns: { invoke: async () => ({ ok: true }) },
            agentRunToolNames: ['spawn_agent'],
        } as never);
        const tools = (buildMcpServerForSlot(slot) as any)._registeredTools;
        assert.ok(tools['spawn_agent']);
        assert.equal(tools['list_agents'], undefined);
        assert.equal(tools['wait_agent'], undefined);
    });

    test('run-owned slots do not register any tool outside exposedToolNames', () => {
        const slot = registry.create('attempt-strict-tools', '/tmp', 'owner-a', {
            ...makeCallbacks(),
            owner: runOwner('run-a', 'attempt-strict-tools'),
            exposedToolNames: new Set(['submit_agent_result']),
            onSubmitAgentResult: () => ({ version: 1, status: 'completed' }),
            onSetFollowUps: () => {},
            onSetBranchOverview: () => {},
            onAskUser: async () => ({}),
        } as never);
        const tools = (buildMcpServerForSlot(slot) as any)._registeredTools;

        assert.ok(tools['submit_agent_result']);
        for (const denied of [
            'spawn_branches', 'save_artifact', 'update_artifact', 'show_image',
            'set_follow_ups', 'set_branch_overview',
            'list_threads', 'search_messages', 'read_node', 'read_node_overview',
            'inspect_pane', 'read_pane_output', 'list_panes', 'wait_pane', 'send_to_thread', 'ask_user',
        ]) {
            assert.equal(tools[denied], undefined, `${denied} must not be registered`);
        }
    });

    test('a chat slot offers spawn_branches, save_artifact and update_artifact only with their callbacks', () => {
        const PRODUCT_TOOLS = { spawn_branches: 'onSpawnBranches', save_artifact: 'onSaveArtifact', update_artifact: 'onUpdateArtifact' } as const;
        const all = (buildMcpServerForSlot(registry.create('chat-all', '/tmp', null, makeCallbacks())) as any)._registeredTools;
        for (const name of Object.keys(PRODUCT_TOOLS)) assert.ok(all[name], `${name} is registered with its callback`);
        for (const [name, callback] of Object.entries(PRODUCT_TOOLS)) {
            const { [callback]: _left, ...rest } = makeCallbacks();
            const tools = (buildMcpServerForSlot(registry.create(`chat-without-${name}`, '/tmp', null, rest)) as any)._registeredTools;
            assert.equal(tools[name], undefined, `${name} is not registered without ${callback}`);
            for (const other of Object.keys(PRODUCT_TOOLS).filter((tool) => tool !== name)) assert.ok(tools[other], `${other} stays`);
        }
        const none = (buildMcpServerForSlot(registry.create('chat-none', '/tmp', null, { onShowImage: makeCallbacks().onShowImage })) as any)._registeredTools;
        for (const name of Object.keys(PRODUCT_TOOLS)) assert.equal(none[name], undefined);
        assert.ok(none['show_image'], 'the other side-effect tools are unaffected');
    });
});

describe('set_follow_ups MCP tool', () => {
    let registry: McpSlotRegistry;

    beforeEach(() => {
        registry = new McpSlotRegistry();
    });

    test('set_follow_ups trims values and forwards at most three questions', async () => {
        let captured: string[] = [];
        const slot = registry.create('chat-follow-ups-set', '/tmp', null, {
            ...makeCallbacks(),
            onSetFollowUps: (followUps: string[]) => { captured = followUps; },
        } as never);
        const handler = getToolHandler(registry, slot.slotId, 'set_follow_ups');

        const result = await handler({
            follow_ups: [' first? ', '', 'second?', ' third? ', 'fourth?'],
        });

        assert.deepEqual(captured, ['first?', 'second?', 'third?']);
        assert.equal(result.content[0].text, 'Follow-ups set: 3');
    });
});

// ---------------------------------------------------------------------------
// Suite: removed approve MCP tool
// ---------------------------------------------------------------------------

describe('approve MCP tool', () => {
    test('no slot offers it: Claude gates tools through the Agent SDK canUseTool', () => {
        const registry = new McpSlotRegistry();
        const slot = registry.create('chat-no-approve', '/tmp', null, {
            ...makeCallbacks(),
            onAskUser: async () => ({}),
            onApprove: async () => ({ behavior: 'allow' }),
        } as never);
        const tools = (buildMcpServerForSlot(slot) as any)._registeredTools;
        assert.ok(tools.ask_user);
        assert.equal(tools.approve, undefined);
    });
});

test('save_artifact forwards a file path without requiring a Markdown body', async () => {
    const registry = new McpSlotRegistry();
    let received: unknown[] = [];
    const slot = registry.create('file-chat', '/tmp', null, {
        ...makeCallbacks(),
        onSaveArtifact: (name, body, path) => {
            received = [name, body, path];
            return { name, filePath: path!, size: 5 };
        },
    });
    const handler = getToolHandler(registry, slot.slotId, 'save_artifact');
    await handler({ name: 'shot', path: '.attachments/shot.png' });
    assert.deepEqual(received, ['shot', undefined, '.attachments/shot.png']);
    await assert.rejects(() => handler({ name: 'shot', path: 'shot.png', body: 'text' }), /exactly one/);
});

test('ask_user rejects blank questions and options as a tool error without asking, as Pi and the runtime builtin do', async () => {
    const registry = new McpSlotRegistry();
    let asked = 0;
    const slot = registry.create('ask-chat', '/tmp', null, {
        ...makeCallbacks(),
        onAskUser: async () => { asked++; return {}; },
    } as never);
    const handler = getToolHandler(registry, slot.slotId, 'ask_user') as (args: Record<string, unknown>) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;
    for (const [questions, error] of [
        [[], 'questions must be an array of 1-4 questions.'],
        [[{ question: ' ', options: [{ label: 'A' }, { label: 'B' }] }], 'questions[0].question must be a non-empty string.'],
        [[{ question: 'Q?', options: [{ label: 'Only' }] }], 'questions[0].options must list 2-4 options.'],
        [[{ question: 'Q?', options: [{ label: 'A' }, { label: '' }] }], 'questions[0].options[1].label must be a non-empty string.'],
    ] as const) {
        const result = await handler({ questions });
        assert.equal(result.isError, true);
        assert.equal(result.content[0].text, error);
    }
    assert.equal(asked, 0);
});

test('with workflow plans on, the pane tools keep workflowRunId, stepId and part through their schema to their handler', async (t) => {
    const savedFlag = process.env.MICHI_WORKFLOW_PLANS;
    process.env.MICHI_WORKFLOW_PLANS = '1';
    const tools = paneInspectionTools as unknown as Record<string, unknown>;
    const originals = { inspectPaneTool: tools.inspectPaneTool, readPaneOutputTool: tools.readPaneOutputTool, waitPaneTool: tools.waitPaneTool };
    const seen: Record<string, Record<string, unknown>> = {};
    for (const [fn, name] of [['inspectPaneTool', 'inspect_pane'], ['readPaneOutputTool', 'read_pane_output'], ['waitPaneTool', 'wait_pane']]) {
        tools[fn] = (_binding: unknown, args: Record<string, unknown>) => {
            seen[name] = Object.fromEntries(Object.entries(args).filter(([, value]) => value !== undefined));
            return { content: [{ type: 'text', text: 'ok' }] };
        };
    }
    t.after(() => {
        Object.assign(tools, originals);
        if (savedFlag === undefined) delete process.env.MICHI_WORKFLOW_PLANS;
        else process.env.MICHI_WORKFLOW_PLANS = savedFlag;
    });
    const registered = (buildMcpServerForSlot(new McpSlotRegistry().create('chat-workflow', '/tmp', null, makeCallbacks())) as any)._registeredTools;
    // The SDK parses arguments with the registered schema first; a field it does not list is dropped there.
    const call = (name: string, args: Record<string, unknown>) => registered[name].handler(registered[name].inputSchema.parse(args), {});

    await call('inspect_pane', { workflowRunId: 'wfr_1', stepId: 'review' });
    await call('read_pane_output', { workflowRunId: 'wfr_1', stepId: 'review', part: 'inputs', pageCursor: '3', limitBytes: 100 });
    await call('wait_pane', { workflowRunId: 'wfr_1', stepId: 'review', until: 'step_settled', cursor: 'r41', timeoutMs: 500 });
    assert.deepEqual(seen, {
        inspect_pane: { workflowRunId: 'wfr_1', stepId: 'review' },
        read_pane_output: { workflowRunId: 'wfr_1', stepId: 'review', part: 'inputs', pageCursor: '3', limitBytes: 100 },
        wait_pane: { workflowRunId: 'wfr_1', stepId: 'review', until: 'step_settled', cursor: 'r41', timeoutMs: 500 },
    });
});
