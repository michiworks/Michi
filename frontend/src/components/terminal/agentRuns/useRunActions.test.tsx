import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AgentRunDtoV1 } from 'michi-shared';
import type { LocatedAgentRun } from './agentRunSelectors';

const mocks = vi.hoisted(() => ({
  openAgentRunAsChat: vi.fn(),
  revealBackendNode: vi.fn(async () => true),
}));
vi.mock('../../../services/api/agentRunActions', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../services/api/agentRunActions')>(),
  openAgentRunAsChat: mocks.openAgentRunAsChat,
}));
vi.mock('../../../state/chatStore', () => ({ useOptionalChatActions: () => ({ revealBackendNode: mocks.revealBackendNode }) }));

import { useOpenRunAsChat } from './useRunActions';

describe('Open as chat', () => {
  it('shows a remote Run’s chat by the ids this window holds it under', async () => {
    // 2026-12-24: a Run on the devbox opened from the Mac. backendFetch already names the new chat
    // remote:devbox:…; taking the prefix off again left the window looking for a workspace it does not
    // hold, and it said "The chat was made, but this window couldn't load it".
    mocks.openAgentRunAsChat.mockResolvedValue({ version: 1, runId: 'run-1', workspaceId: 'remote:devbox:ws',
      nodeId: 'remote:devbox:node-9', treeId: 'remote:devbox:tree-1', parentNodeId: 'remote:devbox:node-1', created: true });
    const resource = { backendConnectionId: 'devbox', value: { id: 'run-1', workspaceId: 'remote:devbox:ws' } as AgentRunDtoV1 } as LocatedAgentRun;
    const onOpened = vi.fn();
    const { result } = renderHook(() => useOpenRunAsChat(resource, onOpened));
    await act(async () => { result.current.open(); });
    expect(mocks.openAgentRunAsChat).toHaveBeenCalledWith({ backendConnectionId: 'devbox', id: 'run-1' }, 'remote:devbox:ws', expect.any(String));
    expect(mocks.revealBackendNode).toHaveBeenCalledWith('remote:devbox:ws', 'remote:devbox:node-9', 'remote:devbox:tree-1');
    expect(onOpened).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBeNull();
  });
});
