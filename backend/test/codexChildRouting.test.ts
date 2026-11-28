import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CodexRuntime } from 'michi-runtime/internal/adapters/codex/CodexRuntime';
import { fakeMcpRegistry } from './helpers/fakeMcpRegistry';
import { codexTestOptions } from './helpers/codexTestOptions';

function runtimeWith(sessions: Record<string, { ownsChildThread: (id: string) => boolean }>) {
  const client: any = {
    ensureStarted: async () => {}, request: async () => ({}), onNotification: () => () => {}, onServerRequest: () => {},
    onGlobalNotification: () => () => {}, onExit: () => () => {}, shutdown: async () => {}, isRunning: () => true,
  };
  const runtime = new CodexRuntime(
    { ...codexTestOptions(), bridge: {} as never, mcpSlots: fakeMcpRegistry({} as never, { mcpPort: 3001 }) },
    { client },
  ) as any;
  for (const [id, session] of Object.entries(sessions)) runtime.sessions.set(id, session);
  return runtime;
}

test('a sub-agent thread claimed by two sessions belongs to neither', () => {
  const a = { ownsChildThread: (id: string) => id === 'shared' || id === 'only-a' };
  const b = { ownsChildThread: (id: string) => id === 'shared' || id === 'only-b' };
  const runtime = runtimeWith({ a, b });
  assert.equal(runtime.sessionForThread('shared'), null);
  assert.equal(runtime.sessionForThread('only-a'), a);
  assert.equal(runtime.sessionForThread('only-b'), b);
  assert.equal(runtime.sessionForThread('nobody'), null);
});
