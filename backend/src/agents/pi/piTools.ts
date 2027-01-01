import { hostOwner } from '../ownerMapping';
import { openUrlTool } from '../openUrlTool';
import { askBeforeTaintedTool, readOnlyRunRefusal, taintedMichiToolGate, workflowLaneRefusal } from '../taintedToolGate';
import { readConversationUpdatesTool } from '../conversationUpdatesTool';
import { chatNodeOf, isRunOwner, runIdOfOwner } from '../ownerMapping';
import { reportConversationNoChange } from '../../services/scheduledJobs/conversationBatch';
import { chatSettingsTool } from '../../services/chatSettings';
import { michiDocsTool } from '../../services/michiDocs';
import { michiSkillsTool } from '../../services/skills/michiSkillsTool';
import { listWorkflowsTool } from '../../services/workflows/listWorkflowsTool';
import { spawnBranchesOffered } from '../../services/spawnLimits';
import { isSpawnedBranch, spawnBranchesToolResult, type AgentToolBridge, type SpawnedBranch } from "../toolBridge";
import {
    AGENT_RUN_TOOL_NAMES,
    type AgentRunToolInvoker,
} from "../runToolBridge";
import {
    listEnabledBuiltinTools,
    AGENT_RUN_TOOL_DEFINITIONS,
    agentRunToolDefinition,
    SUBMIT_AGENT_RESULT_DEFINITION,
    type ParamField,
    type ParamObjectShape,
    type ParamSpec,
} from "../builtinTools";
import { getRuntimeDeps } from "../runtimeDeps";
import { listReadyModelsTool, proposeMultiModelPlanTool, type MultiModelToolCaller } from "../multiModelTool";
import { proposeWorkflowTool, runWorkflowTool } from "../workflowScriptTool";
import { LOCAL_AGENT_OWNER_ID } from "../../services/agentOwner";
import {
    listPanesTool,
    waitPaneTool,
    type PaneInspectionToolBinding,
} from "../paneInspectionTools";
import { inspectPaneAnywhere, readPaneOutputAnywhere } from "../../services/crossMachine/crossMachineReads";
import { assertWithinCwd, PathSandboxError, resolveToCwd } from "../tools/pathSandbox";
import { executeRead, type TurnImageQuota } from "../tools/read";
import { executeLs } from "../tools/ls";
import { executeGrep } from "../tools/grep";
import { executeFind } from "../tools/find";
import { executeWrite } from "../tools/write";
import { executeEdit } from "../tools/edit";
import type { ToolResult } from "../tools/types";
import { executeBash } from "../tools/bash";
import { imageEventPayload, resolveShowImage, shownImage, type ShownImage } from "michi-runtime/internal/core/showImage";
import { prepareShowBlocks } from "../showBlocks";
import { STEPS_TOOL, stepsTool } from "../stepsTool";
import { askUserThreadMessageApprover, sendToThreadTool } from "../threadMessageTool";
import { showToUserTool } from "../showToUser";
import { askUserScheduledJobApprover, scheduledJobTool, type ScheduledJobToolName } from "../scheduledJobTools";
import { memoryTool } from "../memoryTools";
import { MEMORY_TOOL_LABELS } from "../memoryToolNames";
import { TEMPORARY_CHAT_MESSAGE, paneArgumentNodeIds, temporaryChatRefuses } from "../../services/globalContext";
import { type ArtifactToolName } from "../artifactToolNames";
import { writeArtifactTool, artifactTool, type ArtifactApprovalRequest, type DeletedArtifact } from "../artifactTools";
import { askUserApprover, withHostApprovalCall } from "../hostApproval";
import { workspaceInstructionsTool } from "../workspaceInstructionsTool";
import { CHAT_EDIT_TOOLS } from "../chatEditTools";
import { manageThreadsTool } from "../manageThreadsTool";
import { formatWebSearchForAgent, isWebSearchEnabled, searchWeb } from "../../services/webSearch";
import { fetchContent, formatFetchContentForAgent } from "../../services/webFetch";

const SCHEDULED_JOB_TOOL_LABELS: Record<ScheduledJobToolName, string> = {
    list_scheduled_jobs: "List scheduled jobs",
    create_scheduled_job: "Create scheduled job",
    update_scheduled_job: "Change scheduled job",
    run_scheduled_job: "Run scheduled job",
    delete_scheduled_job: "Delete scheduled job",
};

const ARTIFACT_TOOL_LABELS: Record<ArtifactToolName, string> = {
    list_artifacts: "List artifacts",
    search_artifacts: "Search artifacts",
    delete_artifact: "Delete artifact",
};
import type { NormalizedEvent } from "../../services/chatEvents";
import { RUN_EXTERNAL_TOOL_NAMES, isRunExternalTool, type AgentRunToolCallMeta } from 'michi-runtime/internal/contract/tools';
import type { RuntimePermissionBroker, RuntimeSessionOwner, RuntimeToolProfile } from "../types";
import {
    SUBMIT_AGENT_RESULT_TOOL,
    invokeRunExternalTool,
    type RunWorkerToolProfile,
} from "../runs/runWorkerTools";
import { assistantToolsFor, runAssistantTool } from "../../assistant/tools";
import { assistantPurposeOf, isAssistantWorkspace } from "../../assistant/identity";
import { PI_MAIN_EXTRA, PI_NATIVE_TOOL_NAMES } from "../../assistant/policy";
import { PAGE_WRITE_TOOL_NAMES } from 'michi-shared';
import { PAGE_TOOL_NAMES, type ActivePageTurnAttributionGetter, type PageToolName } from '../pageToolNames';
import { runPageTool } from '../pageTools';
import { isMaintenanceProfile } from '../maintenancePolicy';
import { scriptWorkflowsFeature } from '../../services/workflows/featureGate';
import { isScriptRunBranch } from '../../services/workflows/store';
import { SUBMIT_RESULT_DESCRIPTION, SUBMIT_RESULT_TOOL, submitResultText, workflowStepFor } from '../../services/workflows/structuredResult';
import { buildPiTodoTool, type PiTodoList } from './piTodoTool';
import { buildPiAskUserTool, piAskUserChannel, type PiUserInputRequester } from './piAskUser';
import { PI_EXIT_PLAN_TOOL } from './piModes';
import { BOT_TOOLS, BOT_TOOLS_READY, assertBotToolAllowed, botCallerForSession, botToolAllowed, botToolFailure, runBotTool } from '../botTools';

/**
 * Build the AgentTool[] array fed to pi-agent-core.
 *
 * Title and follow-ups are emitted as inline `[TITLE:]` / `[FOLLOW-UP n/3:]`
 * sentinels in the LLM's text stream — not as tools — so this factory
 * handles the side-effect tools (spawn_branches, save_artifact, update_artifact) and the
 * read-only globalContext tools (list_threads, search_messages, read_node).
 *
 * spawn_branches forces sequential execution because it mutates the chat
 * graph; if a single assistant response ever included another tool call
 * alongside it, parallel execution could race the parent's child registry.
 */

export interface BuildPiToolsOpts {
    bridge: AgentToolBridge;
    cwd: string;
    parentChatId: string;
    /** Workspace this session is bound to. null when the session predates workspaceId threading or the lookup failed. */
    workspaceId: string | null;
    enableFollowUps: boolean;
    /** Per-turn cumulative image-byte budget shared by all read calls. */
    imageQuota: TurnImageQuota;
    /**
     * Session-scoped set of absolute paths the agent has successfully read.
     * read writes; write/edit consult so the agent can't blindly overwrite
     * or edit a file it hasn't actually seen.
     */
    seenPaths: Set<string>;
    /** typebox `Type` namespace, fetched at call time from pi-ai. */
    Type: any;
    /**
     * Better-Auth user id of the chat owner. Forwarded to executeBash so cloud
     * mode can apply an explicit env allowlist (hiding MICHI_ENCRYPTION_KEY etc.).
     * Required in cloud mode: without it bash refuses to run. Null / undefined
     * on desktop, where bash keeps the full process.env.
     */
    ownerUserId?: string | null;
    /**
     * Push a side-effect NormalizedEvent (an inline `image` or `blocks`) into the
     * active turn's event queue. show_image and show_blocks use this to draw in
     * the reply without feeding it into the LLM's context. No-op if no turn is active.
     */
    emitImage?: (ev: NormalizedEvent) => void;
    /**
     * The session's user question channel. Present → the catalog offers
     * ask_user, and a send_to_thread, scheduled job or delete_artifact
     * approval asks through it; absent (maintenance access, internal
     * catalogs) → neither, and such an approval fails closed.
     */
    requestUserInput?: PiUserInputRequester;
    /**
     * Present only in a chat with work modes (PiSession.supportsModes): the
     * catalog then offers exit_plan_mode, which resolves with the tool's result text.
     */
    exitPlanMode?: (plan: string, signal?: AbortSignal) => Promise<string>;
    /** Session-bound generic Agent tools resolved by PiSession. */
    agentRunTools?: AgentRunToolInvoker | null;
    owner?: RuntimeSessionOwner;
    runPermissionBroker?: RuntimePermissionBroker;
    askRunPermission?: (name: string, input: Record<string, unknown>, signal?: AbortSignal) => Promise<boolean>;
    toolProfile?: RuntimeToolProfile;
    /** Canonical attribution for this session's currently owning send. */
    getActivePageTurnAttribution?: ActivePageTurnAttributionGetter;
    /** The session's todo list. Absent: no todo tool (assistant and restricted catalogs never get one). */
    todoList?: PiTodoList;
    /**
     * Skill folders outside the workspace that read, ls, grep and find may
     * open, read-only. Asked on every call, so a skill run later counts.
     */
    skillReadRoots?: () => readonly string[];
}

/**
 * pi-agent-core treats a resolved execute() promise as success unless its
 * afterToolCall hook explicitly overrides the error flag. Michi's built-in
 * tools return `{ isError: true }` for expected failures (sandbox rejection,
 * missing file, non-zero bash exit), so bridge that contract here.
 */
export function piToolResultErrorOverride(context: {
    result: unknown;
    isError: boolean;
}): { isError: true } | undefined {
    if (context.isError) return undefined;
    if (
        context.result
        && typeof context.result === "object"
        && (context.result as { isError?: unknown }).isError === true
    ) {
        return { isError: true };
    }
    return undefined;
}

function paramToTypebox(spec: ParamSpec, Type: any): any {
    if (spec === "string") return Type.String();
    if (spec === "number") return Type.Number();
    if (spec === "integer") return Type.Integer();
    if (spec === "boolean") return Type.Boolean();
    if ("anyOf" in spec) return Type.Union(spec.anyOf.map(item => paramToTypebox(item, Type)));
    if ("array" in spec) return Type.Array(spec.array === "string" && spec.itemMinLength !== undefined ? Type.String({ minLength: spec.itemMinLength }) : paramToTypebox(spec.array, Type));
    const shape: Record<string, any> = {};
    for (const [k, v] of Object.entries(spec.object)) shape[k] = fieldToTypebox(v, Type);
    return Type.Object(shape, spec.additionalProperties === undefined ? {} : { additionalProperties: spec.additionalProperties });
}

/**
 * Wrap a tool's top-level parameter object with a required __tool_use_purpose
 * field so pi-agent-core's tool_execution_start event carries a one-line
 * description the UI can show next to the tool chip — same field Kiro path
 * extracts from kiro-cli's rawInput.
 */
function withPurposeField(parameters: ParamObjectShape, Type: any): any {
    const shape: Record<string, any> = {
        __tool_use_purpose: {
            ...Type.String(),
            description:
                "One short sentence stating why you're calling this tool — shown to the user as context. Always include this.",
        },
    };
    for (const [k, v] of Object.entries(parameters.object)) shape[k] = fieldToTypebox(v, Type);
    return Type.Object(shape);
}

function fieldToTypebox(field: ParamField, Type: any): any {
    let schema: any;
    if (field.enum && field.type === "string") {
        schema = field.enum.length > 0
            ? Type.Union(field.enum.map((v) => Type.Literal(v)))
            : Type.String();
    } else {
        schema = paramToTypebox(field.type, Type);
    }
    if (field.const !== undefined) schema = Type.Literal(field.const);
    for (const key of ['minimum', 'maximum', 'minLength', 'minItems'] as const) {
        if (field[key] !== undefined) schema = { ...schema, [key]: field[key] };
    }
    if (field.description) schema = { ...schema, description: field.description };
    return field.optional ? Type.Optional(schema) : schema;
}

/**
 * The Michi assistant's own Pi tools (assistant/tools.ts): V's catalog or a
 * check-in's, as the conversation's purpose picks; the agent's tools read who
 * started the turn from the session's turn attribution.
 */
function buildPiAssistantTools(opts: BuildPiToolsOpts): any[] {
    const owner = opts.owner;
    const nodeId = chatNodeOf(owner) ?? null;
    // No Desk tools while Agent Desk is off.
    return assistantToolsFor(assistantPurposeOf(nodeId)).map((tool) => ({
        name: tool.name,
        label: tool.label,
        description: tool.description,
        parameters: withPurposeField(tool.parameters, opts.Type),
        ...(tool.sequential ? { executionMode: "sequential" as const } : {}),
        execute: async (_id: string, args: any, signal?: AbortSignal) => {
            const { __tool_use_purpose: _purpose, ...input } = (args ?? {}) as Record<string, unknown>;
            const result = await runAssistantTool(tool, {
                ownerUserId: opts.ownerUserId ?? null,
                workspaceId: opts.workspaceId,
                nodeId,
                approveThreadMessage: askUserThreadMessageApprover(piAskUserChannel(opts.requestUserInput, signal)),
                approveScheduledJob: askUserScheduledJobApprover(piAskUserChannel(opts.requestUserInput, signal)),
                getActivePageTurnAttribution: opts.getActivePageTurnAttribution,
                showImage: (inputPath, caption) => showPiImage(opts.cwd, opts.emitImage, inputPath, caption),
            }, input);
            return { ...result, details: result };
        },
    }));
}

/** Finds an image in the session's folder and shows it in the reply; the model never reads it. */
function showPiImage(cwd: string, emitImage: BuildPiToolsOpts["emitImage"], inputPath: string, caption: string | undefined):
    ShownImage | { error: string } {
    const r = resolveShowImage(cwd, inputPath);
    if (!r.ok) return { error: r.error };
    const shown = shownImage(r);
    emitImage?.({ kind: "host_event", type: "image", payload: imageEventPayload(shown, caption) });
    return shown;
}

/**
 * What V keeps on Pi beside its Michi catalog (DESIGN-v2 §2.3): Pi's native
 * file and command tools, and the builtins ⌘J had there (PI_MAIN_EXTRA).
 */
const PI_MAIN_KEPT: ReadonlySet<string> = new Set([...PI_NATIVE_TOOL_NAMES, ...PI_MAIN_EXTRA]);

function isWithin(absolutePath: string, root: string): boolean {
    try {
        assertWithinCwd(absolutePath, root);
        return true;
    } catch (error) {
        if (error instanceof PathSandboxError) return false;
        throw error;
    }
}

/**
 * Where a read-only file tool runs: the workspace, or the skill folder that
 * holds the path. That folder is then the call's sandbox root, so its files
 * can be read; write, edit and bash keep the workspace.
 */
function readSandbox<A extends { path?: string }>(args: A, cwd: string, skillRoots: readonly string[]): { root: string; args: A } {
    if (args.path === undefined || skillRoots.length === 0) return { root: cwd, args };
    const absolute = resolveToCwd(args.path, cwd);
    if (isWithin(absolute, cwd)) return { root: cwd, args };
    const root = skillRoots.find((dir) => isWithin(absolute, dir));
    return root ? { root, args: { ...args, path: absolute } } : { root: cwd, args };
}

export function buildPiTools(opts: BuildPiToolsOpts): any[] {
    const caller = () => botCallerForSession({
        nodeId: chatNodeOf(opts.owner), ownerUserId: opts.ownerUserId,
        turnId: opts.getActivePageTurnAttribution?.()?.turnId,
    });
    const boundBot = caller();
    const purpose = assistantPurposeOf(chatNodeOf(opts.owner));
    // The assistant's catalog needs the profile and a chat in the assistant's
    // workspace; a profile session anywhere else gets no tools at all. A
    // closed profile is a check-in's and keeps only its allow-list: no native
    // tool, and no ask_user. On a node that is not a check-in it gets nothing
    // (§2.5: main with a closed profile has no tools).
    if (opts.toolProfile?.restricted && !boundBot) {
        const home = chatNodeOf(opts.owner) !== undefined && isAssistantWorkspace(opts.workspaceId);
        if (!home || purpose !== "checkin") return [];
        const allowed = opts.toolProfile.allowedToolNames ?? [];
        return withAskUser(buildPiAssistantTools(opts), opts).filter((tool) => allowed.includes(tool.name));
    }
    // A check-in runs only with its closed profile (assistant/policy.ts
    // assistantToolProfile): bound any other way, with the open profile or
    // none, it gets no tools at all.
    if (purpose === "checkin" && !boundBot) return [];
    const { bridge, cwd, parentChatId, workspaceId, enableFollowUps, imageQuota, seenPaths, Type, ownerUserId, emitImage } = opts;
    // A temporary chat reads no other conversation, and no other reads it (globalContext.temporaryChatRefuses).
    const callerNodeId = chatNodeOf(opts.owner) ?? null;
    const temporaryChat = () => ({ content: [{ type: "text", text: TEMPORARY_CHAT_MESSAGE }], details: { status: "temporary_chat" } });
    // A read on another machine that did not run is an error (crossMachine/crossMachineReads.ts); this machine's answer as they did.
    const withReadError = <T extends object>(response: T, result: object) => ("isError" in result && result.isError ? { ...response, isError: true } : response);
    const skillRoots = () => opts.skillReadRoots?.() ?? [];
    const paneBinding: PaneInspectionToolBinding = {
        ownerUserId: ownerUserId ?? null,
        workspaceId,
        runOwnerRunId: runIdOfOwner(opts.owner),
        backendConnectionId: 'local',
        callerNodeId,
    };

    const builtinTools = listEnabledBuiltinTools().map((t): any => {
        if (PAGE_TOOL_NAMES.includes(t.name as PageToolName) && ((!opts.owner || hostOwner(opts.owner).kind !== 'chat_node') || isMaintenanceProfile(opts.toolProfile))) return null;
        // Search is opt-in. Omitting the tool entirely keeps an unconfigured
        // provider from causing the model to attempt a network request.
        // fetch_content needs no key, but it opens the same door to the web, so it follows the same setting.
        if ((t.name === "web_search" || t.name === "fetch_content") && !isWebSearchEnabled(ownerUserId ?? undefined)) return null;
        const parameters = withPurposeField(t.parameters, Type);

        switch (t.name) {
            case 'read_settings':
            case 'update_settings': {
                if (!callerNodeId || isMaintenanceProfile(opts.toolProfile)) return null;
                const name = t.name;
                return { name, label: name === 'read_settings' ? 'Read settings' : 'Update settings', description: t.description, parameters,
                    ...(name === 'update_settings' ? { executionMode: 'sequential' as const } : {}),
                    execute: async (_id: string, args: unknown, signal?: AbortSignal) => chatSettingsTool(name, { nodeId: callerNodeId, ownerUserId }, args, askUserApprover(piAskUserChannel(opts.requestUserInput, signal), "Settings")) };
            }
            case 'update_user_instructions':
            case 'edit_skill':
            case 'save_workflow':
            case 'edit_bot':
            case 'edit_custom_agent': {
                if (chatNodeOf(opts.owner) === undefined || isMaintenanceProfile(opts.toolProfile)) return null;
                const { tool, header, label } = CHAT_EDIT_TOOLS[t.name];
                return { name: t.name, label, description: t.description, parameters,
                    executionMode: 'sequential' as const,
                    execute: async (_id: string, args: unknown, signal?: AbortSignal) => {
                        const { __tool_use_purpose: _purpose, ...input } = (args ?? {}) as Record<string, unknown>;
                        const result = await tool(
                            { ownerUserId, workspaceId, nodeId: callerNodeId ?? null, isAgentRun: isRunOwner(opts.owner) }, input,
                            askUserApprover(piAskUserChannel(opts.requestUserInput, signal), header));
                        return { ...result, details: result };
                    } };
            }
            case "manage_threads": {
                if (chatNodeOf(opts.owner) === undefined || isMaintenanceProfile(opts.toolProfile)) return null;
                return { name: t.name, label: "Manage threads", description: t.description, parameters,
                    executionMode: "sequential" as const,
                    execute: async (_id: string, args: unknown, signal?: AbortSignal) => {
                        const result = await manageThreadsTool({ ownerUserId, workspaceId, nodeId: callerNodeId ?? null, isAgentRun: isRunOwner(opts.owner) },
                            args, askUserApprover(piAskUserChannel(opts.requestUserInput, signal), "Threads"));
                        return { ...result, details: result };
                    } };
            }
            case "update_workspace_instructions": {
                // Chat-only: the workspace comes from the calling thread, and the
                // change waits for its own single-use card on the question channel.
                if (chatNodeOf(opts.owner) === undefined || isMaintenanceProfile(opts.toolProfile)) return null;
                return { name: t.name, label: "Update workspace instructions", description: t.description, parameters,
                    executionMode: "sequential" as const,
                    execute: async (_id: string, args: any, signal?: AbortSignal) => {
                        const { __tool_use_purpose: _purpose, ...input } = (args ?? {}) as Record<string, unknown>;
                        const result = await workspaceInstructionsTool({ ownerUserId, workspaceId }, input,
                            askUserApprover(piAskUserChannel(opts.requestUserInput, signal), "Instructions"));
                        return { ...result, details: result };
                    } };
            }
            case "michi_docs":
                return { name: t.name, label: "Michi docs", description: t.description, parameters,
                    execute: async (_id: string, args: any) => michiDocsTool(args) };
            case "michi_skills":
                return { name: t.name, label: "Michi skills", description: t.description, parameters,
                    execute: async (_id: string, args: any) => michiSkillsTool(args) };
            case "list_workflows":
                // Chat-only, like Artifacts: the workspace and owner come from the calling thread.
                if (chatNodeOf(opts.owner) === undefined) return null;
                return { name: t.name, label: "List workflows", description: t.description, parameters,
                    execute: async () => listWorkflowsTool({ ownerUserId, workspaceId }) };
            case 'read_home':
            case 'edit_home':
            case 'list_pages':
            case 'read_page':
            case 'preview_page':
            case 'edit_page':
            case 'create_page':
            case 'create_database':
            case 'configure_database':
            case 'read_database':
            case 'edit_database':
            case 'list_page_components':
            case 'read_page_component':
            case 'save_page_component':
            case 'configure_database_view':
            case 'open_task_database':
            case 'list_tasks': {
                if (!PAGE_TOOL_NAMES.includes(t.name as PageToolName)) throw new Error(`unknown page tool: ${t.name}`);
                const name = t.name as PageToolName;
                return {
                    name,
                    label: name.replaceAll('_', ' '),
                    description: t.description,
                    parameters,
                    ...((PAGE_WRITE_TOOL_NAMES as readonly string[]).includes(name) ? { executionMode: 'sequential' as const } : {}),
                    execute: async (_id: string, args: any) => {
                        const { __tool_use_purpose: _purpose, ...input } = (args ?? {}) as Record<string, unknown>;
                        const result = runPageTool(name, {
                            ownerUserId: ownerUserId ?? null,
                            workspaceId: opts.workspaceId,
                            nodeId: (opts.owner && hostOwner(opts.owner).kind === 'chat_node') ? opts.owner.key : null,
                            ownerKind: opts.owner ? hostOwner(opts.owner).kind : null,
                            getActivePageTurnAttribution: opts.getActivePageTurnAttribution,
                            cwd,
                        }, input);
                        return { ...result, details: result.details };
                    },
                };
            }
            case "open_url":
                return { name: t.name, label: "Open URL", description: t.description, parameters,
                    execute: async (_id: string, args: any) => openUrlTool({ workspaceId, ownerUserId,
                        nodeId: chatNodeOf(opts.owner) ?? null }, args.url) };
            // A business effect the bridge lacks offers no tool.
            case "spawn_branches":
                if (!bridge.spawnBranches || !spawnBranchesOffered(callerNodeId)) return null;
                return {
                    name: t.name,
                    label: "Spawn branches",
                    description: t.description,
                    parameters,
                    executionMode: "sequential" as const,
                    execute: async (_id: string, args: any) => {
                        const topics = Array.isArray(args?.topics) ? args.topics : [];
                        const created = await bridge.spawnBranches!({
                            parentChatId,
                            cwd,
                            enableFollowUps,
                            ownerUserId,
                            topics,
                        });
                        return spawnBranchesToolResult(created);
                    },
                };

            case "save_artifact":
            case "update_artifact": {
                const tool = t.name;
                if (tool === "save_artifact" ? !bridge.saveContext : !bridge.updateContext) return null;
                const binding = { cwd, chatId: parentChatId, ownerUserId: opts.ownerUserId };
                return {
                    name: tool, label: tool === "save_artifact" ? "Save artifact" : "Update artifact", description: t.description, parameters,
                    execute: async (_id: string, args: any) => writeArtifactTool(tool, args, {
                        onSaveArtifact: (name, body, path) => bridge.saveContext!({ ...binding, name, body, path }),
                        onUpdateArtifact: (name, body) => bridge.updateContext!({ ...binding, name, body }),
                    }),
                };
            }

            case "show_image":
                return {
                    name: t.name,
                    label: "Show image",
                    description: t.description,
                    parameters,
                    execute: async (_id: string, args: any) => {
                        const caption = typeof args?.caption === "string" ? args.caption : undefined;
                        const shown = showPiImage(cwd, emitImage, String(args?.path ?? ""), caption);
                        if ("error" in shown) {
                            return {
                                content: [{ type: "text", text: `show_image failed: ${shown.error}` }],
                                details: { error: shown.error },
                                isError: true,
                            };
                        }
                        return {
                            content: [{ type: "text", text: `Displayed ${shown.relPath} to the user.` }],
                            details: { ...shown, caption },
                        };
                    },
                };

            case "show_blocks":
                // An Agent Run has no reply to draw blocks in, nor a user to answer them.
                if (isRunOwner(opts.owner) || !emitImage) return null;
                return {
                    name: t.name,
                    label: "Show blocks",
                    description: t.description,
                    parameters,
                    execute: async (_id: string, args: any) => {
                        const { __tool_use_purpose: _purpose, ...input } = (args ?? {}) as Record<string, unknown>;
                        const shown = prepareShowBlocks(input, { session: opts, turnId: opts.getActivePageTurnAttribution?.()?.turnId });
                        if (!shown.ok) {
                            return { content: [{ type: "text", text: shown.error }], details: { error: shown.error }, isError: true };
                        }
                        emitImage({ kind: "host_event", type: "blocks", payload: shown.payload });
                        return { content: [{ type: "text", text: shown.text }], details: { count: shown.payload.blocks.length } };
                    },
                };

            case "list_threads": {
                const gc = getRuntimeDeps().globalContext;
                if (!gc) return null;
                return {
                    name: t.name,
                    label: "List threads",
                    description: t.description,
                    parameters,
                    execute: async (_id: string, args: any) => {
                        if (temporaryChatRefuses(callerNodeId)) return temporaryChat();
                        const result = await gc.listThreads(
                            workspaceId,
                            ownerUserId ?? null,
                            typeof args?.workspaceId === "string" ? args.workspaceId : undefined,
                            parentChatId,
                            { includeScheduledRuns: args?.includeScheduledRuns === true, machine: typeof args?.machine === "string" ? args.machine : undefined },
                        );
                        return withReadError({ content: [{ type: "text", text: result.text }], details: result }, result);
                    },
                };
            }

            case "search_messages": {
                const gc = getRuntimeDeps().globalContext;
                if (!gc) return null;
                return {
                    name: t.name,
                    label: "Search messages",
                    description: t.description,
                    parameters,
                    execute: async (_id: string, args: any) => {
                        if (temporaryChatRefuses(callerNodeId)) return temporaryChat();
                        const result = await gc.searchMessages(
                            workspaceId,
                            ownerUserId ?? null,
                            String(args?.query ?? ""),
                            args?.scope === "all" ? "all" : "current",
                            typeof args?.limit === "number" ? args.limit : 10,
                            { includeScheduledRuns: args?.includeScheduledRuns === true, machine: typeof args?.machine === "string" ? args.machine : undefined },
                        );
                        return withReadError({ content: [{ type: "text", text: result.text }], details: result }, result);
                    },
                };
            }

            case "web_search":
                return {
                    name: t.name,
                    label: "Search the web",
                    description: t.description,
                    parameters,
                    execute: async (_id: string, args: any) => {
                        try {
                            const result = await searchWeb(String(args?.query ?? ""), {
                                maxResults: typeof args?.maxResults === "number" ? args.maxResults : undefined,
                                userId: ownerUserId ?? undefined,
                            });
                            return {
                                content: [{ type: "text", text: formatWebSearchForAgent(result) }],
                                details: result,
                            };
                        } catch (error) {
                            const message = error instanceof Error ? error.message : "Web search failed.";
                            return {
                                content: [{ type: "text", text: `Web search unavailable: ${message}` }],
                                details: { error: message },
                                isError: true,
                            };
                        }
                    },
                };

            case "fetch_content":
                return {
                    name: t.name,
                    label: "Fetch web content",
                    description: t.description,
                    parameters,
                    execute: async (_id: string, args: any, signal?: AbortSignal) => {
                        try {
                            const result = await fetchContent({
                                url: String(args?.url ?? ""),
                                offset: typeof args?.offset === "number" ? args.offset : undefined,
                                maxChars: typeof args?.maxChars === "number" ? args.maxChars : undefined,
                                cacheScope: ownerUserId ?? null,
                                signal,
                            });
                            // The text goes to the model once; details keep only provenance and paging.
                            const { content: _content, ...details } = result;
                            return {
                                content: [{ type: "text", text: formatFetchContentForAgent(result) }],
                                details,
                            };
                        } catch (error) {
                            if (signal?.aborted) throw error;
                            const message = error instanceof Error ? error.message : "Fetching the URL failed.";
                            return {
                                content: [{ type: "text", text: `fetch_content failed: ${message}` }],
                                details: { error: message },
                                isError: true,
                            };
                        }
                    },
                };

            case "read_node": {
                const gc = getRuntimeDeps().globalContext;
                if (!gc) return null;
                return {
                    name: t.name,
                    label: "Read node",
                    description: t.description,
                    parameters,
                    execute: async (_id: string, args: any) => {
                        if (temporaryChatRefuses(callerNodeId, [String(args?.nodeId ?? "")])) return temporaryChat();
                        const opts: { role?: "user" | "assistant"; from?: "head" | "tail"; offset?: number; limit?: number; messageId?: string; charOffset?: number } = {};
                        if (args?.role === "user" || args?.role === "assistant") opts.role = args.role;
                        if (args?.from === "head" || args?.from === "tail") opts.from = args.from;
                        if (typeof args?.offset === "number") opts.offset = args.offset;
                        if (typeof args?.limit === "number") opts.limit = args.limit;
                        if (typeof args?.messageId === "string") opts.messageId = args.messageId;
                        if (typeof args?.charOffset === "number") opts.charOffset = args.charOffset;
                        const hasOpts = Object.keys(opts).length > 0;
                        const result = await gc.readNode(workspaceId, ownerUserId ?? null, String(args?.nodeId ?? ""), hasOpts ? opts : undefined, callerNodeId);
                        return withReadError({ content: [{ type: "text", text: result.text }], details: result }, result);
                    },
                };
            }

            case "report_conversation_no_change": {
                const nodeId = chatNodeOf(opts.owner) ?? null;
                if (!nodeId) return null;
                return { name: t.name, label: "Report no conversation change", description: t.description, parameters,
                    execute: async (_id: string, args: unknown) => reportConversationNoChange({ nodeId, workspaceId }, args) };
            }

            case "read_conversation_updates": {
                return {
                    name: t.name, label: "Read conversation updates", description: t.description, parameters,
                    execute: async (_id: string, args: unknown) => temporaryChatRefuses(callerNodeId) ? temporaryChat() : readConversationUpdatesTool(paneBinding, args),
                };
            }

            case "read_node_overview": {
                const gc = getRuntimeDeps().globalContext;
                if (!gc) return null;
                return {
                    name: t.name,
                    label: "Read node overview",
                    description: t.description,
                    parameters,
                    execute: async (_id: string, args: any) => {
                        if (temporaryChatRefuses(callerNodeId, [String(args?.nodeId ?? "")])) return temporaryChat();
                        const result = await gc.readNodeOverview(workspaceId, ownerUserId ?? null, String(args?.nodeId ?? ""), callerNodeId);
                        return withReadError({ content: [{ type: "text", text: result.text }], details: result }, result);
                    },
                };
            }

            case "inspect_pane": {
                return {
                    name: t.name,
                    label: "Inspect pane",
                    description: t.description,
                    parameters,
                    execute: async (_id: string, args: any) => {
                        if (temporaryChatRefuses(callerNodeId, paneArgumentNodeIds(args))) return temporaryChat();
                        const result = await inspectPaneAnywhere(paneBinding, {
                            paneId: typeof args?.paneId === "string" ? args.paneId : undefined,
                            nodeId: typeof args?.nodeId === "string" ? args.nodeId : undefined,
                            runId: typeof args?.runId === "string" ? args.runId : undefined,
                            executionRef: args?.executionRef,
                            workflowRunId: typeof args?.workflowRunId === "string" ? args.workflowRunId : undefined,
                            stepId: typeof args?.stepId === "string" ? args.stepId : undefined,
                        });
                        return { ...result, details: result };
                    },
                };
            }

            case "read_pane_output": {
                return {
                    name: t.name,
                    label: "Read pane output",
                    description: t.description,
                    parameters,
                    execute: async (_id: string, args: any) => {
                        if (temporaryChatRefuses(callerNodeId, paneArgumentNodeIds(args))) return temporaryChat();
                        const result = await readPaneOutputAnywhere(paneBinding, {
                            paneId: typeof args?.paneId === "string" ? args.paneId : undefined,
                            nodeId: typeof args?.nodeId === "string" ? args.nodeId : undefined,
                            runId: typeof args?.runId === "string" ? args.runId : undefined,
                            selection: args?.selection,
                            executionRef: args?.executionRef,
                            outputId: typeof args?.outputId === "string" ? args.outputId : undefined,
                            pageCursor: typeof args?.pageCursor === "string" ? args.pageCursor : undefined,
                            limitBytes: typeof args?.limitBytes === "number" ? args.limitBytes : undefined,
                            workflowRunId: typeof args?.workflowRunId === "string" ? args.workflowRunId : undefined,
                            stepId: typeof args?.stepId === "string" ? args.stepId : undefined,
                            part: args?.part,
                        });
                        return { ...result, details: result };
                    },
                };
            }

            case "list_panes": {
                return {
                    name: t.name,
                    label: "List panes",
                    description: t.description,
                    parameters,
                    execute: async (_id: string, args: any) => {
                        if (temporaryChatRefuses(callerNodeId)) return temporaryChat();
                        const result = listPanesTool(paneBinding, {
                            treeId: typeof args?.treeId === "string" ? args.treeId : undefined,
                            kind: args?.kind,
                            parentNodeId: typeof args?.parentNodeId === "string" ? args.parentNodeId : undefined,
                            scope: args?.scope,
                            includeArchived: typeof args?.includeArchived === "boolean" ? args.includeArchived : undefined,
                            limit: typeof args?.limit === "number" ? args.limit : undefined,
                            cursor: typeof args?.cursor === "string" ? args.cursor : undefined,
                        });
                        return { ...result, details: result };
                    },
                };
            }

            case "wait_pane": {
                return {
                    name: t.name,
                    label: "Wait for pane",
                    description: t.description,
                    parameters,
                    execute: async (_id: string, args: any) => {
                        if (temporaryChatRefuses(callerNodeId, paneArgumentNodeIds(args))) return temporaryChat();
                        const result = await waitPaneTool(paneBinding, {
                            paneId: typeof args?.paneId === "string" ? args.paneId : undefined,
                            nodeId: typeof args?.nodeId === "string" ? args.nodeId : undefined,
                            runId: typeof args?.runId === "string" ? args.runId : undefined,
                            until: args?.until,
                            cursor: typeof args?.cursor === "string" ? args.cursor : undefined,
                            executionRef: args?.executionRef,
                            timeoutMs: typeof args?.timeoutMs === "number" ? args.timeoutMs : undefined,
                            workflowRunId: typeof args?.workflowRunId === "string" ? args.workflowRunId : undefined,
                            stepId: typeof args?.stepId === "string" ? args.stepId : undefined,
                        });
                        return { ...result, details: result };
                    },
                };
            }

            case "send_to_thread": {
                // Chat-only: an Agent Run (or an unowned session) has no
                // calling thread to attribute the message to.
                const nodeId = chatNodeOf(opts.owner);
                if (nodeId === undefined) return null;
                return {
                    name: t.name,
                    label: "Send to thread",
                    description: t.description,
                    parameters,
                    executionMode: "sequential" as const,
                    execute: async (_id: string, args: any, signal?: AbortSignal) => {
                        const result = await sendToThreadTool(
                            { ownerUserId: ownerUserId ?? null, workspaceId, nodeId, isAgentRun: false },
                            {
                                nodeId: args?.nodeId, workspaceId: args?.workspaceId, title: args?.title, text: args?.text,
                                requestApproval: args?.requestApproval, wait: args?.wait, wake: args?.wake, timeoutMs: args?.timeoutMs,
                            },
                            askUserThreadMessageApprover(piAskUserChannel(opts.requestUserInput, signal)),
                            undefined,
                            { signal },
                        );
                        return { ...result, details: result };
                    },
                };
            }

            case "show_to_user": {
                // Chat-only, like send_to_thread: the message follows the
                // calling thread's folded turn. Maintenance batches show nothing.
                const nodeId = chatNodeOf(opts.owner);
                if (nodeId === undefined || isMaintenanceProfile(opts.toolProfile)) return null;
                return {
                    name: t.name,
                    label: "Show to user",
                    description: t.description,
                    parameters,
                    execute: async (_id: string, args: any) => {
                        const result = showToUserTool({ nodeId, turnId: opts.getActivePageTurnAttribution?.()?.turnId }, args);
                        return { ...result, details: result };
                    },
                };
            }

            case "steps":
                // The reply's card: an Agent Run has no reply to draw it in, and a maintenance batch no reader.
                if (chatNodeOf(opts.owner) === undefined || isMaintenanceProfile(opts.toolProfile)) return null;
                return {
                    name: t.name,
                    label: "Steps",
                    description: t.description,
                    parameters,
                    execute: async (_id: string, args: unknown) => ({ ...stepsTool(args), details: {} }),
                };

            case "list_ready_models":
            case "propose_multi_model_plan": {
                // Chat-only, like send_to_thread: a plan's card and its
                // branches belong to the calling thread. Maintenance batches never propose.
                const nodeId = chatNodeOf(opts.owner);
                if (nodeId === undefined || isMaintenanceProfile(opts.toolProfile)) return null;
                return {
                    name: t.name,
                    label: t.name === "list_ready_models" ? "List ready models" : "Propose multi-model plan",
                    description: t.description,
                    parameters,
                    executionMode: "sequential" as const,
                    execute: async (_id: string, args: any, signal?: AbortSignal) => {
                        const caller: MultiModelToolCaller = {
                            ownerUserId: ownerUserId ?? null, workspaceId, nodeId, runtimeSessionId: parentChatId ?? null,
                            turn: opts.getActivePageTurnAttribution?.() ?? null, isAgentRun: false,
                            assistant: !!opts.toolProfile?.assistant, maintenance: false,
                        };
                        const { __tool_use_purpose: _purpose, ...rest } = (args ?? {}) as Record<string, unknown>;
                        const result = t.name === "list_ready_models"
                            ? await listReadyModelsTool(caller, undefined, rest.purpose === 'compare')
                            : await proposeMultiModelPlanTool(caller, rest, { signal });
                        return { ...result, details: result };
                    },
                };
            }

            case "propose_workflow":
            case "run_workflow": {
                // Chat-only, like propose_multi_model_plan; listed only while Workflows is on.
                const nodeId = chatNodeOf(opts.owner);
                if (nodeId === undefined || isMaintenanceProfile(opts.toolProfile)) return null;
                const handler = t.name === "run_workflow" ? runWorkflowTool : proposeWorkflowTool;
                return {
                    name: t.name,
                    label: t.name === "run_workflow" ? "Run workflow" : "Propose workflow",
                    description: t.description,
                    parameters,
                    executionMode: "sequential" as const,
                    execute: async (_id: string, args: any) => {
                        const { __tool_use_purpose: _purpose, ...rest } = (args ?? {}) as Record<string, unknown>;
                        const result = await handler({
                            ownerUserId: ownerUserId ?? LOCAL_AGENT_OWNER_ID, workspaceId, nodeId,
                            turnId: opts.getActivePageTurnAttribution?.()?.turnId ?? null, isAgentRun: false,
                        }, rest);
                        return { ...result, details: result };
                    },
                };
            }

            case "list_scheduled_jobs":
            case "create_scheduled_job":
            case "update_scheduled_job":
            case "run_scheduled_job":
            case "delete_scheduled_job": {
                // Chat-only, like send_to_thread: approvals need a watching user.
                const nodeId = chatNodeOf(opts.owner);
                if (nodeId === undefined) return null;
                const toolName = t.name;
                return {
                    name: toolName,
                    label: SCHEDULED_JOB_TOOL_LABELS[toolName],
                    description: t.description,
                    parameters,
                    executionMode: "sequential" as const,
                    execute: async (_id: string, args: any, signal?: AbortSignal) => {
                        const result = await scheduledJobTool(
                            toolName,
                            { ownerUserId: ownerUserId ?? null, workspaceId, nodeId, isAgentRun: false },
                            args,
                            askUserScheduledJobApprover(piAskUserChannel(opts.requestUserInput, signal)),
                        );
                        return { ...result, details: result };
                    },
                };
            }

            case "memory_search":
            case "memory_save":
            case "memory_update":
            case "memory_delete": {
                // Chat-only: the owner, workspace and turn trust come from the calling thread.
                const nodeId = chatNodeOf(opts.owner);
                if (nodeId === undefined) return null;
                const toolName = t.name;
                return {
                    name: toolName,
                    label: MEMORY_TOOL_LABELS[toolName],
                    description: t.description,
                    parameters,
                    ...(toolName === "memory_search" ? {} : { executionMode: "sequential" as const }),
                    execute: async (_id: string, args: any) => {
                        const { __tool_use_purpose: _purpose, ...input } = (args ?? {}) as Record<string, unknown>;
                        const result = memoryTool(toolName, { ownerUserId: ownerUserId ?? null, workspaceId, nodeId, isAgentRun: false }, input);
                        return { ...result, details: result };
                    },
                };
            }

            case "list_artifacts":
            case "search_artifacts":
            case "delete_artifact": {
                // Chat-only, like Memory: the workspace and owner come from the calling thread.
                if (chatNodeOf(opts.owner) === undefined) return null;
                const toolName = t.name;
                return {
                    name: toolName,
                    label: ARTIFACT_TOOL_LABELS[toolName],
                    description: t.description,
                    parameters,
                    ...(toolName === "delete_artifact" ? { executionMode: "sequential" as const } : {}),
                    execute: async (_id: string, args: any, signal?: AbortSignal) => {
                        const { __tool_use_purpose: _purpose, ...input } = (args ?? {}) as Record<string, unknown>;
                        const deleted: DeletedArtifact[] = [];
                        // A delete's own single-use card on the question channel (like a
                        // scheduled job change); without the channel nothing is deleted.
                        const result = await artifactTool(toolName, { ownerUserId: ownerUserId ?? null, workspaceId, cwd }, input, {
                            approve: askUserApprover<ArtifactApprovalRequest>(piAskUserChannel(opts.requestUserInput, signal), "Artifacts"),
                            onDeleted: (value) => { deleted.push(value); },
                        });
                        // eventMapper reports each of details.deleted to the thread's stream (artifact_deleted).
                        return { ...result, details: { ...result, ...(deleted.length > 0 ? { deleted } : {}) } };
                    },
                };
            }

            case "read":
                return {
                    name: t.name,
                    label: "Read file",
                    description: t.description,
                    parameters,
                    execute: async (_id: string, args: any) => {
                        const call = readSandbox({
                            path: String(args?.path ?? ""),
                            offset: typeof args?.offset === "number" ? args.offset : undefined,
                            limit: typeof args?.limit === "number" ? args.limit : undefined,
                        }, cwd, skillRoots());
                        // Only workspace reads unlock write and edit.
                        return executeRead(call.args, call.root, imageQuota, call.root === cwd ? seenPaths : undefined);
                    },
                };

            case "ls":
                return {
                    name: t.name,
                    label: "List directory",
                    description: t.description,
                    parameters,
                    execute: async (_id: string, args: any) => {
                        const call = readSandbox({
                            path: typeof args?.path === "string" ? args.path : undefined,
                            limit: typeof args?.limit === "number" ? args.limit : undefined,
                        }, cwd, skillRoots());
                        return executeLs(call.args, call.root);
                    },
                };

            case "grep":
                return {
                    name: t.name,
                    label: "Search files",
                    description: t.description,
                    parameters,
                    execute: async (_id: string, args: any) => {
                        const call = readSandbox({
                            pattern: String(args?.pattern ?? ""),
                            path: typeof args?.path === "string" ? args.path : undefined,
                            glob: typeof args?.glob === "string" ? args.glob : undefined,
                            ignoreCase: typeof args?.ignoreCase === "boolean" ? args.ignoreCase : undefined,
                            literal: typeof args?.literal === "boolean" ? args.literal : undefined,
                            context: typeof args?.context === "number" ? args.context : undefined,
                            limit: typeof args?.limit === "number" ? args.limit : undefined,
                        }, cwd, skillRoots());
                        return executeGrep(call.args, call.root);
                    },
                };

            case "find":
                return {
                    name: t.name,
                    label: "Find files",
                    description: t.description,
                    parameters,
                    execute: async (_id: string, args: any) => {
                        const call = readSandbox({
                            pattern: String(args?.pattern ?? ""),
                            path: typeof args?.path === "string" ? args.path : undefined,
                            limit: typeof args?.limit === "number" ? args.limit : undefined,
                        }, cwd, skillRoots());
                        return executeFind(call.args, call.root);
                    },
                };

            case "write":
                return {
                    name: t.name,
                    label: "Write file",
                    description: t.description,
                    parameters,
                    execute: async (_id: string, args: any) =>
                        executeWrite(
                            {
                                path: String(args?.path ?? ""),
                                content: typeof args?.content === "string" ? args.content : "",
                            },
                            cwd,
                            seenPaths,
                        ),
                };

            case "edit":
                return {
                    name: t.name,
                    label: "Edit file",
                    description: t.description,
                    parameters,
                    execute: async (_id: string, args: any) =>
                        executeEdit(
                            {
                                path: String(args?.path ?? ""),
                                old_string: typeof args?.old_string === "string" ? args.old_string : "",
                                new_string: typeof args?.new_string === "string" ? args.new_string : "",
                            },
                            cwd,
                            seenPaths,
                        ),
                };

            case "bash":
                return {
                    name: t.name,
                    label: "Run bash",
                    description: t.description,
                    parameters,
                    executionMode: "sequential" as const,
                    execute: async (_id: string, args: any, signal?: AbortSignal, onUpdate?: (result: ToolResult) => void) =>
                        executeBash(
                            {
                                command: String(args?.command ?? ""),
                                cwd: typeof args?.cwd === "string" ? args.cwd : undefined,
                                timeoutMs: typeof args?.timeoutMs === "number" ? args.timeoutMs : undefined,
                            },
                            cwd,
                            { ownerUserId, signal, onOutput: onUpdate && (text => onUpdate({ content: [{ type: "text", text }] })) },
                        ),
                };
        }
        throw new Error(`unknown builtin tool: ${(t as any).name}`);
    }).filter(Boolean);
    const tools = opts.agentRunTools
        ? [...builtinTools, ...buildPiAgentRunTools(opts.agentRunTools, Type, isRunOwner(opts.owner), piSpawnBranches(opts))]
        : builtinTools;
    if (opts.toolProfile?.assistant && !boundBot) {
        if (chatNodeOf(opts.owner) === undefined || !isAssistantWorkspace(opts.workspaceId)) return [];
        const assistantTools = buildPiAssistantTools(opts);
        const names = new Set(assistantTools.map((tool) => tool.name));
        // V keeps Pi's native tools and PI_MAIN_EXTRA beside its catalog
        // (whose Memory tools have the user scope, not this workspace), and
        // nothing else ordinary chats have: no send_to_thread or multi-model
        // plans (they belong to the user's own conversations), no worker job
        // tools.
        const kept = tools.filter((tool) => !names.has(tool.name) && PI_MAIN_KEPT.has(tool.name));
        return withAskUser([...kept, ...assistantTools], opts);
    }
    const worker = runWorkerProfile(opts.owner, opts.toolProfile);
    // One list per reply: Pi's own todo stays out where the chat has the steps tool.
    const withTodo = opts.todoList && !tools.some((tool) => tool.name === STEPS_TOOL) ? [...tools, buildPiTodoTool(opts.todoList, Type)] : tools;
    const external = worker && opts.runPermissionBroker ? RUN_EXTERNAL_TOOL_NAMES.filter(name => worker.allowedToolNames?.includes(name)).map(name => ({
        name, label: name, description: AGENT_RUN_TOOL_DEFINITIONS[name].description,
        parameters: paramToTypebox(AGENT_RUN_TOOL_DEFINITIONS[name].parameters, Type),
        execute: async (_id: string, args: Record<string, unknown>, signal?: AbortSignal) => {
            const result = await invokeRunExternalTool(name, args, opts, signal);
            if (result.isError) throw new Error(result.content.map(item => item.type === 'text' ? item.text : '').join('\n'));
            return { ...result, details: {} };
        },
    })) : [];
    const workerTools = worker ? [...withTodo, ...external, buildSubmitAgentResultTool(opts.owner!, worker, Type)] : withTodo;
    const botTools = BOT_TOOLS.filter(tool => BOT_TOOLS_READY.has(tool.name) && botToolAllowed(tool.name, boundBot)).map(tool => ({
        name: tool.name, label: tool.name, description: tool.description,
        parameters: withPurposeField(tool.parameters, Type), executionMode: 'sequential' as const,
        execute: (id: string, args: Record<string, unknown>, signal?: AbortSignal) => runBotTool(tool.name, caller(), args, {
            toolCallId: id, approve: askUserApprover(piAskUserChannel(opts.requestUserInput, signal), 'Routine'),
        }),
    }));
    return withAskUser(offersSubmitResult(opts) ? [...workerTools, buildPiSubmitResultTool(opts.owner!, Type)] : workerTools, opts)
        .concat(botTools)
        .filter(tool => botToolAllowed(tool.name, boundBot)
            && (!boundBot || !opts.toolProfile?.allowedToolNames || opts.toolProfile.allowedToolNames.includes(tool.name)))
        .map(tool => ({ ...tool, execute: async (...args: unknown[]) => {
            const currentCaller = caller();
            try { assertBotToolAllowed(tool.name, currentCaller); }
            catch (error) { return botToolFailure(error); }
            if (currentCaller) {
                const nodeId = currentCaller.nodeId;
                const refusal = workflowLaneRefusal(nodeId, tool.name) ?? readOnlyRunRefusal(opts.owner, tool.name);
                if (refusal) return { content: [{ type: 'text', text: `REFUSED: ${refusal}` }], isError: true };
                const gate = taintedMichiToolGate(nodeId, tool.name, args[1], true);
                if (gate.kind === 'refuse') return { content: [{ type: 'text', text: `REFUSED: ${gate.reason}` }], isError: true };
                if (gate.kind === 'ask') {
                    const refused = await askBeforeTaintedTool(piAskUserChannel(opts.requestUserInput, args[2] as AbortSignal | undefined),
                        tool.name, args[1], gate.reason, opts.cwd);
                    if (refused) return refused;
                    const current = caller();
                    if (!currentCaller.turnId || current?.nodeId !== currentCaller.nodeId || current.ownerUserId !== currentCaller.ownerUserId
                        || current.botId !== currentCaller.botId || current.turnId !== currentCaller.turnId) {
                        return { content: [{ type: 'text', text: 'The requesting Bot turn ended; the tool did not run.' }], isError: true };
                    }
                }
            }
            return currentCaller
                ? withHostApprovalCall({ toolName: tool.name, input: args[1], cwd: opts.cwd }, () => tool.execute(...args))
                : tool.execute(...args);
        } }));
}

/**
 * Whether this session's catalog carries submit_result. Tools are built once
 * per session, so only stable properties decide: a Run's allow-list (set for a
 * schema step in tool mode) and a script workflow's branch chat. Whether a step
 * asks for a result now is checked per call.
 */
function offersSubmitResult(opts: BuildPiToolsOpts): boolean {
    if (!opts.owner || isMaintenanceProfile(opts.toolProfile)) return false;
    if (isRunOwner(opts.owner)) return !!opts.toolProfile?.allowedToolNames?.includes(SUBMIT_RESULT_TOOL);
    const nodeId = chatNodeOf(opts.owner);
    return !!nodeId && scriptWorkflowsFeature.isEnabled() && isScriptRunBranch(nodeId);
}

/** submit_result as Pi's in-process tool (Pi does not use Michi's MCP server); the step is looked up per call. */
export function buildPiSubmitResultTool(owner: RuntimeSessionOwner, Type: any): any {
    return {
        name: SUBMIT_RESULT_TOOL,
        label: 'Submit result',
        description: SUBMIT_RESULT_DESCRIPTION,
        parameters: Type.Object({
            value: Type.Record(Type.String(), Type.Unknown(), { description: 'The result: the JSON object the schema in your task asks for.' }),
        }),
        executionMode: 'sequential' as const,
        execute: async (_id: string, args: unknown) => {
            const step = workflowStepFor(isRunOwner(owner) ? { attemptKey: owner.key } : { nodeId: chatNodeOf(owner) ?? null });
            const answer = submitResultText(step, args);
            return { content: [{ type: 'text', text: answer.text }], details: { accepted: !answer.isError }, ...(answer.isError ? { isError: true } : {}) };
        },
    };
}

/** Michi's user channel: every catalog offered with one gets ask_user, as on the MCP runtimes. */
function withAskUser(tools: any[], opts: BuildPiToolsOpts): any[] {
    const withQuestions = opts.requestUserInput ? [...tools, buildPiAskUserTool(opts.Type, opts.requestUserInput)] : tools;
    return opts.exitPlanMode ? [...withQuestions, buildExitPlanModeTool(opts.Type, opts.exitPlanMode)] : withQuestions;
}

/** Ends Plan mode: shows the plan for the user's approval. Sequential, so one review is open at a time. */
function buildExitPlanModeTool(Type: any, exitPlanMode: NonNullable<BuildPiToolsOpts['exitPlanMode']>): any {
    return {
        name: PI_EXIT_PLAN_TOOL,
        label: 'Exit plan mode',
        description: 'Use when you are in plan mode and the plan is ready: it shows the plan to the user, who approves it '
            + 'before you change anything. Pass the complete plan as markdown. Returns whether it was approved.',
        parameters: Type.Object({ plan: Type.String({ description: 'The complete plan, as markdown.' }) }),
        executionMode: 'sequential' as const,
        execute: async (_id: string, args: { plan?: unknown }, signal?: AbortSignal) => {
            const text = await exitPlanMode(typeof args?.plan === 'string' ? args.plan : '', signal);
            signal?.throwIfAborted();
            return { content: [{ type: 'text', text }], details: {} };
        },
    };
}

function runWorkerProfile(owner: RuntimeSessionOwner | undefined,
    profile: RuntimeToolProfile | undefined): RunWorkerToolProfile | null {
    if (!isRunOwner(owner) || !profile || !('runWorkerTools' in profile)) return null;
    if (!profile.allowedToolNames?.includes(SUBMIT_AGENT_RESULT_TOOL)) return null;
    const candidate = profile as RunWorkerToolProfile;
    return typeof candidate.runWorkerTools?.submitAgentResult === 'function' ? candidate : null;
}

function buildSubmitAgentResultTool(owner: RuntimeSessionOwner, profile: RunWorkerToolProfile, Type: any): any {
    return {
        name: SUBMIT_AGENT_RESULT_TOOL,
        label: 'Submit Agent result',
        description: SUBMIT_AGENT_RESULT_DEFINITION.description,
        parameters: paramToTypebox(SUBMIT_AGENT_RESULT_DEFINITION.parameters, Type),
        executionMode: 'sequential' as const,
        execute: async (_id: string, payload: unknown) => {
            profile.runWorkerTools.submitAgentResult(owner, payload);
            return { content: [{ type: 'text', text: 'Agent result submitted.' }], details: { submitted: true } };
        },
    };
}

/**
 * The session's spawn_branches effect as its spawn_branches tool calls it,
 * for spawn_agent with surface "thread"; undefined where that tool is not
 * offered (no bridge effect, or an allow-list without it).
 */
export function piSpawnBranches(opts: Pick<BuildPiToolsOpts, 'bridge' | 'cwd' | 'parentChatId' | 'enableFollowUps' | 'ownerUserId' | 'toolProfile' | 'owner'>): AgentRunToolCallMeta['spawnBranches'] {
    const { bridge } = opts;
    const allowed = opts.toolProfile?.allowedToolNames;
    if (!bridge.spawnBranches || (allowed && !allowed.includes('spawn_branches')) || isRunOwner(opts.owner)
        || !spawnBranchesOffered(chatNodeOf(opts.owner))) return undefined;
    return (topics) => bridge.spawnBranches!({
        parentChatId: opts.parentChatId, cwd: opts.cwd, enableFollowUps: opts.enableFollowUps, ownerUserId: opts.ownerUserId, topics,
    });
}

/**
 * A Run is not offered propose_delegation_policy: no user confirms its card
 * there. spawn_agent's branches (surface "thread") ride in its details as
 * spawn_branches' do, for the host event (eventMapper.ts).
 */
export function buildPiAgentRunTools(invoker: AgentRunToolInvoker, Type: any, run: boolean, spawnBranches?: AgentRunToolCallMeta['spawnBranches']): any[] {
    if (invoker.isAvailable?.() === false) return [];
    return AGENT_RUN_TOOL_NAMES.filter(name => !isRunExternalTool(name)).filter(name => !(run && name === 'propose_delegation_policy')).map((name) => {
        const def = agentRunToolDefinition(name, !run && !!spawnBranches);
        return {
            name,
            label: name.replace(/_/g, ' '),
            description: def.description,
            parameters: paramToTypebox(def.parameters, Type),
            executionMode: 'sequential' as const,
            execute: async (id: string, args: Record<string, unknown>) => {
                const created: SpawnedBranch[] = [];
                const threads: AgentRunToolCallMeta['spawnBranches'] = name === 'spawn_agent' && args?.surface === 'thread' && !run && spawnBranches
                    ? async (topics) => { const made = await spawnBranches(topics); created.push(...made.filter(isSpawnedBranch)); return made; }
                    : undefined;
                const result = await invoker.invoke(name, args ?? {}, { runtimeToolCallId: id || null, ...(threads ? { spawnBranches: threads } : {}) });
                return { content: [{ type: 'text', text: JSON.stringify(result) }], details: created.length ? { ...result, created } : result };
            },
        };
    });
}
