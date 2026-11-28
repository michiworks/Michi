/**
 * T09 — Pi Agent Run conformance tests.
 *
 * Runs the shared conformance suite against PiRuntime. Pi uses the `allowlist`
 * tool mode, `native` steering, and resumes a Run's SDK transcript through a
 * `pi-run:v1:<scope Attempt id>` token.
 */

import test, { describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { PiRuntime } from '../src/agents/pi/PiRuntime';
import { PiRunAdapter } from '../src/agents/runs/piRunAdapter';
import { configureRuntimeDeps, __resetRuntimeDeps } from '../src/agents/runtimeDeps';
import { clearAllSessions } from '../src/agents/sessionRegistry';
import type {
  RuntimePermissionBroker,
  RuntimeSessionOwner,
  RuntimeToolProfile,
} from '../src/agents/types';
import {
  registerConformanceSuite,
  makeConformanceBroker,
  makeConformanceToolProfile,
  attemptIdOf,
  RUN_OWNER,
  CONFORMANCE_ATTEMPT_ID,
  type ConformanceHarness,
  type ConformanceSession,
} from './fixtures/runtimeRunConformance';

// ---------------------------------------------------------------------------
// Shared Pi test config
// ---------------------------------------------------------------------------

const agentConfig = {
  getAgentConfig: () => ({
    runtime: 'pi',
    provider: 'test',
    modelByRuntime: {},
    reasoningByRuntime: {},
  }),
  resolveModel: () => 'test-model',
  resolveReasoning: () => 'medium' as const,
};

const historyStore = {
  getNode: () => { throw new Error('Run must not query node history'); },
  listMessages: () => { throw new Error('Run must not query node messages'); },
  getWorkspace: () => null,
  getWorkspaceInstructions: () => null,
};

function configureDeps(dataDir: string): void {
  configureRuntimeDeps({ historyStore: historyStore as any, agentConfig, providerKeys: { getProviderApiKey: () => 'test-key' }, dataDir });
}

const bridge = {
  spawnBranches: async () => [],
  saveContext: () => null,
  updateContext: () => null,
};

// ---------------------------------------------------------------------------
// Pi conformance harness
// ---------------------------------------------------------------------------

function createPiHarness(): ConformanceHarness {
  configureRuntimeDeps({
    historyStore: historyStore as any,
    agentConfig,
    providerKeys: { getProviderApiKey: () => 'test-key' },
    dataDir: '/tmp/michi-pi-conformance',
  });

  const runtime = new PiRuntime(bridge as any);
  const adapter = new PiRunAdapter();

  return {
    runtimeLabel: 'Pi',
    adapter,

    async createRunSession(opts): Promise<ConformanceSession> {
      const session = await runtime.newSession({
        sessionId: attemptIdOf(opts.owner),
        cwd: process.cwd(),
        owner: opts.owner,
        profileHash: opts.profileHash ?? null,
        toolProfile: opts.toolProfile ?? makeConformanceToolProfile(),
        permissionBroker: opts.permissionBroker,
        workspaceId: opts.workspaceId ?? 'ws-conformance',
        ownerUserId: 'user-conformance',
        bootstrapInstructions: 'Conformance test instructions.',
        replayHistory: [],
      });

      return {
        session,
        nativeSessionId: session.nativeSessionId ?? null,
      };
    },

    acquireSession: (opts) => runtime.newSession({ ...opts, cwd: process.cwd(), toolProfile: makeConformanceToolProfile(),
      workspaceId: 'ws-conformance', bootstrapInstructions: 'Conformance test instructions.', replayHistory: [] }),

    // The shared token names the transcript scope's Attempt; PiRuntime.loadSession wants it as an object.
    async resumeRunSession(opts): Promise<ConformanceSession> {
      const prefix = 'pi-run:v1:';
      assert.ok(opts.nativeResumeToken.startsWith(prefix), 'Pi native tokens are pi-run:v1:<Attempt id>');
      const session = await runtime.loadSession({
        sessionId: attemptIdOf(opts.owner),
        cwd: process.cwd(),
        owner: opts.owner,
        profileHash: opts.profileHash ?? null,
        toolProfile: opts.toolProfile ?? makeConformanceToolProfile(),
        permissionBroker: opts.permissionBroker,
        workspaceId: 'ws-conformance',
        ownerUserId: 'user-conformance',
        bootstrapInstructions: 'Conformance test instructions.',
        replayHistory: [],
        nativeResumeToken: { v: 1, engine: 'pi-sdk', scopeAttemptId: opts.nativeResumeToken.slice(prefix.length), scopeProfileHash: opts.profileHash ?? null },
      });
      return { session, nativeSessionId: session.nativeSessionId ?? null };
    },

    async releaseSession(sessionId, expectedOwner) {
      await runtime.releaseSession(sessionId, expectedOwner);
    },

    async releaseSessionWrongOwner(sessionId, wrongOwner) {
      await runtime.releaseSession(sessionId, wrongOwner);
    },

    async cleanup() {
      await runtime.shutdown();
      clearAllSessions();
      __resetRuntimeDeps();
    },
  };
}

// ---------------------------------------------------------------------------
// Register shared conformance suite
// ---------------------------------------------------------------------------

registerConformanceSuite({
  test,
  describe,
  createHarness: createPiHarness,
});

// ---------------------------------------------------------------------------
// Pi-specific conformance extras
// ---------------------------------------------------------------------------

describe('Pi-specific conformance', () => {
  afterEach(() => {
    clearAllSessions();
    __resetRuntimeDeps();
  });

  test('a Pi Run session names its transcript scope, distinct from its Attempt id; a chat names none', async () => {
    configureDeps('/tmp/michi-pi-conformance-token');
    const runtime = new PiRuntime(bridge as any);
    const run = await runtime.newSession({ sessionId: CONFORMANCE_ATTEMPT_ID, cwd: process.cwd(), owner: RUN_OWNER,
      ownerUserId: 'user-conformance', profileHash: 'hash-a', bootstrapInstructions: 'test' });
    assert.equal(run.nativeSessionId, `pi-run:v1:${CONFORMANCE_ATTEMPT_ID}`);
    assert.notEqual(run.nativeSessionId, run.id);
    assert.deepEqual(run.getNativeResumeToken?.(), { v: 1, engine: 'pi-sdk', scopeAttemptId: CONFORMANCE_ATTEMPT_ID, scopeProfileHash: 'hash-a' });
    const chat = await runtime.newSession({ sessionId: 'chat-1', cwd: process.cwd(), ownerUserId: 'user-conformance' });
    assert.equal(chat.nativeSessionId ?? null, null);
    await runtime.shutdown();
  });

  test('Pi Run session does not query node history store', async () => {
    let nodeQueried = false;
    configureRuntimeDeps({
      historyStore: {
        getNode: () => { nodeQueried = true; throw new Error('Should not be called'); },
        listMessages: () => { nodeQueried = true; throw new Error('Should not be called'); },
        getWorkspace: () => null,
        getWorkspaceInstructions: () => null,
      } as any,
      agentConfig,
      providerKeys: { getProviderApiKey: () => 'test-key' },
      dataDir: '/tmp/michi-pi-conformance-hist',
    });

    const runtime = new PiRuntime(bridge as any);
    await runtime.newSession({
      sessionId: CONFORMANCE_ATTEMPT_ID,
      cwd: process.cwd(),
      owner: RUN_OWNER,
      bootstrapInstructions: 'test',
      replayHistory: [{ role: 'user', content: 'prior' }],
    });

    assert.equal(nodeQueried, false, 'Pi Run must not query node history');
    await runtime.shutdown();
    clearAllSessions();
    __resetRuntimeDeps();
  });
});
