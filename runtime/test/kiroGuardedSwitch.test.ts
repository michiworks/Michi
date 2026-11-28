/**
 * Lane D, from the live kiro-cli 3.2.1 smoke (2026-11-12): a switch to a
 * guarded copy of the chat's agent must not silently miss. v3 answers
 * session/set_mode with `{}` for any id, one it has no agent for included,
 * so the switch sets the mode config option, whose answer names the value
 * applied; v2 answers an unknown agent with an error. And Kiro sends a
 * call's kind and arguments on its tool_call update, not in the permission
 * request, so the session remembers them for the host's consequence rules.
 * A read-only workflow step is a guarded turn too, and so is every turn of an
 * Agent Run; a runtime with no guarded agent to run it on cannot take a
 * workflow lane.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { HostTurnGuard } from '../src/contract/host';
import { createDefaultHost } from '../src/core/defaultHost';
import { AcpAgentRuntime, type KiroGuardedAgentOptions } from '../src/adapters/kiro/AcpAgentRuntime';
import { AcpAgentSession } from '../src/adapters/kiro/AcpAgentSession';
import { KIRO_FLAVOR } from '../src/adapters/kiro/acpAgentFlavor';
import { AcpClient } from '../src/adapters/kiro/acpClient';
import { KiroToolCallNames } from '../src/adapters/kiro/kiroToolNames';
import type { KiroEngine } from '../src/adapters/kiro/kiroProtocol';
import { headless, interactive } from './owners';

function client(engine: KiroEngine, applies: (value: string) => string) {
  const c = new AcpClient('/bin/false', '/tmp', undefined, engine);
  const internal = c as any;
  const calls: Array<{ method: string; params: any }> = [];
  internal.send = async (method: string, params: any) => {
    calls.push({ method, params });
    if (method === 'session/new') {
      return engine === 'v3'
        ? { sessionId: 's', modes: { currentModeId: 'vibe', availableModes: [] }, configOptions: [{ id: 'mode', type: 'select', category: 'mode', currentValue: 'vibe', options: [] }] }
        : { sessionId: 's', modes: { currentModeId: 'sample-builder', availableModes: [] } };
    }
    if (method === 'session/set_config_option') return { configOptions: [{ id: 'mode', type: 'select', category: 'mode', currentValue: applies(params.value) }] };
    if (method === 'session/set_mode') {
      if (applies(params.modeId) !== params.modeId) throw new Error('Internal error');
      return {};
    }
    return {};
  };
  return { c, calls };
}

test('v3: the guarded switch sets the mode option and fails when Kiro did not apply it', async () => {
  const { c, calls } = client('v3', (value) => (value === 'michi-does-not-exist' ? 'vibe' : value));
  await c.newSession();
  await c.selectAgentVerified('s', 'michi-guarded--sample-builder');
  assert.equal(calls.at(-1)!.method, 'session/set_config_option');
  assert.equal(c.getSessionInfo('s')?.modes?.currentModeId, 'michi-guarded--sample-builder');
  await assert.rejects(c.selectAgentVerified('s', 'michi-does-not-exist'), /did not apply config option mode/);
  // Plain setMode keeps the wire call it always made.
  await c.setMode('s', 'spec');
  assert.equal(calls.at(-1)!.method, 'session/set_mode');
});

test('v2: the guarded switch is set_mode, which rejects an agent Kiro does not have', async () => {
  const { c, calls } = client('v2', (value) => (value === 'michi-does-not-exist' ? 'sample-builder' : value));
  await c.newSession();
  await c.selectAgentVerified('s', 'michi-guarded--sample-builder');
  assert.equal(calls.at(-1)!.method, 'session/set_mode');
  await assert.rejects(c.selectAgentVerified('s', 'michi-does-not-exist'), /Internal error/);
});

test('a call\'s kind and arguments from its tool_call update are kept for its permission request', () => {
  const names = new KiroToolCallNames();
  names.remember({ toolCallId: 't1', title: 'Push main branch to origin', kind: 'execute', rawInput: { command: 'git push origin main' } });
  names.remember({ toolCallId: 't1', status: 'in_progress' });
  assert.deepEqual(names.call('t1'), { kind: 'execute', rawInput: { command: 'git push origin main' } });
  assert.deepEqual(names.call('t2'), {});
  assert.equal(names.get('t1'), undefined, 'a call without a name of its own still names nothing');
});

const GUARDED: KiroGuardedAgentOptions = {
    ensure: (base) => (base ? `michi-guarded--${base}` : null),
    isGuarded: (modeId) => modeId.startsWith('michi-guarded--'),
    baseOf: (modeId) => modeId.slice('michi-guarded--'.length),
};

const READ_ONLY_GUARDED: KiroGuardedAgentOptions = {
    ...GUARDED,
    ensureReadOnly: (base) => [...(base && base !== 'vibe' ? [`michi-guarded-ro--${base}`] : []), 'michi-guarded-ro'],
    isGuarded: (modeId) => modeId.startsWith('michi-guarded'),
    baseOf: (modeId) => modeId.replace(/^michi-guarded(-ro)?(--)?/, '') || null,
};

/**
 * The agents a Trust chat (or an Agent Run, read-only with `access`) on
 * `start` switches to over one turn the host guards `guard`; `unlisted`
 * agents Kiro does not have.
 */
async function switchesFor(guard: HostTurnGuard, run = false,
    opts: { access?: 'read_only' | 'read_write'; start?: string; guarded?: KiroGuardedAgentOptions; unlisted?: string[] } = {}): Promise<string[]> {
    let current = opts.start ?? 'stores-builder';
    const switched: string[] = [];
    const client = { async *prompt() { yield { sessionUpdate: 'turn_end', stopReason: 'end_turn' }; } };
    const runtime = {
        host: createDefaultHost({ logLevel: 'silent', permissionMode: 'trust', ports: { permissions: { turnGuard: () => guard } } }),
        engine: 'v3',
        flavor: KIRO_FLAVOR,
        approveForMe: false,
        guardedAgent: opts.guarded ?? GUARDED,
        guardedFallbacks: { get: () => undefined, set: () => {}, delete: () => {} },
        ensureClient: async () => client,
        getClient: () => client,
        getCurrentMode: () => current,
        getCurrentModel: () => null,
        setMode: async (_sid: string, modeId: string) => {
            if (opts.unlisted?.includes(modeId)) throw new Error('Internal error');
            switched.push(modeId);
            current = modeId;
        },
    } as unknown as AcpAgentRuntime;
    const session = new AcpAgentSession('node', 'sid', runtime, '/w', run
        ? { owner: headless('node'), permissionBroker: { requestPermission: async () => 'deny' }, ...(opts.access ? { workspaceAccess: opts.access } : {}) }
        : { owner: interactive('node') });
    for await (const _event of session.send('review this')) { /* drain */ }
    return switched;
}

test('a read-only workflow step runs on the guarded copy, as any guarded turn does', async () => {
    assert.deepEqual(await switchesFor('readonly'), ['michi-guarded--stores-builder']);
    assert.deepEqual(await switchesFor('none'), []);
});

test('an Agent Run runs every turn on the guarded copy: its broker, not the agent\'s pre-approved tools, decides each call', async () => {
    assert.deepEqual(await switchesFor('none', true), ['michi-guarded--stores-builder']);
});

test('a read-only Agent Run runs on a copy that pre-approves no reads (A2); a read-write one on the guarded copy', async () => {
    const guarded = READ_ONLY_GUARDED;
    assert.deepEqual(await switchesFor('none', true, { access: 'read_only', guarded }), ['michi-guarded-ro--stores-builder']);
    assert.deepEqual(await switchesFor('none', true, { access: 'read_write', guarded }), ['michi-guarded--stores-builder']);
    // v3's default mode has no file to copy: the stand-in, where a guarded chat turn would keep vibe.
    assert.deepEqual(await switchesFor('none', true, { access: 'read_only', guarded, start: 'vibe' }), ['michi-guarded-ro']);
    // A copy written after this kiro-cli started is one it does not list: the stand-in, which every kiro-cli lists.
    assert.deepEqual(await switchesFor('none', true, { access: 'read_only', guarded, unlisted: ['michi-guarded-ro--stores-builder'] }),
        ['michi-guarded-ro']);
    // Already on it: no switch.
    assert.deepEqual(await switchesFor('none', true, { access: 'read_only', guarded, start: 'michi-guarded-ro--stores-builder' }), []);
});

test('a read-only Agent Run Kiro can switch to no such copy does not run', async () => {
    await assert.rejects(switchesFor('none', true, { access: 'read_only', guarded: READ_ONLY_GUARDED,
        unlisted: ['michi-guarded-ro--stores-builder', 'michi-guarded-ro'] }), /pre-approves no reads, so nothing ran/);
    await assert.rejects(switchesFor('none', true, { access: 'read_only', guarded: { ...READ_ONLY_GUARDED,
        ensureReadOnly: () => { throw new Error('agents folder is read-only'); } } }), /so nothing ran: agents folder is read-only/);
});

test('a Kiro runtime takes a workflow lane only with a guarded agent, which a Meta agent runtime never has', () => {
    const runtime = (options: Partial<ConstructorParameters<typeof AcpAgentRuntime>[0]>) =>
        new AcpAgentRuntime({ host: createDefaultHost({ logLevel: 'silent' }), bridge: {}, ...options });
    assert.equal(runtime({ guardedAgent: GUARDED }).capabilities.workflowLane, undefined, 'absent: it can');
    assert.equal(runtime({}).capabilities.workflowLane, false);
    const meta = runtime({ guardedAgent: GUARDED, metaAgent: { toolset: 'chat', agentName: 'michi-meta' } });
    assert.equal(meta.guardedAgent, undefined);
    assert.equal(meta.capabilities.workflowLane, false);
    assert.equal(runtime({ capabilitiesOverride: { workflowLane: true } }).capabilities.workflowLane, false, 'an override cannot turn it on');
});
