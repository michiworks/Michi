import { expect, type Locator, type Page, type Route } from '@playwright/test';
import { composerEditor } from './shell';
import { createSpacesHomeMock } from './spacesHomeFixtures';
import { createMemoryMock } from './memoryFixtures';
import { createCompanionMock } from './companionFixtures';
import {
  AgentDefinitionStatus,
  AgentRunCompletionMode,
  AgentRunEventType,
  AgentRunInvocationMode,
  AgentRunStatus,
  encodeChatStreamEvent,
  encodeRunningWorkFrame,
  type AgentDefinitionDtoV1,
  type AgentRunAttemptDtoV1,
  type AgentRunDtoV1,
  type AgentRunEventV1,
  type ChatStreamEvent,
  type RunningWorkFrameV1,
  type RunSummaryV1,
} from 'michi-shared';

// ── SSE helpers ──────────────────────────────────────────────────────────────
//
// Backend SSE format (see backend/src/routes and frontend/src/services/api.ts:
// streamMessage). Frame layout per event:
//
//   event: <name>\n
//   data: <json>\n
//   \n
//
// Frontend splits on `\n\n`, then strips `event:` / `data:` lines. We just
// concatenate frames into one body and let Playwright fulfill in a single
// chunk — the parser doesn't care whether bytes arrive at once or in chunks.

export type SseEvent = ChatStreamEvent;

export function sseBody(events: SseEvent[]): string {
  return events.map(encodeChatStreamEvent).join('');
}

/** One running_work frame of the background feed (shared/src/runningWork.ts), epoch `e2e`. */
export function runningWorkFrame(frame: DistributiveOmit<RunningWorkFrameV1, 'protocol' | 'epoch'>): string {
  return encodeRunningWorkFrame({ protocol: 'v1', epoch: 'e2e', ...frame } as RunningWorkFrameV1);
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export const defaultTurn: SseEvent[] = [
  { event: 'chunk', data: { text: 'Hello from mock kiro. ' } },
  { event: 'chunk', data: { text: 'This is a fake reply.' } },
  { event: 'title', data: { title: 'Mock turn' } },
  { event: 'follow_ups', data: { followUps: ['Tell me more', 'What else?', 'Stop'] } },
  { event: 'done', data: { stopReason: 'end_turn' } },
];

// ── Endpoint registry ────────────────────────────────────────────────────────
//
// Anything not listed here gets a generic `{}` 200 response so the app
// doesn't trip on an unmocked endpoint. Override anything you care about
// per-spec via `installMockApi(page, { overrides: { ... } })`.

export interface MockOverrides {
  /** Custom SSE timeline for POST /api/chats/:id/message. */
  streamEvents?: SseEvent[];
  /** Delay (ms) before SSE body is sent. Used by cancel-resume specs. */
  streamDelayMs?: number;
  /** Pre-seeded workspaces returned by GET /api/workspaces and /workspaces/all. */
  workspaces?: unknown[];
  runs?: RunSummaryV1[];
  /** Server prefs GET /api/prefs returns besides onboardingCompletedAt (e.g. digestEnabled: true). */
  prefs?: Record<string, unknown>;
  /** Custom route handler. Called BEFORE built-ins — return true to short-circuit. */
  custom?: (route: Route) => Promise<boolean>;
  /**
   * Body of each POST /api/chats/background/subscribe connection, by its
   * number (1-based). The mock cannot hold a stream open, so each body ends
   * and the client reconnects. Default: a keepalive only, an older
   * backend's feed (no running-work list: the window works running work
   * out itself). A body that opens with runningWorkFrame's snapshot is a
   * backend that keeps the list.
   */
  backgroundFeed?: (connection: number) => string | Promise<string>;
  /**
   * Skills GET /api/skills and /api/skills/catalog return (SkillSummary shapes).
   * Default: none, with the library available. The catalog returns the
   * enabled library skills and every skill of the requested runtime.
   */
  skills?: Array<Record<string, unknown>>;
  /**
   * Holds each matching request for `ms` before it is answered, as a remote
   * machine's tunnel does (about 450 ms a round trip). `match` tests the path
   * after /api; default: every request.
   */
  latency?: { ms: number; match?: RegExp };
}

const AGENT_HASH = 'a'.repeat(64);

// ── Pane Presence mock controller (brief P3-7 gap #2/#3) ───────────────────
//
// A reusable, test-local stand-in for backend/src/services/panePresence.ts +
// the /panes/presence* routes in backend/src/routes/paneInspection.ts. Deliberately NOT a
// byte-for-byte reimplementation of the real registry's semantics (revision conflicts, TTL
// expiry, per-scope allocation caps, etc. — those already have real backend coverage in
// backend/test/panePresence.test.ts and backend/test/paneInspectionRoutes.test.ts). This
// controller exists ONLY to make the ONE thing a browser-only Playwright harness cannot get from
// a real backend observable end-to-end: that two independent renderer instances (two Playwright
// pages) submitting presence for the SAME workspace/pane each get their OWN distinct
// rendererLeaseId, and that closing/reloading one never touches the other's lease or triggers a
// chat/run cancel.
//
// Advertises `paneInspection: 'v1'` via GET /persistence/capabilities so
// usePanePresenceIntegration's capability gate (frontend/src/state/usePanePresenceIntegration.ts)
// actually turns the reporter on — installMockApi's own default capabilities response has no such
// field, so a spec that needs presence traffic MUST pass this controller's `handle` via
// `custom:` (it takes over the capabilities route too) rather than relying on defaults.
//
// Shareable by two Playwright pages in one test: the controller is a plain closure with mutable
// state, so two `installMockApi(pageN, { custom: controller.handle })` calls against the SAME
// controller instance observe and mutate the same in-memory maps — exactly like two renderer
// windows talking to one real backend process. Every counter and map is closure-local, so tests
// that construct a fresh controller cannot leak state or depend on execution order.
export interface PanePresenceMockController {
  handle(route: Route): Promise<boolean>;
  /** Every accepted PUT /panes/presence call, in arrival order. */
  readonly submitCalls: Array<{ rendererLeaseId: string; viewRevision: number; windowId: string; viewCount: number }>;
  /** Every DELETE /panes/presence call, in arrival order. */
  readonly removeCalls: Array<{ rendererLeaseId: string }>;
  /** Every POST /panes/presence/keepalive call, in arrival order. */
  readonly keepaliveCalls: Array<{ rendererLeaseId: string }>;
  /** Every POST /chats/:id/cancel call this controller observed, in arrival order — used to prove
   *  a pane-close/reload lifecycle path never triggers a cancel (brief P3-7 gap #3). */
  readonly cancelCalls: string[];
  /** Currently-live leases, keyed by rendererLeaseId, exactly as last submitted. Empty once a
   *  lease has been DELETEd. Read-only snapshot for test assertions. */
  liveLeases(): Array<{ rendererLeaseId: string; windowId: string; paneIds: string[] }>;
}

/** Creates a fresh, isolated Pane Presence mock controller. Construct one PER TEST (never share
 *  across tests) — see this module's own doc comment for why. */
export function createPanePresenceMockController(): PanePresenceMockController {
  interface Lease {
    rendererLeaseId: string;
    windowId: string;
    viewRevision: number;
    paneIds: string[];
  }
  const leasesById = new Map<string, Lease>();
  const submitCalls: PanePresenceMockController['submitCalls'] = [];
  const removeCalls: PanePresenceMockController['removeCalls'] = [];
  const keepaliveCalls: PanePresenceMockController['keepaliveCalls'] = [];
  const cancelCalls: string[] = [];
  let leaseCounter = 0;

  const json = (route: Route, data: unknown, status = 200) => route.fulfill({
    status, contentType: 'application/json', body: JSON.stringify(data),
  });

  return {
    submitCalls,
    removeCalls,
    keepaliveCalls,
    cancelCalls,
    liveLeases() {
      return Array.from(leasesById.values()).map((l) => (
        { rendererLeaseId: l.rendererLeaseId, windowId: l.windowId, paneIds: [...l.paneIds] }
      ));
    },
    async handle(route: Route): Promise<boolean> {
      const request = route.request();
      const url = new URL(request.url());
      const apiPath = url.pathname.replace(/^.*\/api/, '');
      const method = request.method();

      // Capability advertisement — takes over the default /persistence/capabilities response
      // entirely (rather than composing with installMockApi's own handler) so a spec using this
      // controller gets a single source of truth for what "paneInspection" support looks like.
      if (method === 'GET' && apiPath === '/persistence/capabilities') {
        await json(route, {
          protocolVersion: 2,
          authoritativeTurnPersistence: true,
          durableNodePrerequisite: true,
          explicitCommands: true,
          backgroundWorkspaceSync: false,
          legacySyncAccepted: true,
          paneInspection: 'v1',
        });
        return true;
      }

      if (method === 'PUT' && apiPath === '/panes/presence') {
        const body = request.postDataJSON() as {
          rendererLeaseId?: string;
          viewRevision: number;
          windowId: string;
          views: Array<{ paneId: string }>;
        };
        // A fresh rendererLeaseId per FIRST submission from a given renderer — this is the remote
        // of the whole controller: two pages that never supplied a rendererLeaseId each get
        // their OWN distinct lease, exactly matching the real registry's first-PUT-allocates
        // contract (backend/src/services/panePresence.ts).
        const rendererLeaseId = body.rendererLeaseId && leasesById.has(body.rendererLeaseId)
          ? body.rendererLeaseId
          : `mock-lease-${(leaseCounter += 1)}`;
        leasesById.set(rendererLeaseId, {
          rendererLeaseId,
          windowId: body.windowId,
          viewRevision: body.viewRevision,
          paneIds: body.views.map((v) => v.paneId),
        });
        submitCalls.push({
          rendererLeaseId, viewRevision: body.viewRevision, windowId: body.windowId, viewCount: body.views.length,
        });
        await json(route, {
          ok: true, rendererLeaseId, accepted: body.views.length, rejectedTargets: [],
        });
        return true;
      }

      if (method === 'DELETE' && apiPath === '/panes/presence') {
        const body = request.postDataJSON() as { rendererLeaseId: string; paneIds?: string[] };
        const lease = leasesById.get(body.rendererLeaseId);
        removeCalls.push({ rendererLeaseId: body.rendererLeaseId });
        if (!lease) {
          await json(route, { ok: false, code: 'NOT_FOUND' }, 404);
          return true;
        }
        let removedCount: number;
        if (body.paneIds && body.paneIds.length > 0) {
          // Partial removal — mirrors the real registry's paneIds-scoped DELETE
          // (backend/src/services/panePresence.ts's RemovePresenceRequest.paneIds): only the
          // named views drop, the lease itself survives with whatever remains.
          const toRemove = new Set(body.paneIds);
          const before = lease.paneIds.length;
          lease.paneIds = lease.paneIds.filter((id) => !toRemove.has(id));
          removedCount = before - lease.paneIds.length;
        } else {
          // No paneIds -> full lease removal (the "closing the last pane" / explicit teardown
          // case per usePanePresenceReporter.ts's own DELETE call sites).
          removedCount = lease.paneIds.length;
          leasesById.delete(body.rendererLeaseId);
        }
        await json(route, { ok: true, removed: removedCount });
        return true;
      }

      if (method === 'POST' && apiPath === '/panes/presence/keepalive') {
        const body = request.postDataJSON() as { rendererLeaseId: string };
        keepaliveCalls.push({ rendererLeaseId: body.rendererLeaseId });
        const lease = leasesById.get(body.rendererLeaseId);
        await json(
          route,
          lease ? { ok: true, renewedViews: lease.paneIds.length } : { ok: false, code: 'NOT_FOUND' },
          lease ? 200 : 404,
        );
        return true;
      }

      if (method === 'POST' && apiPath === '/panes/presence/allocate') {
        const body = request.postDataJSON() as { kind: string };
        const registrationId = `mock-surface-${(leaseCounter += 1)}`;
        await json(route, { registrationId, paneId: `surface:${registrationId}` });
        return true;
      }

      if (method === 'POST' && /^\/chats\/[^/]+\/cancel$/.test(apiPath)) {
        const nodeId = apiPath.split('/')[2];
        cancelCalls.push(nodeId);
        // Deliberately NOT `return true` — falls through to installMockApi's own built-in
        // /chats/:id/cancel handler (`json({ ok: true })`) so this controller only OBSERVES the
        // call rather than needing to reimplement its response shape.
        return false;
      }

      return false;
    },
  };
}

/** Stateful hermetic Custom Agents backend used by the release E2E. */
export function createCustomAgentsMockController() {
  // An enabled workspace-independent Agent, as one saved before the session started.
  const definition: AgentDefinitionDtoV1 = {
    version: 1, id: 'agent-e2e', ownerUserId: 'local-user', scope: 'global', workspaceId: null,
    name: 'E2E Implementer', description: 'Runs hermetic release checks.',
    instructions: 'Complete the bounded task and report evidence.',
    runtimeProfile: { version: 1, runtimeId: 'mock', providerId: 'mock', modelId: 'flash' },
    fallbackChain: [], toolRefs: [], skillRefs: [], mcpServerRefs: [], permissionPolicy: null,
    contextPolicy: { version: 1, includeWorkspaceInstructions: true, allowMessageContext: true,
      allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 10_000 },
    defaultRunTtlMs: null, status: AgentDefinitionStatus.Enabled, revision: 2, createdAt: 1, updatedAt: 2,
  };
  // The workspace the page lists Runs for: the one bootWithWorkspace created.
  let workspaceId = 'workspace-e2e';
  let restriction: { tool: string; reason: string } | undefined;
  let finished = false;
  const ensureSessionBodies: Array<Record<string, unknown>> = [];
  // The chat the Runs were spawned from, as the backend names it: the one whose session the page opened.
  let parentNodeId = 'mock-parent-node';
  const continuedRunIds: string[] = [];
  const savedRunIds: string[] = [];

  const effective = () => ({
    version: 1 as const,
    name: definition.name,
    description: definition.description,
    instructions: definition.instructions,
    runtimeProfile: definition.runtimeProfile,
    fallbackChain: definition.fallbackChain,
    capabilitySnapshot: { version: 1 as const, entries: [] },
    permissionPolicy: {
      version: 1 as const, preset: 'build' as const, categories: {}, maxDelegationDepth: 1,
      maxConcurrentRuns: 2, maxWallTimeMs: 60_000, maxAttempts: 2,
    },
    contextPolicy: definition.contextPolicy,
  });

  const result = (conclusion: string): NonNullable<AgentRunDtoV1['resultBundle']> => ({
    version: 1, status: 'completed', source: 'submitted',
    handoff: { conclusion, artifactsOrChanges: 'Validated in the hermetic workspace.', unresolvedIssues: '' },
    artifacts: [], resourceMutations: [], externalActions: [],
  });

  const runs = (): AgentRunDtoV1[] => {
    const common = {
      version: 1 as const, ownerUserId: 'local-user', workspaceId,
      effectiveDefinition: effective(), completionMode: AgentRunCompletionMode.Wake,
      parentRunId: null, parentAttemptId: null, parentNodeId,
      parentTurnId: 'turn-e2e', parentMessageId: 'assistant-e2e', parentToolCallId: 'tool-e2e',
      contextManifest: { version: 1 as const, entries: [], assembledAt: 1, estimatedChars: 0 },
      expectedResult: null,
      executionEnvironment: { version: 1 as const, kind: 'git_worktree' as const, cwd: '/mock/worktree',
        sourceWorkspaceId: workspaceId, baseCommit: 'abc123', snapshotHash: AGENT_HASH, createdAt: 1 },
      latestEventSeq: 2, createdAt: 1, startedAt: 2, archivedAt: null, expiresAt: null,
    };
    const saved: AgentRunDtoV1 = {
      ...common, id: 'run-saved', definitionId: definition.id, definitionRevision: definition.revision,
      invocationMode: AgentRunInvocationMode.Delegated, task: 'Saved Definition Run',
      status: AgentRunStatus.Completed, waitingReason: null, activeAttemptId: null,
      resultBundle: result('Saved Agent completed'), completedAt: 5, latestEventSeq: 0,
    };
    const ephemeral: AgentRunDtoV1 = {
      ...common, id: 'run-ephemeral', definitionId: null, definitionRevision: null,
      invocationMode: AgentRunInvocationMode.Delegated, task: 'Ephemeral fallback Run',
      status: finished ? AgentRunStatus.Completed : AgentRunStatus.Running,
      waitingReason: null, activeAttemptId: finished ? null : 'attempt-ephemeral-2',
      resultBundle: finished ? { ...result('Ephemeral Agent completed using the existing test results'), permissionDenial: restriction } : null,
      completedAt: finished ? 8 : null, latestEventSeq: finished ? 4 : restriction ? 3 : 2,
    };
    return [saved, ephemeral];
  };

  const attempts = (runId: string): AgentRunAttemptDtoV1[] => runId === 'run-ephemeral' ? [{
    version: 1, id: 'attempt-ephemeral-1', runId, attemptIndex: 0, profileIndex: 0,
    runtimeProfile: { version: 1, runtimeId: 'pi', providerId: 'mock', modelId: 'slow' },
    status: 'failed', publicSessionId: 'public-1', recoveryEnvelope: null, startedAt: 2,
    checkpointAt: 3, completedAt: 4,
    error: { version: 1, code: 'capacity', category: 'capacity', message: 'mock capacity fallback', retryable: true },
  }, {
    version: 1, id: 'attempt-ephemeral-2', runId, attemptIndex: 1, profileIndex: 1,
    runtimeProfile: { version: 1, runtimeId: 'pi', providerId: 'mock', modelId: 'flash' },
    status: finished ? 'completed' : 'running', publicSessionId: 'public-2', recoveryEnvelope: null,
    startedAt: 5, checkpointAt: 6, completedAt: finished ? 8 : null, error: null,
  }] : [{
    version: 1, id: 'attempt-saved-1', runId, attemptIndex: 0, profileIndex: 0,
    runtimeProfile: effective().runtimeProfile, status: 'completed', publicSessionId: 'public-saved',
    recoveryEnvelope: null, startedAt: 2, checkpointAt: 3, completedAt: 5, error: null,
  }];

  const events = (runId: string): AgentRunEventV1[] => {
    const history: AgentRunEventV1[] = [{
      version: 1, runId, seq: 0, attemptId: attempts(runId)[0]?.id ?? null,
      type: AgentRunEventType.Assistant, payload: { version: 1, text: `${runId} transcript` }, createdAt: 3,
    }];
    if (runId === 'run-ephemeral') {
      const attempt = { version: 1 as const, runId, attemptId: 'attempt-ephemeral-2' };
      history.push({ ...attempt, seq: 1, type: AgentRunEventType.RecoveryStarted, payload: { version: 1, reason: 'fallback' }, createdAt: 5 },
        { ...attempt, seq: 2, type: AgentRunEventType.RunStatusChanged, payload: { version: 1, from: 'recovering', to: 'running' }, createdAt: 6 });
      if (restriction) history.push({ ...attempt, seq: 3, type: AgentRunEventType.PermissionDenied, payload: { version: 1, ...restriction }, createdAt: 7 });
      if (finished) history.push({ ...attempt, seq: 4, type: AgentRunEventType.RunStatusChanged, payload: { version: 1, from: 'running', to: 'completed' }, createdAt: 8 });
    }
    return history;
  };

  const json = (route: Route, data: unknown, status = 200) => route.fulfill({
    status, contentType: 'application/json', body: JSON.stringify(data),
  });

  return {
    ensureSessionBodies,
    continuedRunIds,
    savedRunIds,
    denyWrite() { restriction = { tool: 'Write', reason: 'The file is outside this Run’s worktree.' }; },
    complete() { finished = true; },
    async handle(route: Route): Promise<boolean> {
      const request = route.request();
      const url = new URL(request.url());
      const apiPath = url.pathname.replace(/^.*\/api/, '');
      const method = request.method();
      if (method === 'GET' && apiPath === '/agent/status') {
        await json(route, {
          runtime: 'mock', label: 'Mock Runtime', hasRequiredKey: true,
          customAgentsEnabled: true,
          capabilities: { modes: true, permissions: true, models: false, providerModels: false,
            reasoning: false, apiKeys: false, warmSessions: false, saveContext: false, spawnBranches: true },
          availableRuntimes: [{ id: 'mock', label: 'Mock Runtime', available: true }],
        });
        return true;
      }
      const ensureSession = method === 'POST' ? /^\/nodes\/([^/]+)\/ensure-session$/.exec(apiPath) : null;
      if (ensureSession) {
        ensureSessionBodies.push(request.postDataJSON() as Record<string, unknown>);
        parentNodeId = decodeURIComponent(ensureSession[1]);
        return false;
      }
      if (apiPath === '/agents' && method === 'GET') {
        const enabledOnly = url.searchParams.get('discover') === 'enabled';
        await json(route, { definitions: !enabledOnly || definition.status === AgentDefinitionStatus.Enabled ? [definition] : [] });
        return true;
      }
      if (method === 'GET' && apiPath === '/agents/agent-e2e') {
        await json(route, { definition }); return true;
      }
      if (method === 'GET' && apiPath === '/agent-runs/subscribe') {
        const cursors: Record<string, number> = JSON.parse(url.searchParams.get('cursors') ?? '{}');
        const replay = Object.entries(cursors).flatMap(([id, cursor]) => events(id).filter((event) => event.seq > cursor));
        const body = replay.map((event) => `event: agent_run_event\ndata: ${JSON.stringify({ version: 1, event: 'agent_run_event', runId: event.runId, seq: event.seq, eventData: event, gapAfterSeq: null, emittedAt: event.createdAt })}\n\n`).join('');
        await route.fulfill({ status: 200, contentType: 'text/event-stream', body: body || `event: heartbeat\ndata: ${JSON.stringify({ version: 1, event: 'heartbeat', runId: null, seq: null, eventData: null, gapAfterSeq: null, emittedAt: 1 })}\n\n` });
        return true;
      }
      if (method === 'GET' && apiPath === '/agent-runs') {
        workspaceId = url.searchParams.get('workspaceId') ?? workspaceId;
        await json(route, { runs: runs() }); return true;
      }
      const detail = apiPath.match(/^\/agent-runs\/(run-saved|run-ephemeral)$/);
      if (method === 'GET' && detail) {
        const run = runs().find((candidate) => candidate.id === detail[1]);
        await json(route, run ? { run, attempts: attempts(run.id), events: events(run.id), interactions: [] } : { error: 'not_found' }, run ? 200 : 404);
        return true;
      }
      const eventList = apiPath.match(/^\/agent-runs\/(run-saved|run-ephemeral)\/events$/);
      if (method === 'GET' && eventList) { await json(route, { events: events(eventList[1]).filter((event) => event.seq > Number(url.searchParams.get('afterSeq') ?? -1)) }); return true; }
      const continuation = apiPath.match(/^\/agent-runs\/(run-saved|run-ephemeral)\/continue-as-branch$/);
      if (method === 'POST' && continuation) {
        continuedRunIds.push(continuation[1]);
        await json(route, { version: 1, runId: continuation[1], workspaceId,
          nodeId: 'continued-node', treeId: 'continued-tree', parentNodeId: 'mock-parent-node', mode: 'branch',
          imported: { task: true, result: true, transcript: false } }, 201);
        return true;
      }
      const save = apiPath.match(/^\/agent-runs\/(run-ephemeral)\/save-as-agent$/);
      if (method === 'POST' && save) {
        savedRunIds.push(save[1]);
        const saved: AgentDefinitionDtoV1 = { ...definition, id: 'agent-from-run', name: 'Saved Ephemeral Agent',
          status: AgentDefinitionStatus.Draft, revision: 1, createdAt: 9, updatedAt: 9 };
        await json(route, { version: 1, runId: save[1], definition: saved }, 201); return true;
      }
      return false;
    },
  };
}

let chatIdCounter = 0;
let nodeIdCounter = 0;
function nextChatId() {
  chatIdCounter += 1;
  return `mock-chat-${chatIdCounter}`;
}

function nextNodeId() {
  nodeIdCounter += 1;
  return `n-mock-${nodeIdCounter}`;
}

export async function installMockApi(page: Page, overrides: MockOverrides = {}) {
  chatIdCounter = 0;
  nodeIdCounter = 0;
  const spacesHome = createSpacesHomeMock();
  const memory = createMemoryMock();
  const companion = createCompanionMock();

  // Match only real backend calls: `<origin>/api/...`. A plain `**/api/**`
  // glob also matches Vite dev module URLs like
  // `http://127.0.0.1:3001/src/services/api/artifacts.ts` (the `/api/` segment
  // sits mid-path), which would return JSON for a module script and white-screen
  // the app. Anchoring `/api/` to just after the host avoids that.
  // Block submissions (forms, polls, choices and chat buttons): kept for this page, first write wins.
  const blockSubmissions = new Map<string, { host: string; submission: Record<string, unknown> }>();
  let backgroundConnections = 0;
  await page.route(/^https?:\/\/[^/]+\/api\//, async (route) => {
    const { latency } = overrides;
    if (latency && (latency.match?.test(new URL(route.request().url()).pathname.replace(/^.*\/api/, '')) ?? true)) {
      await new Promise((resolve) => setTimeout(resolve, latency.ms));
    }
    if (overrides.custom && (await overrides.custom(route))) return;

    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^.*\/api/, '');
    const method = route.request().method();

    if (method === 'GET' && url.pathname === '/api/health') {
      return route.fulfill({ json: { service: 'michi-backend', status: 'healthy' } });
    }

    // ── SSE stream ───────────────────────────────────────────────────────
    if (method === 'POST' && /^\/chats\/[^/]+\/message$/.test(path)) {
      if (overrides.streamDelayMs) {
        await new Promise((r) => setTimeout(r, overrides.streamDelayMs));
      }
      const body = sseBody(overrides.streamEvents ?? defaultTurn);
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        headers: { 'cache-control': 'no-cache' },
        body,
      });
    }
    if (/^\/workspaces\/[^/]+\/block-submissions$/.test(path)) {
      const reply = (status: number, data: unknown) =>
        route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
      if (method === 'GET') {
        const host = url.searchParams.get('host');
        return reply(200, { submissions: [...blockSubmissions.values()].filter((row) => row.host === host).map((row) => row.submission) });
      }
      const body = route.request().postDataJSON() as {
        host: { kind: 'page'; pageId: string } | { kind: 'chat'; nodeId: string; messageId: string };
        blockId: string; signature: string; value: unknown; text: string;
      };
      const host = body.host.kind === 'page' ? `page:${body.host.pageId}` : `chat:${body.host.nodeId}:${body.host.messageId}`;
      const key = `${host}\0${body.blockId}\0${body.signature}`;
      const existing = blockSubmissions.get(key);
      if (existing) return reply(409, { code: 'already_submitted', submission: existing.submission, error: 'already submitted' });
      const submission = { blockId: body.blockId, signature: body.signature, value: body.value, text: body.text, submittedAt: Date.now() };
      blockSubmissions.set(key, { host, submission });
      return reply(201, { submission });
    }
    // Every thread is as current as its seeded rows: nothing to catch up on.
    if (method === 'POST' && path === '/chats/background/cursors') {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ cursors: {} }) });
    }
    if (method === 'POST' && path === '/chats/background/subscribe') {
      backgroundConnections += 1;
      const feed = { status: 200, contentType: 'text/event-stream', headers: { 'cache-control': 'no-cache' } };
      if (!overrides.backgroundFeed) return route.fulfill({ ...feed, body: ': keepalive\n\n' });
      const body = await overrides.backgroundFeed(backgroundConnections);
      // A body held past the test's end finds the page gone.
      return route.fulfill({ ...feed, body }).catch(() => {});
    }
    // The unified runs feed (backend/src/routes/runsFeed.ts): a workspace with
    // no Runs, unless a spec's custom handler sends a tree. The body ends, so
    // the client reconnects with backoff, as from any mocked feed.
    if (method === 'GET' && path === '/runs/subscribe') {
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        headers: { 'cache-control': 'no-cache' },
        body: `event: snapshot\ndata: ${JSON.stringify({ runs: overrides.runs?.filter((run) => run.workspaceId === url.searchParams.get('workspaceId')) ?? [] })}\n\n`,
      });
    }
    if (method === 'GET' && /^\/chats\/[^/]+\/stream$/.test(path)) {
      const turnId = url.searchParams.get('fromTurnId') ?? 'mock-replay-turn';
      const seq = Number(url.searchParams.get('fromSeq') ?? 0);
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        headers: { 'cache-control': 'no-cache' },
        body: sseBody([{
          event: 'done',
          data: { turnId, seq, assistantId: 'mock-replay-assistant', persisted: true },
        }]),
      });
    }

    // ── JSON endpoints ───────────────────────────────────────────────────
    const json = (data: unknown) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });

    // ── Skills (backend/src/routes/skills.ts) ────────────────────────────
    if (path === '/skills' || path.startsWith('/skills/')) {
      const skills = overrides.skills ?? [];
      if (method === 'GET' && path === '/skills') {
        // The registry's runtimes that reported skills; a real backend names them itself.
        const runtimes = [...new Set(skills.map((skill) => skill.runtimeId).filter((id): id is string => typeof id === 'string'))]
          .map((id) => ({ id, label: `${id[0].toUpperCase()}${id.slice(1)}`, available: true }));
        return json({ skills, errors: [], libraryAvailable: true, runtimes });
      }
      if (method === 'GET' && path === '/skills/catalog') {
        // The / menu of one runtime: the enabled, user-invocable library
        // skills, every skill of the runtime with its flags, and the commands
        // it runs before a session lists them (the backend's
        // AgentRuntime.hostCommands; the mock names a few).
        const runtimeId = url.searchParams.get('runtimeId') ?? '';
        const commands: Record<string, string[]> = {
          claude: ['status', 'model', 'context', 'mcp'],
          kiro: ['clear', 'tools', 'mcp', 'context', 'usage'],
        };
        return json({
          skills: skills.filter((skill) => skill.origin === 'library'
            ? skill.userInvocable !== false && skill.enabled !== false
            : skill.runtimeId === runtimeId),
          errors: [],
          libraryAvailable: true,
          runtimes: [{ id: runtimeId, label: runtimeId.charAt(0).toUpperCase() + runtimeId.slice(1), available: true }],
          commands: (commands[runtimeId] ?? []).map((name) => ({ name, description: `Mock ${name}` })),
        });
      }
      if (method === 'GET' && path === '/skills/detail') {
        const skill = skills.find((entry) => entry.id === url.searchParams.get('id'));
        if (!skill) return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'Skill not found', code: 'not_found' }) });
        return json({ skill: { content: `---\nname: ${String(skill.name)}\ndescription: ${String(skill.description)}\n---\n`, files: [], ...skill } });
      }
      if (method === 'DELETE' && path.startsWith('/skills/library/')) return route.fulfill({ status: 204, body: '' });
      if ((method === 'POST' || method === 'PUT') && path.startsWith('/skills/library')) {
        let body: Record<string, unknown> = {};
        try { body = route.request().postDataJSON() as Record<string, unknown>; } catch { body = {}; }
        const name = typeof body.newName === 'string' ? body.newName : typeof body.name === 'string' ? body.name
          : decodeURIComponent(path.slice('/skills/library/'.length));
        return json({ skill: { id: `library:${name}`, name, description: '', origin: 'library', userInvocable: true, modelInvocable: true, enabled: body.enabled !== false } });
      }
    }

    // chat create
    if (method === 'POST' && path === '/chats') {
      return json({ chatId: nextChatId(), currentModeId: null });
    }
    if (method === 'POST' && path === '/node-ids/allocate') {
      let count = 1;
      try {
        const body = route.request().postDataJSON() as { count?: unknown };
        if (typeof body.count === 'number') count = body.count;
      } catch {
        count = 1;
      }
      return json({ nodeIds: Array.from({ length: count }, () => nextNodeId()) });
    }
    if (method === 'POST' && /^\/chats\/[^/]+\/load$/.test(path)) {
      return json({ currentModeId: null });
    }
    if (method === 'POST' && /^\/chats\/[^/]+\/cancel$/.test(path)) {
      return json({ ok: true });
    }
    if (method === 'POST' && /^\/chats\/[^/]+\/claim$/.test(path)) {
      return json({ owner: true });
    }
    if (method === 'POST' && /^\/chats\/[^/]+\/heartbeat$/.test(path)) {
      return json({ ok: true });
    }
    if (method === 'POST' && /^\/chats\/[^/]+\/release$/.test(path)) {
      return json({ ok: true });
    }
    if (method === 'POST' && /^\/chats\/[^/]+\/set-(mode|model)$/.test(path)) {
      return json({ currentModeId: null, currentModelId: 'mock-model' });
    }

    // boot gates (added to the app after these fixtures were first written).
    // Without these the app parks on the FirstRunSetup "Welcome to Michi"
    // wizard, which pops whenever onboarding is incomplete. Returning a
    // completed-onboarding pref simulates a returning user: no wizard, and
    // with no workspace the shell lands in the folder-less Chats workspace.
    if (method === 'GET' && path === '/prefs') {
      return json({ prefs: { onboardingCompletedAt: 1, ...overrides.prefs } });
    }
    if (method === 'PUT' && path === '/prefs') {
      return json({ ok: true });
    }
    if (method === 'GET' && path === '/ready') {
      return json({ status: 'ready', error: null });
    }
    // Terminals the backend runs (backend/src/routes/terminals.ts): available,
    // none running. route.fulfill cannot hold a stream open, so the stream sends
    // a prompt and ends (the pane then reconnects); specs that type into a live
    // terminal use fixtures/terminalFixtures.ts.
    if (path === '/terminals' && method === 'GET') return json({ available: true, terminals: [] });
    if (path === '/terminals' && method === 'POST') {
      const body = route.request().postDataJSON() as { terminalId: string; cwd: string; cols: number; rows: number };
      return json({ terminalId: body.terminalId, instance: 'mock', cwd: body.cwd, createdAt: 1, lastActiveAt: 1,
        exited: false, cols: body.cols, rows: body.rows, clients: { phone: 0, desktop: 0 } });
    }
    const terminalRoute = /^\/terminals\/[a-zA-Z0-9-]+(\/[a-z]+)?$/.exec(path);
    if (terminalRoute?.[1] === '/stream') {
      return route.fulfill({ status: 200, contentType: 'text/event-stream', headers: { 'cache-control': 'no-cache' },
        body: 'event: reset\ndata: {"type":"reset","seq":2,"instance":"mock","data":"$ ","exited":false}\n\n' });
    }
    if (terminalRoute) return json(method === 'DELETE' ? { closed: true } : { ok: true });
    // Phone access is off and unavailable unless a spec routes it; Settings
    // reads it when its machines or phone access page opens.
    if (method === 'GET' && path === '/mobile-access') {
      return json({ state: 'stopped', url: '', error: '', available: false });
    }
    if (method === 'GET' && path === '/auth-config') {
      return json({ requireAuth: false });
    }
    if (method === 'GET' && path === '/persistence/capabilities') {
      // Advisory probe (workspacePersistence never gates on it), but returning
      // the real v2 shape keeps the boot console clean.
      return json({
        protocolVersion: 2,
        authoritativeTurnPersistence: true,
        durableNodePrerequisite: true,
        explicitCommands: true,
        backgroundWorkspaceSync: false,
        legacySyncAccepted: true,
      });
    }

    // workspaces
    if (method === 'GET' && (path === '/workspaces' || path === '/workspaces/all')) {
      return json({ workspaces: overrides.workspaces ?? [] });
    }
    if (method === 'POST' && /^\/workspaces\/[^/]+\/sync$/.test(path)) {
      return json({ ok: true });
    }
    if (method === 'DELETE' && /^\/workspaces\/[^/]+$/.test(path)) {
      return json({ ok: true });
    }

    // nodes
    if (method === 'POST' && /^\/nodes\/[^/]+\/ensure-session$/.test(path)) {
      let requestBody: { chatId?: unknown } = {};
      try {
        requestBody = route.request().postDataJSON() as { chatId?: unknown };
      } catch {
        requestBody = {};
      }
      const existingChatId = typeof requestBody.chatId === 'string' ? requestBody.chatId : null;
      const nodeId = path.split('/')[2];
      return json({
        chatId: nodeId,
        currentModeId: null,
        resumeStrategy: existingChatId ? 'live' : 'fresh',
      });
    }
    if (method === 'PATCH' && /^\/nodes\/[^/]+$/.test(path)) {
      return json({ ok: true });
    }
    if (method === 'POST' && /^\/nodes\/[^/]+\/messages$/.test(path)) {
      return json({ ok: true });
    }

    // bootstrap
    if (path === '/agent/status') {
      return json({
        runtime: 'mock',
        label: 'Mock Runtime',
        customAgentsEnabled: false,
        capabilities: {
          modes: false,
          permissions: false,
          providerModels: false,
          reasoning: false,
          apiKeys: false,
          warmSessions: false,
          saveContext: false,
          spawnBranches: false,
        },
        availableRuntimes: [{ id: 'mock', label: 'Mock Runtime', available: true }],
        hasRequiredKey: true,
      });
    }
    if (path === '/modes') return json({ availableModes: [] });
    if (path === '/models') return json({ models: [], default_model: null });
    if (path === '/agent/models') return json({ models: [] });
    if (path === '/version') {
      return json({
        localHash: 'mock',
        localDate: '2026-01-01',
        remoteHash: null,
        remoteName: null,
        updateAvailable: false,
      });
    }
    if (method === 'POST' && path === '/warm') return json({ ok: true });
    if (method === 'POST' && path === '/migrate') return json({ migrated: false });

    // Spaces Home, Meta agent, Home cards and Scheduled jobs: empty, well-formed answers.
    if (await spacesHome.handle(route)) return;
    // Michi Memory: no memories, memory on, a quiet change feed, no automatic memory status.
    if (await memory.handle(route)) return;
    // The Companion: quiet (no items, no conversation), every route answered.
    if (await companion.handle(route)) return;

    // The review workbench's reads: no git or review provider behind this suite, as a backend whose review provider
    // is missing answers (424 unavailable), so a Review says it is not loaded.
    if (method === 'GET' && (path === '/review/source' || path === '/review/file')) {
      return route.fulfill({ status: 424, contentType: 'application/json', body: JSON.stringify({ error: 'review provider is not available', code: 'unavailable' }) });
    }

    // Default: empty 200. Loud enough to find in traces if we missed something.
    return json({ __unmocked: path });
  });
}

// ── App boot helpers ─────────────────────────────────────────────────────────

/**
 * Open New workspace as Home's workspace chip and the Workspaces page do (Michi
 * never opens it by itself). The shell listens only once hydrated, so the
 * event repeats until the dialog shows. Returns the dialog.
 */
export async function openNewWorkspaceDialog(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'New workspace', exact: true });
  await expect(async () => {
    if (!(await dialog.isVisible())) {
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('michi:open-new-workspace')));
    }
    await expect(dialog).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  return dialog;
}

/** Picks a machine from New workspace's machine menu, e.g. 'Connect SSH…'. */
export async function chooseMachine(page: Page, dialog: Locator, label: string) {
  await dialog.getByRole('button', { name: /^machine / }).click();
  await page.getByRole('menu', { name: 'Machine' }).getByText(label, { exact: true }).click();
}

/**
 * Boot the app and create a workspace with no cwd through New workspace.
 * Returns when the chat composer is visible.
 */
export async function bootWithWorkspace(page: Page, name = 'E2E Workspace') {
  await page.goto('/');
  const dialog = await openNewWorkspaceDialog(page);
  await dialog.getByRole('textbox').first().fill(name);
  await dialog.getByRole('button', { name: /^create$/i }).click();

  // Wait for the TipTap-backed MentionEditor used by the Home composer.
  await composerEditor(page).first().waitFor({ state: 'visible', timeout: 10_000 });
}
