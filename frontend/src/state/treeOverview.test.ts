import { describe, expect, it } from 'vitest';
import type { ChatNodeState } from './chatTypes';
import { buildBranchChildrenOf } from './tree';
import { latestTreeTurn } from './treeOverview';

const node = (entries: Array<{ at: number; text: string }>, extra: Partial<ChatNodeState> = {}): ChatNodeState => ({
  nodeId: 'n', projectId: 'p', chatId: null, kind: 'chat', status: 'idle',
  title: 'Conversation', messages: [], followUps: [], branchOverviewEntries: entries, ...extra,
});

describe('latestTreeTurn', () => {
  it('lets a newer successful branch supersede an older failed sibling', () => {
    const children = buildBranchChildrenOf([{ source: 'root', target: 'failed' }, { source: 'root', target: 'success' }]);
    const nodes = {
      root: node([]),
      failed: node([], { status: 'error', errorCompletedAt: 10 }),
      success: node([{ at: 20, text: 'Completed.' }], { lastAssistantAt: 20 }),
    };
    expect(latestTreeTurn('root', children, nodes)).toBe(nodes.success);
    nodes.failed.errorCompletedAt = 30;
    expect(latestTreeTurn('root', children, nodes)).toBe(nodes.failed);
  });
});
