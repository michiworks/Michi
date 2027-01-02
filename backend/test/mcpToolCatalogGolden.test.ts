/**
 * Golden snapshot of what each kind of Michi slot serves over real HTTP
 * (mountMcp + the SDK's Streamable HTTP client): initialize's serverInfo and
 * capabilities, and every tool object tools/list returns, in wire order.
 * Any change to what an agent sees (a renamed tool, a description or schema
 * field, the session group's routing argument, the order) shows up as a
 * fixture diff.
 *
 * Slot kinds mirror the runtimes' own callbacks: a Kiro chat slot, an Agent
 * Run Attempt (Agent Run tools and submit_agent_result), the user's
 * conversation with the Michi assistant (V, as Claude opens it), the Kiro
 * shared session-group catalog and a Claude chat slot.
 *
 * Regenerate the fixture only for an intended catalog change:
 *   MICHI_UPDATE_MCP_GOLDEN=1 MICHI_GOLDEN_WRITE_CONFIRM=1 npm run test:file -w backend -- test/mcpToolCatalogGolden.test.ts
 */

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { closeDb, initDb } from '../src/services/db';
import { McpSlotRegistry, mountMcp, type McpSlotCallbacks } from '../src/services/mcpServer';
import { ensureAssistant } from '../src/assistant/store';
import { AGENT_RUN_TOOL_NAMES } from '../src/agents/runToolBridge';
import type { ResultBundleV1 } from 'michi-shared';
import { chatOwner, runOwner } from './helpers/owners';
import { customAgentsFeature } from '../src/services/customAgentsFeatureGate';

const FIXTURE = path.join(__dirname, 'fixtures', 'mcpToolCatalog.golden.json');

/** Feature flags that change the catalog, pinned so the snapshot does not depend on the machine. */
const PINNED_ENV: Record<string, string | undefined> = {
    MICHI_CLOUD: undefined,
    MICHI_DESK: '1',
    MICHI_SCHEDULED_JOBS: undefined,
    MICHI_WEB_SEARCH_ENABLED: '0',
    MICHI_DISABLE_MULTI_MODEL: undefined,
    RAILWAY_PROJECT_ID: undefined,
    RAILWAY_ENVIRONMENT_ID: undefined,
    RAILWAY_SERVICE_ID: undefined,
};

interface ServedCatalog {
    serverInfo: unknown;
    capabilities: unknown;
    /** Tool objects exactly as tools/list returned them. */
    tools: Array<{ name: string } & Record<string, unknown>>;
}

const savedEnv = new Map<string, string | undefined>();
let dataDir: string;
let server: Server;
let baseUrl: string;
const registry = new McpSlotRegistry();

before(async () => {
    savedEnv.set('MICHI_DATA_DIR', process.env.MICHI_DATA_DIR);
    for (const key of Object.keys(PINNED_ENV)) savedEnv.set(key, process.env[key]);
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-mcp-golden-'));
    // Settings › Agents › Use agents on, so the catalog includes the tools it adds (edit_custom_agent).
    customAgentsFeature.apply({ enableAgentRuns: true });
    process.env.MICHI_DATA_DIR = dataDir;
    for (const [key, value] of Object.entries(PINNED_ENV)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
    closeDb();
    initDb();
    const app = express();
    app.use(express.json());
    const router = express.Router();
    mountMcp(router, registry);
    app.use('/api', router);
    server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

after(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDb();
    customAgentsFeature.apply(null);
    fs.rmSync(dataDir, { recursive: true, force: true });
    for (const [key, value] of savedEnv) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
});

async function listCatalog(route: string): Promise<ServedCatalog> {
    const client = new Client({ name: 'michi-mcp-golden', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}${route}`)));
    try {
        const { tools } = await client.listTools();
        return JSON.parse(JSON.stringify({
            serverInfo: client.getServerVersion(),
            capabilities: client.getServerCapabilities(),
            tools,
        })) as ServedCatalog;
    } finally {
        await client.close();
    }
}

const noAnswer = async () => null;

/** The callbacks AcpAgentRuntime.makeSlotCallbacks gives a chat slot. */
function kiroChatCallbacks(): McpSlotCallbacks {
    return {
        onSpawnBranches: async () => [],
        onSaveArtifact: () => { throw new Error('unexpected artifact write'); },
        onUpdateArtifact: () => { throw new Error('unexpected artifact write'); },
        onShowImage: () => ({ error: 'unsupported in test' }),
        onSetFollowUps: () => {},
        onAskUser: noAnswer,
    };
}

/** The callbacks ClaudeSession gives a chat slot. */
function claudeChatCallbacks(): McpSlotCallbacks {
    return {
        owner: chatOwner('n-claude'),
        // Claude Code's key for a tool it must load up front (runtime claudeMcpConfig.CLAUDE_UP_FRONT_TOOL_META): the memory tools carry it.
        upFrontToolMeta: { 'anthropic/alwaysLoad': true },
        onSpawnBranches: async () => [],
        onSaveArtifact: () => { throw new Error('unexpected artifact write'); },
        onUpdateArtifact: () => { throw new Error('unexpected artifact write'); },
        onShowImage: () => ({ error: 'unsupported in test' }),
        onAskUser: noAnswer,
        agentRunToolNames: [...AGENT_RUN_TOOL_NAMES],
    };
}

async function snapshot(): Promise<Record<string, ServedCatalog>> {
    const chat = registry.create('kiro-chat', dataDir, null, kiroChatCallbacks(), { nodeId: 'n-chat', workspaceId: 'ws-chat' });

    const run = registry.create('run-attempt', dataDir, null, {
        owner: runOwner('run-1', 'attempt-1'),
        exposedToolNames: new Set([
            'michi_docs', 'save_artifact', 'list_threads', 'read_node', 'search_messages', 'inspect_pane',
            'read_pane_output', 'ask_user', ...AGENT_RUN_TOOL_NAMES, 'submit_agent_result',
        ]),
        onSpawnBranches: async () => [],
        onSaveArtifact: () => { throw new Error('unexpected artifact write'); },
        onUpdateArtifact: () => { throw new Error('unexpected artifact write'); },
        onAskUser: noAnswer,
        agentRuns: { invoke: async () => ({}) },
        agentRunToolNames: [...AGENT_RUN_TOOL_NAMES],
        onSubmitAgentResult: () => ({}) as ResultBundleV1,
    }, { nodeId: null, workspaceId: 'ws-run' });

    // V as ClaudeSession opens it: the open profile (no allow-list, not restricted) and, as an assistant, no
    // follow-up callbacks; the conversation's purpose picks the catalog.
    const assistant = ensureAssistant();
    const { onSetFollowUps: _followUps, ...claudeOpen } = claudeChatCallbacks();
    const assistantSlot = registry.create(assistant.nodeId, dataDir, null, {
        ...claudeOpen,
        owner: chatOwner(assistant.nodeId),
    }, { nodeId: assistant.nodeId, workspaceId: assistant.workspaceId });

    // AcpAgentRuntime.chatMcpServer: the shared catalog is a copy of the warm
    // slot with a catalog-only Agent Run invoker when Custom Agents are on.
    const warm = registry.create('__pending__', dataDir, null, kiroChatCallbacks());
    const group = registry.createSessionGroup({
        ...warm,
        agentRuns: { invoke: async () => { throw new Error('MCP catalog cannot execute tools'); } },
    });

    const claude = registry.create('claude-chat', dataDir, null, claudeChatCallbacks(), { nodeId: 'n-claude', workspaceId: 'ws-chat' });

    const catalogs = {
        kiroChat: await listCatalog(`/mcp/${chat.slotId}`),
        agentRun: await listCatalog(`/mcp/${run.slotId}`),
        assistant: await listCatalog(`/mcp/${assistantSlot.slotId}`),
        kiroSessionGroup: await listCatalog(`/mcp-session/${group}`),
        claudeChat: await listCatalog(`/mcp/${claude.slotId}`),
    };
    for (const catalog of Object.values(catalogs)) {
        assert.ok(catalog.tools.every(tool => tool.name !== 'set_branch_overview'));
    }
    return catalogs;
}

test('every slot kind serves exactly the golden MCP tool catalog', async () => {
    const actual = await snapshot();
    const text = `${JSON.stringify(actual, null, 2)}\n`;
    if (process.env.MICHI_UPDATE_MCP_GOLDEN === '1') {
        fs.writeFileSync(FIXTURE, text);
        return;
    }
    assert.ok(fs.existsSync(FIXTURE), `missing ${FIXTURE}; run with MICHI_UPDATE_MCP_GOLDEN=1 to create it`);
    for (const [kind, served] of Object.entries(actual)) assert.ok(served.tools.length > 0, `${kind} lists tools`);
    assert.deepEqual(JSON.parse(text), JSON.parse(fs.readFileSync(FIXTURE, 'utf8')));
});
