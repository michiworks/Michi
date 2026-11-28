import { afterEach, describe, expect, it, vi } from 'vitest';

const fetched = vi.hoisted(() => vi.fn());
vi.mock('./backendRequest', () => ({ backendFetch: fetched }));
import { listAgentModes } from './sessions';

const reply = (body: unknown) => fetched.mockResolvedValue({ ok: true, json: async () => body });
const plan = [{ id: 'plan', name: 'Plan' }];

afterEach(() => { fetched.mockReset(); });

describe('listAgentModes for a runtime', () => {
  it('asks by runtime id and keeps a catalog that names it', async () => {
    reply({ availableModes: plan, defaultModeId: null, runtimeId: 'claude' });
    const catalog = await listAgentModes(undefined, undefined, 'claude');
    expect(String(fetched.mock.calls[0][0])).toMatch(/\/modes\?runtimeId=claude$/);
    expect(catalog.availableModes).toEqual(plan);
  });

  it('discards a catalog that names no runtime or another (an older gateway answers for its default)', async () => {
    for (const echo of [{}, { runtimeId: 'kiro' }]) {
      reply({ availableModes: plan, defaultModeId: 'vibe', ...echo });
      expect(await listAgentModes(undefined, undefined, 'claude')).toEqual({ availableModes: [], defaultModeId: null, runtimeId: 'claude' });
    }
  });

  it('asks nothing of the runtime without an id', async () => {
    reply({ availableModes: plan, defaultModeId: 'vibe' });
    expect((await listAgentModes()).availableModes).toEqual(plan);
    expect(String(fetched.mock.calls[0][0])).not.toContain('runtimeId');
  });
});
