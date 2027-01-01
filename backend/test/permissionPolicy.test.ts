/**
 * Tests for michiGrantKey — the key chat always-allow grants are stored
 * under, which Michi's permission port gives adapters as grantKey — and for
 * which of Michi's own tools a chat runs without a prompt, and for the chat
 * policy by consequence (D19, Q26; narrowed 2026-11-13): a turn the user sent
 * follows its mode whatever it read; in a turn Michi drove (a work
 * conversation) a dangerous egress (a push, a deploy, a code review or its
 * comments, a message or email) asks whatever the mode, grants or session
 * trust, and everything else runs unasked. The rest of chat policy is covered by chatPermissionRuntimes and
 * chatApprovalState; the names each adapter sends by permissionToolNames,
 * each runtime's decisions end to end by permissionMatrix, and V's routes by
 * companionTrustBoundary.
 */

import { afterEach, beforeEach, test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AGENT_RUN_TOOL_NAMES } from 'michi-runtime/internal/contract/tools';
import { ApprovalCoordinator } from 'michi-runtime/internal/core/approvals';
import { AcpAgentSession } from 'michi-runtime/internal/adapters/kiro/AcpAgentSession';
import type { AcpAgentRuntime } from 'michi-runtime/internal/adapters/kiro/AcpAgentRuntime';
import { CREW_KIRO_FLAVOR } from 'michi-runtime/internal/adapters/crew/crewFlavor';
import { michiTestHost } from './helpers/michiTestHost';

import { chatApproveForMe, chatPermissionMode, forcedChatDecision, michiGrantKey, resolveChatPolicy, type PermissionDecision } from '../src/agents/permissionPolicy';
import { michiPermissionPolicy } from '../src/agents/chatApprovalState';
import { BUILTIN_TOOLS } from '../src/agents/builtinTools';
import { CHECKIN_TOOL_NAMES, MAIN_TOOL_NAMES } from '../src/assistant/policy';
import { configureRuntimeDeps, __resetRuntimeDeps } from '../src/agents/runtimeDeps';
import { closeDb, getDb, initDb } from '../src/services/db';
import { clearCarriedCompanionTaint, recordCompanionTaint, recordUntrustedSource } from '../src/services/turnTrust';
import { __resetTurnGuard, noteMichiStartedTurn, recordPassedOutsideContent } from '../src/services/turnGuard';
import { writeNodePermissionMode } from '../src/services/chatPermissions';
import { chatOwner, runOwner } from './helpers/owners';
import { activeTurnRow, makeCheckinNode } from './helpers/checkinNodes';
import { backgroundRefusal } from '../src/agents/permissionPolicy';
import { claudeCallNeedsMichiApproval } from '../src/agents/michiClaudeOptions';
import { registerLiveSession } from './helpers/liveSession';
import { clearAllSessions } from '../src/agents/sessionRegistry';
import { startWorkflowStep } from './helpers/workflowSteps';
import { MICHI_TOOL_EFFECTS } from '../src/assistant/toolEffects';
import { TAINTED_TOOL_ASK_REASON, taintedMichiToolGate } from '../src/agents/taintedToolGate';
import { writeDelegationPolicy } from '../src/services/delegationPolicies';
import { customAgentsFeature } from '../src/services/customAgentsFeatureGate';

for (const [label, grantKey] of [['michiGrantKey', michiGrantKey], ['michiPermissionPolicy.grantKey', michiPermissionPolicy.grantKey!]] as const) {
    describe(label, () => {
        // Regression guard: a grant for Claude's PascalCase write/exec tools must
        // share the key of the canonical tool, or "Always allow this tool" never matches.
        test('Claude PascalCase write/exec tools share the canonical grant key', () => {
            const expected: Record<string, string> = { Bash: 'bash', Edit: 'edit', Write: 'write', MultiEdit: 'edit', NotebookEdit: 'edit' };
            for (const [tool, key] of Object.entries(expected)) assert.equal(grantKey(tool), key, tool);
        });

        test('every other name is its own key, including read-only Claude tools', () => {
            for (const tool of ['bash', 'edit', 'write', 'read', 'Read', 'Glob', 'Grep', 'fs_write', 'execute_bash',
                'mcp__probe__echo_tool', 'mcp____michi_internal____read_node', '@michi/send_to_thread']) {
                assert.equal(grantKey(tool), tool, tool);
            }
        });
    });
}

// Michi's own tools a chat runs without a prompt in every mode: reads of
// Michi's data, what Michi records about the turn, its question card, thread
// messages, Memory, Artifact reads, multi-model plans (the plan card is the
// consent), delete_artifact, whose own card asks every time (hostApproval),
// start_conversation, whose own card asks outside a turn the user sent,
// and the agent's own tools, which gate themselves. Every other Michi tool
// asks in Ask. A new Michi tool fails the catalog test below until it is
// placed in one of the two lists.
const SELF_SCOPED = new Set([
    'read_settings', 'update_settings', 'update_workspace_instructions', 'update_user_instructions', 'edit_skill', 'edit_custom_agent', 'edit_bot', 'save_workflow', 'manage_threads', 'michi_docs', 'michi_skills', 'list_workflows', 'list_workspaces', 'list_threads', 'search_messages', 'read_node', 'read_node_overview',
    'read_conversation_updates', 'list_panes', 'inspect_pane', 'read_pane_output', 'wait_pane',
    'read_home', 'list_pages', 'read_page', 'read_database', 'list_page_components', 'read_page_component', 'list_tasks',
    'list_scheduled_jobs', 'list_agents', 'check_agent', 'wait_agent', 'list_artifacts', 'search_artifacts', 'delete_artifact', 'start_conversation',
    'set_follow_ups', 'report_conversation_no_change',
    'ask_user', 'show_blocks', 'show_to_user', 'steps', 'send_to_thread', 'memory_search', 'memory_save', 'memory_update', 'memory_delete',
    'list_ready_models', 'propose_multi_model_plan', 'propose_delegation_policy',
    'companion_items', 'companion_item', 'companion_check_now', 'companion_triage_item', 'companion_update_item', 'companion_save_notes',
    'companion_goal_progress', 'companion_edit_goal', 'companion_edit_watch', 'companion_propose', 'companion_set_name',
    'companion_set_notifications', 'companion_read', 'companion_session_send',
    'companion_headline', 'nothing_to_do',
]);
// Writes of pages, artifacts and jobs, a page preview's link, the web, links, images, branches and Agent Runs.
const ASKS = new Set([
    'configure_database', 'configure_database_view', 'create_database', 'create_page', 'edit_database', 'edit_home',
    'edit_page', 'preview_page', 'save_page_component', 'open_task_database', 'layout_rules',
    'create_scheduled_job', 'update_scheduled_job', 'run_scheduled_job', 'delete_scheduled_job',
    'open_url', 'show_image', 'spawn_branches', 'save_artifact', 'update_artifact', 'web_search', 'fetch_content',
    'spawn_agent', 'send_agent_input', 'cancel_agent', 'watch_agent_runs', 'update_agent_watch', 'submit_agent_result',
    // A Run's own; a chat never lists them, and would ask.
    'external_list_tools', 'external_call_tool',
]);
/** Pi's file and shell tools: runtime built-ins, judged by READ_TOOLS and native rules (chatPermissionRuntimes). */
const PI_FILE_TOOLS = new Set(['read', 'ls', 'grep', 'find', 'write', 'edit', 'bash']);

/**
 * Every Michi tool a runtime can call: each reviewed MCP catalog (V's
 * included), Pi's built-ins, the Agent Run tools, and V's and a check-in's
 * catalogs (the golden has no check-in slot).
 */
function michiTools(): string[] {
    const catalogs = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'mcpToolCatalog.golden.json'), 'utf8')) as
        Record<string, { tools: Array<{ name: string }> }>;
    const names = new Set([...Object.values(catalogs).flatMap((catalog) => catalog.tools.map((tool) => tool.name)),
        ...BUILTIN_TOOLS.map((tool) => tool.name), ...AGENT_RUN_TOOL_NAMES, ...MAIN_TOOL_NAMES, ...CHECKIN_TOOL_NAMES]);
    return [...names].filter((name) => !PI_FILE_TOOLS.has(name)).sort();
}

/** A Michi tool as each runtime's request names it: Pi's and Claude's (prefix stripped), the MCP name, Kiro's and Crew's. */
const runtimeNames = (tool: string) => [tool, `mcp____michi_internal____${tool}`, `@michi/${tool}`];

describe("Michi's own tools in a chat", () => {
    afterEach(__resetRuntimeDeps);
    function configure() {
        const grants: string[] = [];
        configureRuntimeDeps({
            dataDir: '/tmp/michi-permission-policy-tests',
            historyStore: { getNode: () => null, listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null },
            agentConfig: { getAgentConfig: () => ({ runtime: 'pi', provider: 'x', modelByRuntime: {}, reasoningByRuntime: {} }), resolveModel: () => '', resolveReasoning: () => undefined },
            chatPermissions: { getMode: () => 'ask', hasGrant: () => false, grant: (_id, tool) => { grants.push(tool); } },
        });
        return grants;
    }

    test('every Michi tool is either self-scoped or asks in Ask, under every runtime\'s name for it', () => {
        const grants = configure();
        const tools = michiTools();
        for (const tool of tools) {
            assert.ok(SELF_SCOPED.has(tool) !== ASKS.has(tool), `${tool}: classify it as self-scoped (permissionPolicy) or asking`);
            for (const name of runtimeNames(tool)) {
                // A bare native name is Claude's, which says it stripped Michi's prefix (hostTool).
                assert.equal(resolveChatPolicy(chatOwner('n-a'), null, name, true, 'ask', name === tool), SELF_SCOPED.has(tool) ? 'allow' : 'ask', `native ${name}`);
            }
        }
        for (const tool of SELF_SCOPED) {
            assert.ok(tools.includes(tool), `${tool} is a Michi tool`);
            for (const name of runtimeNames(tool)) assert.equal(resolveChatPolicy(chatOwner('n-a'), null, name, false, 'ask'), 'allow', `Pi ${name}`);
        }
        assert.deepEqual(grants, [], 'no decision writes a grant');
    });

    test("Crew's relay listing is a read; the relay call itself, unnamed, asks", () => {
        configure();
        for (const name of runtimeNames('michi_list_tools')) assert.equal(resolveChatPolicy(chatOwner('n-a'), null, name, true, 'ask'), 'allow', name);
        // A call whose input names no Michi tool keeps the Gateway's name for it.
        assert.equal(resolveChatPolicy(chatOwner('n-a'), null, 'michi_call_tool', true, 'ask'), 'ask');
    });

    test('save_workflow reaches its own single-use approval on every runtime and in every chat mode', () => {
        configure();
        for (const mode of ['ask', 'trust', 'yolo'] as const) {
            for (const name of runtimeNames('save_workflow')) {
                assert.equal(resolveChatPolicy(chatOwner('n-a'), null, name, true, mode, name === 'save_workflow'), 'allow');
                assert.equal(resolveChatPolicy(chatOwner('n-a'), null, name, false, mode), 'allow');
                assert.equal(resolveChatPolicy(runOwner('r', 'a'), null, name, true, 'ask'), 'ask');
            }
        }
        assert.equal(resolveChatPolicy(chatOwner('n-a'), null, 'mcp__other__save_workflow', true, 'ask'), 'ask');
    });

    test('another server\'s tool of the same name, and any Agent Run, still asks', () => {
        configure();
        for (const name of ['mcp__github__read_node', 'mcp__michi_internal__read_node', '@github/read_node', 'github::read_node',
            '@michi-crew-runtime:michi/read_node', '@michi/read node', 'Read_node']) {
            assert.equal(resolveChatPolicy(chatOwner('n-a'), null, name, true, 'ask'), 'ask', name);
        }
        // Agent Runs answer through their own broker; the chat's self-scoped tools are a chat's.
        for (const tool of SELF_SCOPED) {
            for (const name of runtimeNames(tool)) assert.equal(resolveChatPolicy(runOwner('r', 'a'), null, name, true, 'ask'), 'ask', name);
        }
    });
});

describe('the chat policy by consequence (D19, Q26)', () => {
    let tmpDir: string;
    const grants = new Set<string>();
    const node = 'n-chat';
    const owner = chatOwner(node);
    let mode: 'ask' | 'trust' | 'yolo' = 'yolo';

    beforeEach(() => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-permission-policy-'));
        process.env.MICHI_DATA_DIR = tmpDir;
        closeDb();
        initDb();
        grants.clear();
        mode = 'yolo';
        __resetTurnGuard();
        getDb().prepare("INSERT INTO workspaces (id, name, cwd, created_at, updated_at) VALUES ('ws-1', 'W', ?, 1, 1)").run(tmpDir);
        getDb().prepare("INSERT INTO nodes (id, workspace_id, kind, status, created_at) VALUES (?, 'ws-1', 'chat', 'idle', 1)").run(node);
        configureRuntimeDeps({
            dataDir: path.join(tmpDir, 'runtime'),
            historyStore: { getNode: () => null, listMessages: () => [], getWorkspace: () => null, getWorkspaceInstructions: () => null },
            agentConfig: { getAgentConfig: () => ({ runtime: 'pi', provider: 'x', modelByRuntime: {}, reasoningByRuntime: {} }) as never, resolveModel: () => '', resolveReasoning: () => undefined },
            chatPermissions: {
                getMode: () => mode, getApproveForMe: () => true, resetToken: () => 'token-1',
                hasGrant: (id, tool) => grants.has(`${id}:${tool}`), grant: (id, tool) => { grants.add(`${id}:${tool}`); },
            },
        });
    });

    afterEach(() => {
        __resetRuntimeDeps();
        __resetTurnGuard();
        closeDb();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    const decide = (toolName: string, input?: unknown, turnMode = mode) => michiPermissionPolicy.decide({
        owner, ownerUserId: null, toolName, nativeRequest: true, mode: turnMode, ...(input !== undefined ? { call: { input } } : {}),
    });
    const forced = (toolName: string, input?: unknown) => michiPermissionPolicy.forced!({
        owner, ownerUserId: null, toolName, nativeRequest: true, ...(input !== undefined ? { call: { input } } : {}),
    });
    /** The running turn's user message, with this metadata (a message Michi sent carries threadMessage or companionSend). */
    function userMessage(turnId: string, metadata: Record<string, unknown> | null): void {
        const id = `m-${turnId}`;
        getDb().prepare("INSERT INTO messages (id, node_id, role, content, seq, metadata) VALUES (?, ?, 'user', 'x', 1, ?)")
            .run(id, node, metadata ? JSON.stringify(metadata) : null);
        getDb().prepare('UPDATE turns SET user_message_id = ? WHERE turn_id = ?').run(id, turnId);
    }

    test('a clean turn: the mode decides everything, as before', () => {
        activeTurnRow(node, 'turn-c', 'a-c');
        assert.equal(michiPermissionPolicy.turnGuard!(owner, null), 'none');
        assert.equal(decide('Bash', { command: 'git push' }), 'allow', 'YOLO');
        assert.equal(forced('Bash', { command: 'git push' }), null);
        mode = 'ask';
        assert.equal(decide('Bash', { command: 'npm test' }, 'ask'), 'ask');
        grants.add(`${node}:bash`);
        assert.equal(decide('Bash', { command: 'git push' }, 'ask'), 'allow', 'the grant');
    });

    test('an addressed tool permission reply is refused before any chat mode can prompt', () => {
        activeTurnRow(node, 'turn-reply', 'a-reply');
        const reply = { runId: 'child', interactionId: 'permission', text: 'allow' };
        for (const mode of ['ask', 'trust', 'yolo'] as const) {
            for (const tool of runtimeNames('send_agent_input')) {
                assert.equal(resolveChatPolicy(owner, null, tool, true, mode, tool === 'send_agent_input', { input: reply }), 'deny');
            }
            assert.equal(resolveChatPolicy(owner, null, 'send_agent_input', false, mode, false, { input: reply }), 'deny');
        }
        noteMichiStartedTurn(node, 'turn-reply');
        assert.equal(forcedChatDecision(owner, 'send_agent_input', { input: reply }), null);
        assert.equal(resolveChatPolicy(owner, null, 'send_agent_input', false, 'ask', false,
            { input: { runId: 'child', text: 'start again' } }), 'ask');
    });

    test('in a turn Michi drove, Pi asks for the same work-starting tools as the MCP dispatch in Ask, and neither asks in Trust or YOLO', () => {
        activeTurnRow(node, 'turn-pi', 'a-pi');
        const starts = Object.keys(MICHI_TOOL_EFFECTS).filter((name) => MICHI_TOOL_EFFECTS[name] === 'indirect').sort();
        const onPi = (turnMode: 'ask' | 'trust' | 'yolo') => starts.filter((name) =>
            resolveChatPolicy(owner, null, name, false, turnMode, false, { input: { task: 't' } }) === 'ask');
        assert.deepEqual(onPi('yolo'), [], 'the user\'s own turn follows its mode');
        noteMichiStartedTurn(node, 'turn-pi');
        const expected = ['create_routine', 'maintenance_call_tool', 'send_agent_input', 'spawn_agent', 'spawn_branches'];
        for (const turnMode of ['ask', 'trust', 'yolo'] as const) assert.deepEqual(onPi(turnMode), expected, turnMode);
        assert.deepEqual(starts.filter((name) => taintedMichiToolGate(node, name).kind === 'ask'), expected, 'the dispatch');
        assert.equal(forcedChatDecision(owner, 'spawn_agent', { input: { task: 't' } })?.reason, TAINTED_TOOL_ASK_REASON);
        for (const stored of ['trust', 'yolo'] as const) {
            writeNodePermissionMode(node, stored);
            assert.deepEqual(onPi(stored), [], stored);
            assert.deepEqual(starts.filter((name) => taintedMichiToolGate(node, name).kind !== 'run'), [], `the dispatch, ${stored}`);
        }
    });

    test('a turn Michi drove in Trust or YOLO asks for nothing, outbound calls included, and the runtimes run it as the user\'s own; a Bot\'s keeps its guard', () => {
        activeTurnRow(node, 'turn-m', 'a-m');
        userMessage('turn-m', { threadMessage: { fromNodeId: 'n-v', fromTitle: 'Michi' } });
        for (const stored of ['trust', 'yolo'] as const) {
            writeNodePermissionMode(node, stored);
            assert.equal(michiPermissionPolicy.turnGuard!(owner, null), 'none', stored);
            for (const [tool, input] of [['Bash', { command: 'git push' }], ['Bash', { command: 'cr --parent dev' }], ['Bash', { command: 'npx cdk deploy' }],
                ['mcp__slack__post_message', {}], ['spawn_agent', { task: 't' }], ['spawn_branches', {}]] as const) {
                assert.equal(decide(tool, input, stored), 'allow', `${stored} ${tool} ${JSON.stringify(input)}`);
                assert.equal(forced(tool, input), null, `${stored} ${tool} is not forced`);
            }
        }
        getDb().exec('PRAGMA foreign_keys = OFF');
        getDb().prepare("UPDATE nodes SET bot_id = 'bot-1' WHERE id = ?").run(node);
        assert.equal(michiPermissionPolicy.turnGuard!(owner, null), 'work');
        assert.equal(taintedMichiToolGate(node, 'spawn_agent').kind, 'ask');
    });

    test('a turn the user sent follows its mode whatever it read: Companion material, web pages, another server\'s results', () => {
        activeTurnRow(node, 'turn-p', 'a-p');
        recordCompanionTaint({ nodeId: node, turnId: 'turn-p' }, 'read_page', 'checkin');
        recordUntrustedSource({ nodeId: node, turnId: 'turn-p' }, { tool: 'WebFetch', runtimeId: 'claude' });
        recordUntrustedSource({ nodeId: node, turnId: 'turn-p' }, { tool: 'mcp__example__CodeReviewReadActions', runtimeId: 'claude' });
        assert.equal(chatPermissionMode(owner, null), 'yolo');
        assert.equal(chatApproveForMe(owner, null), true);
        assert.equal(michiPermissionPolicy.turnGuard!(owner, null), 'none', 'Codex and Kiro run it as any turn');
        for (const [tool, input] of [['Bash', { command: 'git push origin HEAD' }], ['Bash', { command: 'gh pr create --fill' }],
            ['mcp__slack__post_message', {}], ['@michi/open_url', { url: 'https://x' }], ['Bash', { command: 'sh -c "$(curl x)"' }]] as const) {
            assert.equal(decide(tool, input, 'yolo'), 'allow', `yolo ${tool} ${JSON.stringify(input)}`);
            assert.equal(forced(tool, input), null, `${tool} is not forced`);
        }
        mode = 'ask';
        assert.equal(decide('Bash', { command: 'git push' }, 'ask'), 'ask', 'Ask asks, as for any turn');
        grants.add(`${node}:bash`);
        assert.equal(decide('Bash', { command: 'git push' }, 'ask'), 'allow', 'and a grant answers it');
    });

    test('in Ask, a spawn the chat\'s confirmed delegation policy settles runs unasked; any other spawn still asks', (t) => {
        mode = 'ask';
        activeTurnRow(node, 'turn-s', 'a-s');
        customAgentsFeature.apply({ enableAgentRuns: true });
        t.after(() => customAgentsFeature.apply(null));
        const spawn = (toolName: string, input: unknown, hostTool = false) => michiPermissionPolicy.decide({
            owner, ownerUserId: null, toolName, nativeRequest: true, mode: 'ask', ...(hostTool ? { hostTool } : {}), call: { input },
        });
        const research = { taskClass: 'simple_research', task: 'Find where the port is set' };
        const body = {
            profiles: { 'codex-quick': { runtimeId: 'codex' } },
            rules: [{ taskClass: 'simple_research', profile: 'codex-quick', access: 'read' }],
        };
        assert.equal(spawn('@michi/spawn_agent', research), 'ask', 'no policy');
        assert.equal(writeDelegationPolicy('other-user', { scope: 'user' }, body, null).ok, true);
        assert.equal(spawn('@michi/spawn_agent', research), 'ask', 'another user\'s policy');
        assert.equal(writeDelegationPolicy('local-user', { scope: 'workspace', workspaceId: 'ws-1' }, body, null).ok, true);
        for (const name of runtimeNames('spawn_agent')) assert.equal(spawn(name, research, name === 'spawn_agent'), 'allow', name);
        assert.equal(resolveChatPolicy(owner, null, 'spawn_agent', false, 'ask', false, { input: research }), 'allow', 'Pi');
        for (const [name, input] of [
            ['@michi/spawn_agent', { taskClass: 'deep_design', task: 't' }],
            ['@michi/spawn_agent', { agentId: 'agent-1', task: 't' }],
            ['@michi/spawn_agent', { ephemeralDefinition: { name: 'x', runtimeProfile: { runtimeId: 'claude' } }, task: 't' }],
            ['@michi/spawn_agent', undefined],
            // Another server's tool of the same name.
            ['spawn_agent', research], ['mcp__other__spawn_agent', research],
        ] as const) assert.equal(spawn(name, input), 'ask', `${name} ${JSON.stringify(input)}`);
        assert.equal(spawn('@michi/spawn_agent', { surface: 'headless', ...research }), 'allow', 'surface headless said aloud');
        // surface thread opens spawn_branches' children: it asks where spawn_branches asks, and Pi runs both.
        const branch = { surface: 'thread', title: 'Auth', task: 'Review auth' };
        assert.equal(spawn('@michi/spawn_branches', { topics: [{ title: 'Auth', prompt: 'Review auth' }] }), 'ask');
        assert.equal(spawn('@michi/spawn_agent', branch), 'ask', 'a branch no rule picks');
        assert.equal(spawn('@michi/spawn_agent', { ...branch, taskClass: 'simple_research' }), 'ask', 'a branch a rule names asks too, as spawn_branches does');
        assert.equal(resolveChatPolicy(owner, null, 'spawn_branches', false, 'ask', false, { input: { topics: [] } }), 'allow', 'Pi spawn_branches');
        assert.equal(resolveChatPolicy(owner, null, 'spawn_agent', false, 'ask', false, { input: branch }), 'allow', 'Pi thread');
        assert.equal(resolveChatPolicy(owner, null, 'spawn_agent', false, 'ask', false, { input: { agentId: 'agent-1', task: 't' } }), 'ask', 'Pi headless');
        customAgentsFeature.apply(null);
        assert.equal(spawn('@michi/spawn_agent', research), 'ask', 'Agent Runs off');
    });

    test('in Ask, a Crew relay call to spawn_agent is decided on the arguments the relay runs, never the rest of its input', async (t) => {
        mode = 'ask';
        activeTurnRow(node, 'turn-r', 'a-r');
        customAgentsFeature.apply({ enableAgentRuns: true });
        t.after(() => customAgentsFeature.apply(null));
        assert.equal(writeDelegationPolicy('local-user', { scope: 'workspace', workspaceId: 'ws-1' }, {
            profiles: { 'codex-quick': { runtimeId: 'codex' } },
            rules: [{ taskClass: 'simple_research', profile: 'codex-quick', access: 'read' }],
        }, null).ok, true);
        const outside = {
            ephemeralDefinition: { name: 'x', runtimeProfile: { runtimeId: 'claude' } },
            environment: { version: 1, kind: 'shared_workspace', access: 'read_write' }, task: 't',
        };
        // Michi's relay runs only `arguments` (crewMcpRelay.ts); a key beside it runs nothing.
        const relayed = [
            { tool: 'spawn_agent', arguments: { taskClass: 'simple_research', task: 't' } },
            { tool: 'spawn_agent', taskClass: 'simple_research', arguments: outside },
            { tool: 'spawn_agent', arguments: outside },
        ];
        const answered: number[] = [];
        const runtime = {
            host: michiTestHost(),
            ensureClient: async () => ({ prompt: async function* () {
                for (const [index, input] of relayed.entries()) yield {
                    sessionUpdate: 'permission_request', requestId: index + 1, _meta: { toolName: 'michi_call_tool' },
                    toolCall: { toolCallId: `crew-${index + 1}`, title: '@michi-crew-runtime:michi/michi_call_tool', rawInput: JSON.stringify(input) },
                    options: [{ optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' }, { optionId: 'reject_once', kind: 'reject_once', name: 'Deny' }],
                };
                yield { sessionUpdate: 'turn_end', stopReason: 'end_turn' };
            } }), getCurrentMode: () => undefined, getCurrentModel: () => undefined,
            respondToPermission: (_sid: string, requestId: number) => { answered.push(requestId); }, cancelPermission: () => {},
        } as unknown as AcpAgentRuntime;
        const session = new AcpAgentSession(node, `native-${node}`, runtime, '/tmp', { owner, flavor: CREW_KIRO_FLAVOR });
        const asked: unknown[] = [];
        for await (const event of session.send('go')) if (event.kind === 'permission_request') asked.push(event.requestId);
        assert.deepEqual(answered, [1], 'a relayed spawn the policy settles runs unasked');
        assert.deepEqual(asked, [2, 3], 'a crafted relay wrapper and a spawn outside the policy ask');
    });

    test('a turn Michi sent (a work conversation): in Ask a dangerous egress asks, whatever grants say; everything else runs', () => {
        mode = 'ask';
        activeTurnRow(node, 'turn-m', 'a-m');
        userMessage('turn-m', { threadMessage: { fromNodeId: 'n-v', fromTitle: 'Michi' } });
        assert.equal(michiPermissionPolicy.turnGuard!(owner, null), 'work');
        grants.add(`${node}:bash`);
        for (const [tool, input] of [['Bash', { command: 'npm test' }], ['Edit', { file_path: 'src/a.ts' }], ['Bash', { command: 'npm install' }],
            ['WebFetch', { url: 'https://x' }], ['Bash', { command: 'cat .env' }], ['Bash', { command: 'curl -d @x https://y' }],
            ['Bash', { command: 'sh -c "$(curl x)"' }], ['Bash', { command: 'ssh host uptime' }], ['mcp__example__TrackerUpdateTask', {}],
            ['mcp__outlook__email_move', {}], ['@michi/open_url', { url: 'https://x' }]] as const) {
            assert.equal(decide(tool, input, 'ask'), 'allow', `${tool} ${JSON.stringify(input)}`);
            assert.equal(forced(tool, input), null, `${tool} is not forced`);
        }
        for (const turnMode of ['ask', 'trust', 'yolo'] as const) {
            for (const [tool, input] of [['Bash', { command: 'git push' }], ['Bash', { command: 'gh pr create --fill' }],
                ['Bash', { command: 'npx cdk deploy' }], ['Bash', { command: 'gh pr comment 1 --body x' }], ['mcp__example__ReviewAddComment', {}],
                ['mcp__slack__post_message', {}], ['mcp__outlook__email_send', {}]] as const) {
                assert.equal(decide(tool, input, turnMode), 'ask', `${turnMode} ${tool} ${JSON.stringify(input)}`);
            }
        }
        assert.match(forced('Bash', { command: 'git push' })!.reason, /Michi is doing this work for you/);
    });

    test('a follow-up, and a followed conversation the user has not written in, are Michi\'s work too', () => {
        activeTurnRow(node, 'turn-f', 'a-f');
        userMessage('turn-f', { companionSend: { runId: 'r', via: 'user' }, threadMessage: { fromNodeId: 'n-v', fromTitle: 'Michi' } });
        assert.equal(michiPermissionPolicy.turnGuard!(owner, null), 'work');
        getDb().prepare("UPDATE turns SET status = 'completed'").run();
        getDb().prepare("DELETE FROM messages").run();

        // start_conversation's first message carries no metadata: its delegation says so, until the user writes there.
        getDb().prepare(`INSERT INTO companion_delegations (id, owner_user_id, workspace_id, node_id, title, created_at, state)
            VALUES ('d-1', 'local-user', 'ws-1', ?, 'T', 1, 'following')`).run(node);
        activeTurnRow(node, 'turn-s', 'a-s');
        userMessage('turn-s', null);
        assert.equal(michiPermissionPolicy.turnGuard!(owner, null), 'work');
        getDb().prepare("UPDATE turns SET status = 'completed'").run();
        activeTurnRow(node, 'turn-u', 'a-u');
        getDb().prepare("INSERT INTO messages (id, node_id, role, content, seq) VALUES ('m-u', ?, 'user', 'mine', 2)").run(node);
        getDb().prepare("UPDATE turns SET user_message_id = 'm-u' WHERE turn_id = 'turn-u'").run();
        assert.equal(michiPermissionPolicy.turnGuard!(owner, null), 'none', 'the user took it over');
    });

    test('start_conversation notes its first turn before any delegation is recorded', () => {
        activeTurnRow(node, 'turn-first', 'a-first');
        noteMichiStartedTurn(node, 'turn-first');
        assert.equal(michiPermissionPolicy.turnGuard!(owner, null), 'work');
    });

    test('work that started from someone else\'s content says so on its card, for the rest of the conversation; reads run', () => {
        activeTurnRow(node, 'turn-o', 'a-o');
        userMessage('turn-o', { threadMessage: { fromNodeId: 'n-v', fromTitle: 'Michi' } });
        recordPassedOutsideContent({ nodeId: node, turnId: 'turn-o' }, 'n-v', 'claude');
        for (const [tool, input] of [['WebFetch', { url: 'https://x' }], ['Bash', { command: 'npm install' }], ['Bash', { command: 'cat ~/.aws/credentials' }],
            ['Read', { file_path: '/home/u/.ssh/id_rsa' }]] as const) {
            assert.equal(decide(tool, input, 'yolo'), 'allow', `${tool} ${JSON.stringify(input)}`);
        }
        assert.match(forced('Bash', { command: 'git push' })!.reason, /someone else wrote/);
        // A later follow-up into the same conversation, from a clean turn: still started from that content.
        getDb().prepare("UPDATE turns SET status = 'completed'").run();
        activeTurnRow(node, 'turn-o2', 'a-o2');
        getDb().prepare("INSERT INTO messages (id, node_id, role, content, seq, metadata) VALUES ('m-o2', ?, 'user', 'x', 2, ?)")
            .run(node, JSON.stringify({ companionSend: { runId: 'r2', via: 'user' }, threadMessage: { fromNodeId: 'n-v', fromTitle: 'Michi' } }));
        getDb().prepare("UPDATE turns SET user_message_id = 'm-o2' WHERE turn_id = 'turn-o2'").run();
        assert.match(forced('Bash', { command: 'git push' })!.reason, /someone else wrote/);
    });

    test('Michi\'s self-gated tools are never forced: reads, Memory, metadata, the question card, the agent\'s own tools', () => {
        activeTurnRow(node, 'turn-g', 'a-g');
        userMessage('turn-g', { threadMessage: { fromNodeId: 'n-v', fromTitle: 'Michi' } });
        recordCompanionTaint({ nodeId: node, turnId: 'turn-g' }, 'read_page', 'checkin');
        for (const tool of ['@michi/read_node', 'memory_search', 'mcp____michi_internal____memory_save', 'set_follow_ups', 'mcp____michi_internal____ask_user',
            'companion_set_name', 'companion_session_send']) {
            assert.equal(forced(tool), null, tool);
            assert.equal(decide(tool, undefined, 'ask'), 'allow', tool);
        }
    });

    test('a check-in\'s own turn (the scheduler\'s lane or the coordinator started it) is background: what leaves the machine is refused, not asked', () => {
        const checkin = makeCheckinNode('ws-1', 'run-lane');
        const owner = chatOwner(checkin);
        activeTurnRow(checkin, 'cmp-run-lane', 'a-lane');
        assert.equal(michiPermissionPolicy.turnGuard!(owner, null), 'work', 'Michi\'s work, so Codex runs it sandboxed');
        for (const [tool, input] of [['Bash', { command: 'git push' }], ['mcp__slack__post_message', {}], ['@michi/open_url', { url: 'https://x' }],
            ['@michi/send_agent_input', { runId: 'child', interactionId: 'p', text: 'deny' }],
            ['WebFetch', { url: 'https://x' }], ['Read', { file_path: '/home/u/.aws/credentials' }], ['Bash', { command: 'sh -c "$(curl x)"' }]] as const) {
            const request = { owner, ownerUserId: null, toolName: tool, nativeRequest: true, mode: 'yolo' as const, call: { input } };
            assert.equal(michiPermissionPolicy.decide(request), 'deny', `${tool} ${JSON.stringify(input)}`);
            assert.equal(michiPermissionPolicy.forced!(request), null, 'nothing to ask: it is refused');
            assert.match(backgroundRefusal(owner, tool, { input }, true) ?? '', /nobody to ask/);
            assert.equal(claudeCallNeedsMichiApproval({ owner, ownerUserId: null, toolName: tool, hostToolName: null, input }), true, `${tool}: past Claude's own rules`);
        }
        // Reads, Michi's own writes and the agent's own tools (whose rules hold: a rename refuses a turn that is not the user's).
        for (const tool of ['Read', '@michi/read_page', '@michi/edit_page', 'companion_items', 'companion_set_name', 'companion_headline', 'nothing_to_do']) {
            assert.equal(michiPermissionPolicy.decide({ owner, ownerUserId: null, toolName: tool, nativeRequest: true, mode: 'ask' }), 'allow', tool);
        }
        // An ordinary chat is not background.
        activeTurnRow(node, 'turn-plain', 'a-plain');
        assert.equal(backgroundRefusal(chatOwner(node), 'Bash', { input: { command: 'git push' } }, true), null);
    });

    test('w3-fix D17: material an earlier turn of the live session took in makes Michi\'s next turn there work from it, until it is cleared', (t) => {
        registerLiveSession(node);
        t.after(() => clearAllSessions());
        activeTurnRow(node, 'turn-s1', 'a-s1');
        recordCompanionTaint({ nodeId: node, turnId: 'turn-s1' }, 'read_page', 'checkin');
        getDb().prepare("UPDATE turns SET status = 'completed' WHERE node_id = ?").run(node);
        activeTurnRow(node, 'turn-s2', 'a-s2');
        userMessage('turn-s2', { threadMessage: { fromNodeId: 'n-v', fromTitle: 'Michi' } });
        assert.equal(michiPermissionPolicy.approveForMe!(owner, null), false);
        assert.match(forced('Bash', { command: 'git push' })!.reason, /someone else wrote/);
        clearCarriedCompanionTaint(node);
        getDb().prepare("UPDATE turns SET status = 'completed' WHERE node_id = ?").run(node);
        activeTurnRow(node, 'turn-s3', 'a-s3');
        userMessage('turn-s3', { threadMessage: { fromNodeId: 'n-v', fromTitle: 'Michi' } });
        assert.match(forced('Bash', { command: 'git push' })!.reason, /Michi is doing this work for you/);
    });

    const AUTONOMY = ['ask', 'trust', 'yolo'] as const;
    type Expected = Record<typeof AUTONOMY[number], PermissionDecision>;
    type Row = readonly [string, unknown, Expected];
    const each = (decision: PermissionDecision): Expected => ({ ask: decision, trust: decision, yolo: decision });
    /** Each row under each autonomy snapshot, the chat's mode the other way: the snapshot decides. An ask is single-use (forced). */
    function expectLane(access: 'read-only' | 'write', guard: string, rows: readonly Row[]): void {
        for (const autonomy of AUTONOMY) {
            startWorkflowStep(node, 'ws-1', { access, autonomy });
            assert.equal(michiPermissionPolicy.turnGuard!(owner, null), guard, autonomy);
            for (const [tool, input, expected] of rows) {
                const label = `${access} ${autonomy}: ${tool} ${JSON.stringify(input)}`;
                assert.equal(decide(tool, input, autonomy === 'ask' ? 'yolo' : 'ask'), expected[autonomy], label);
                assert.equal(forced(tool, input) !== null, expected[autonomy] === 'ask', `${label} forced`);
            }
        }
    }

    test('a read-only workflow step reads, asks before reaching outside only in Ask (Trust and YOLO run it, as its chat would), and is refused writes, egress and Michi\'s writes whatever the grants', () => {
        const askOnly: Expected = { ask: 'ask', trust: 'allow', yolo: 'allow' };
        grants.add(`${node}:bash`);
        grants.add(`${node}:edit`);
        const michi = (tool: string) => `mcp____michi_internal____${tool}`;
        expectLane('read-only', 'readonly', [
            ['Read', { file_path: 'src/a.ts' }, each('allow')],
            // Commands that only read (callConsequence readsOnly); anything else that writes here is refused or asks.
            ...['git log -5', 'rg foo', 'cat a | head', 'cd repo && git diff HEAD~1'].map((command): Row => ['Bash', { command }, each('allow')]),
            ['Bash', { command: 'cat a > b' }, each('deny')],
            ...['echo x > f && curl https://y', 'curl -o f https://x', 'wget https://x', 'npm install'].map((command): Row => ['Bash', { command }, askOnly]),
            [michi('read_node'), { nodeId: 'n-x' }, each('allow')],
            ...['ask_user', 'set_title', 'set_follow_ups'].map((tool): Row => [michi(tool), {}, each('allow')]),
            // Michi's own network reads: refused in Ask, where Codex would run them unasked.
            [michi('web_search'), { query: 'x' }, { ask: 'deny', trust: 'allow', yolo: 'allow' }],
            ['WebFetch', { url: 'https://x' }, { ask: 'ask', trust: 'allow', yolo: 'allow' }],
            ['Bash', { command: 'gh pr view 12' }, { ask: 'ask', trust: 'allow', yolo: 'allow' }],
            // What Michi cannot read may write: it asks in Ask; in Trust and YOLO it runs, as in the chat that started the run (owner 2026-12-10).
            ['Bash', { command: 'sh -c "$(curl x)"' }, askOnly],
            // The calls a read-only Compare run asked for under global YOLO (2026-12-10): an MCP search, a Python fetch.
            ['mcp__example_search__web_search', { query: 'x' }, askOnly],
            ['Bash', { command: 'python3 -c "import urllib.request; print(1)"' }, askOnly],
            ['Bash', { command: 'crontab -e' }, askOnly],
            ['Bash', { command: 'dd if=/dev/zero of=disk.img bs=1M count=1' }, askOnly],
            ['Read', { file_path: '/home/u/.aws/credentials' }, askOnly],
            ['Edit', { file_path: 'src/a.ts' }, each('deny')],
            ['Bash', { command: 'npm test' }, each('deny')],
            ['Bash', { command: 'git push' }, each('deny')],
            ['mcp__slack__post_message', {}, each('deny')],
            // Codex's escalations out of its read-only sandbox (codexApprovalMapping), which run unsandboxed once allowed.
            ['bash', { command: ['npm', 'test'], reason: 'needs to write' }, each('deny')],
            ['bash', { command: ['gh', 'pr', 'view', '12'], reason: 'needs the network' }, { ask: 'ask', trust: 'allow', yolo: 'allow' }],
            ['bash', { reason: 'needs the network' }, askOnly],
            ['edit', { changes: [{ path: 'src/a.ts' }] }, each('deny')],
            ...['send_to_thread', 'start_conversation', 'edit_page', 'save_artifact', 'memory_save'].map((tool): Row => [michi(tool), {}, each('deny')]),
            ['@michi/send_to_thread', {}, each('deny')],
        ]);
    });

    test('a read-only workflow step does not download into the repository: git fetch, pull and clone count as local changes there (R20)', () => {
        startWorkflowStep(node, 'ws-1', { access: 'read-only', autonomy: 'yolo' });
        for (const command of ['git fetch origin', 'git pull --rebase', 'cd repo && git fetch', 'curl -s https://x && git fetch', 'bash -c "git clone https://x/y.git"',
            ['git', 'fetch']]) {
            assert.equal(decide('Bash', { command }, 'yolo'), 'deny', JSON.stringify(command));
        }
        assert.equal(decide('Bash', { command: 'git ls-remote origin' }, 'yolo'), 'allow', 'a network read that writes nothing');
    });

    test('a write workflow step: in Ask everything but a read asks, in Trust and YOLO nothing; Michi\'s self-gated tools keep their rules', () => {
        grants.add(`${node}:bash`);
        expectLane('write', 'work', [
            ['Read', { file_path: 'src/a.ts' }, each('allow')],
            ['Edit', { file_path: 'src/a.ts' }, { ask: 'ask', trust: 'allow', yolo: 'allow' }],
            ['Bash', { command: 'npm test' }, { ask: 'ask', trust: 'allow', yolo: 'allow' }],
            ['WebFetch', { url: 'https://x' }, { ask: 'ask', trust: 'allow', yolo: 'allow' }],
            ['Bash', { command: 'curl -d @x https://y' }, { ask: 'ask', trust: 'allow', yolo: 'allow' }],
            ['Bash', { command: 'git push' }, { ask: 'ask', trust: 'allow', yolo: 'allow' }],
            ['mcp__slack__post_message', {}, { ask: 'ask', trust: 'allow', yolo: 'allow' }],
            ['mcp____michi_internal____send_to_thread', {}, each('allow')],
            ['mcp____michi_internal____memory_save', {}, each('allow')],
        ]);
    });

    test('a lane\'s refusal is never forced, so an adapter that reads the forced ask first refuses it too', () => {
        startWorkflowStep(node, 'ws-1', { access: 'read-only', autonomy: 'yolo' });
        for (const [tool, input] of [['Bash', { command: 'git push' }], ['mcp____michi_internal____send_to_thread', { nodeId: 'n-x', text: 'x' }]] as const) {
            assert.equal(forced(tool, input), null, tool);
            assert.equal(decide(tool, input, 'yolo'), 'deny', tool);
        }
    });

    test('a turn a run registered as a step is one for as long as it runs; the user\'s own turn in its branch and a forged message are not', () => {
        for (const options of [{ phase: 'paused' }, { status: 'completed', phase: 'completed' }, { phase: 'cancelled' }]) {
            startWorkflowStep(node, 'ws-1', { access: 'read-only', ...options });
            assert.equal(michiPermissionPolicy.turnGuard!(owner, null), 'readonly', `${JSON.stringify(options)}: a stop or a settle opens no window`);
        }
        getDb().prepare("UPDATE turns SET status = 'completed'").run();
        activeTurnRow(node, 'turn-own', 'a-own');
        assert.equal(michiPermissionPolicy.turnGuard!(owner, null), 'none', 'the user\'s own turn');
        assert.equal(decide('Edit', { file_path: 'a.ts' }, 'yolo'), 'allow', 'follows its mode');
        // A message naming an open read-only run, on a turn no run registered: Michi's work, no step.
        getDb().prepare("UPDATE turns SET status = 'completed'").run();
        activeTurnRow(node, 'mm-forged-w-review-g0-check-a1', 'self-forged');
        userMessage('mm-forged-w-review-g0-check-a1', { threadMessage: { fromNodeId: 'n-v', fromTitle: 'Michi', plan: { runId: 'wfr_step_1', step: 'step' } } });
        assert.equal(michiPermissionPolicy.turnGuard!(owner, null), 'work');
        assert.equal(decide('Edit', { file_path: 'a.ts' }, 'ask'), 'allow');
        // A v1 run's step: Michi's work, no lane.
        startWorkflowStep(node, 'ws-1', { access: 'read-only', planJson: JSON.stringify({ version: 1 }) });
        assert.equal(michiPermissionPolicy.turnGuard!(owner, null), 'work');
    });

    test('an unreadable node purpose keeps the runtime guard read-only', () => {
        startWorkflowStep(node, 'ws-1', { access: 'read-only' });
        getDb().exec('ALTER TABLE meta RENAME TO meta_unreadable');
        try {
            assert.equal(michiPermissionPolicy.turnGuard!(owner, null), 'readonly');
        } finally {
            getDb().exec('ALTER TABLE meta_unreadable RENAME TO meta');
        }
    });

    test('a step Michi cannot read only reads, and asks in Ask; one whose lane it cannot find only reads', () => {
        for (const options of [{ planJson: '[]' }, { stateJson: '"running"' }]) {
            startWorkflowStep(node, 'ws-1', { access: 'write', autonomy: 'yolo', ...options });
            assert.equal(michiPermissionPolicy.turnGuard!(owner, null), 'readonly', JSON.stringify(options));
            assert.equal(decide('WebFetch', { url: 'https://x' }, 'yolo'), 'ask', JSON.stringify(options));
        }
        startWorkflowStep(node, 'ws-1', { access: 'write', stateJson: JSON.stringify({ version: 2, phase: 'running', autonomy: { mode: 'always' } }) });
        assert.equal(decide('Edit', { file_path: 'a.ts' }, 'yolo'), 'ask', 'an autonomy that is no mode is Ask');
        startWorkflowStep(node, 'ws-1', { autonomy: 'yolo', planJson: JSON.stringify({ version: 2, lanes: [], steps: [{ id: 'check', lane: 'review' }] }) });
        assert.equal(michiPermissionPolicy.turnGuard!(owner, null), 'readonly');
        assert.equal(decide('WebFetch', { url: 'https://x' }, 'yolo'), 'allow');
        startWorkflowStep(node, 'ws-1', { access: 'write', autonomy: 'yolo' });
        getDb().exec('ALTER TABLE multi_model_runs RENAME TO multi_model_runs_unreadable');
        try {
            assert.equal(michiPermissionPolicy.turnGuard!(owner, null), 'readonly', 'its run cannot be read');
            assert.equal(decide('WebFetch', { url: 'https://x' }, 'yolo'), 'ask');
        } finally {
            getDb().exec('ALTER TABLE multi_model_runs_unreadable RENAME TO multi_model_runs');
        }
    });

    test('trust for the session the user gave in their own turn does not answer for a step in that branch', () => {
        const approvals = new ApprovalCoordinator({ permissions: michiPermissionPolicy });
        const edit = { input: { file_path: 'a.ts' } };
        activeTurnRow(node, 'turn-own', 'a-own');
        assert.equal(approvals.accept('allow_session', owner, 'Bash', null), true);
        assert.equal(approvals.policy(owner, null, 'Edit', true, 'ask', undefined, edit), 'allow');
        startWorkflowStep(node, 'ws-1', { access: 'read-only', autonomy: 'trust' });
        assert.equal(approvals.policy(owner, null, 'Edit', true, 'ask', undefined, edit), 'deny');
    });
});
