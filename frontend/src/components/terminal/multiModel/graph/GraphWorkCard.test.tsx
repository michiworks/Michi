import React, { useEffect } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MultiModelGraphLaneView, MultiModelGraphStepView, MultiModelGraphView, WorkflowRunDtoV1 } from 'michi-shared';
import { ChatNodeStoreContext } from '../../../../state/chatStore';
import type { ChatNodeState } from '../../../../state/chatTypes';
import { WorkflowDomainProvider, useOptionalWorkflowDomain, workflowRunKey, type WorkflowDomainApi } from '../../../../state/workflowDomain';
import { GraphWorkCard } from './GraphWorkCard';

const chat = vi.hoisted(() => ({
  actions: null as null | Record<string, ReturnType<typeof vi.fn>>,
  projects: null as null | { projects: unknown[]; activeProject: { id: string } },
}));
vi.mock('../../../../state/chatStore', async () => {
  const actual = await vi.importActual<typeof import('../../../../state/chatStore')>('../../../../state/chatStore');
  return { ...actual, useOptionalChatActions: () => chat.actions, useOptionalChatProjects: () => chat.projects };
});

const lane = (key: string, label: string, patch: Partial<MultiModelGraphLaneView> = {}): MultiModelGraphLaneView => ({
  key, label, runtimeId: 'codex', providerId: null, modelId: null, effort: null, runtimeLabel: 'Codex', modelLabel: 'GPT-6.1',
  context: 'fresh', access: 'read-only', childNodeId: `child-${key}`, ...patch,
});

const step = (id: string, laneKey: string, wave: number, patch: Partial<MultiModelGraphStepView> = {}): MultiModelGraphStepView => ({
  id, lane: laneKey, status: 'completed', wave, access: 'read-only', context: 'fresh', inputs: [], minInputs: 0, promptPreview: '', segments: [{ k: 'active', from: 1_000, to: 9_000 }], ...patch,
});

const VIEW: MultiModelGraphView = {
  version: 2, phase: 'running', title: 'Review the payments retry design', taskPreview: '', planRevision: 1, callerNodeId: 'caller', callerMessageId: 'm1',
  autonomyChoices: ['ask'], autonomy: 'ask', budget: { limitTokens: null, usedTokens: 0 }, startedAt: 1_000,
  lanes: [lane('author', 'Author', { runtimeId: 'claude', runtimeLabel: 'Claude Code', access: 'write' }), lane('ra', 'Reviewer A')],
  steps: [step('draft', 'author', 1, { access: 'write' }), step('review-a', 'ra', 2, { status: 'running', inputs: ['draft'], minInputs: 1, needsYouRank: 1 })],
  finish: { kind: 'synthesize', from: ['draft', 'review-a'], status: 'pending' },
};

const RUN: WorkflowRunDtoV1 = {
  version: 1, id: 'wfr_1', runtime: 'michi', nativeId: 'mm_1', workspaceId: 'ws', nodeId: 'caller', parentToolCallId: null, name: VIEW.title,
  status: 'running', log: [], actions: ['stop'], startedAt: 1_000, updatedAt: 9_000, revision: 3, multiModelGraph: VIEW,
  nodes: [{
    id: 'review-a', kind: 'agent', title: 'review-a', status: 'running', currentTool: 'rg -n retry',
    blockedBy: { kind: 'stalled', text: 'has been running rg -n retry for 9 min without output', refs: [], root: 'Reviewer A has been running rg -n retry for 9 min without output' },
  }],
};

const RUN_KEY = workflowRunKey({ backendConnectionId: 'local', id: 'wfr_1' });

function Feed() {
  const subscribe = useOptionalWorkflowDomain()?.subscribeWorkspace;
  useEffect(() => subscribe?.('ws'), [subscribe]);
  return null;
}

/** The caller chat, as the chat store holds it; `patch` places it (a Scheduled-only thread). */
function callerStore(patch: Partial<ChatNodeState> = {}) {
  const caller = { nodeId: 'caller', kind: 'chat', chatId: null, projectId: 'ws', title: 'Caller', messages: [], followUps: [], status: 'idle', ...patch } as ChatNodeState;
  return {
    getNode: (id: string) => (id === 'caller' ? caller : undefined),
    getNodes: () => ({ caller }),
    subscribeNode: () => () => {},
    subscribe: () => () => {},
    getStructureVersion: () => 0,
    subscribeStructure: () => () => {},
  };
}

function setup(props: Partial<React.ComponentProps<typeof GraphWorkCard>> = {}, caller: Partial<ChatNodeState> = {}) {
  const api: WorkflowDomainApi = {
    get: vi.fn(async () => RUN),
    act: vi.fn(),
    answer: vi.fn(),
    subscribe: vi.fn((_workspaceId, options) => { options.onRun(RUN); return () => {}; }),
  };
  const onClose = vi.fn();
  const onMenuOpenChange = vi.fn();
  render(
    <ChatNodeStoreContext.Provider value={callerStore(caller)}>
      <WorkflowDomainProvider api={api}>
        <Feed />
        <GraphWorkCard runKey={RUN_KEY} rowKey="row" expanded={false} onClose={onClose} onMenuOpenChange={onMenuOpenChange} {...props} />
      </WorkflowDomainProvider>
    </ChatNodeStoreContext.Provider>,
  );
  return { api, onClose, onMenuOpenChange, card: screen.getByTestId('background-workflow-row') };
}

beforeEach(() => {
  chat.actions = { openPanesSideBySide: vi.fn(), sendMessage: vi.fn() };
  chat.projects = { projects: [{ id: 'ws', name: 'WS', chatIds: ['caller'], edges: [], trees: [{ id: 'tree', rootNodeId: 'caller', createdAt: 0 }], createdAt: 0 }], activeProject: { id: 'ws' } };
  // The step drawer's pages never answer here.
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GraphWorkCard', () => {
  it('opens the step a request names over the drawer, takes Escape while it shows, and closes the drawer once its branch opens', async () => {
    const { api, onClose, onMenuOpenChange, card } = setup({ focus: { stepId: 'review-a', seq: 1 } });
    expect(card.getAttribute('data-background-work-key')).toBe('row');
    expect(card.getAttribute('data-active')).toBe('true');
    expect(within(card).getByTestId('graph-progress-card').getAttribute('data-phase')).toBe('running');
    const drawer = screen.getByRole('dialog', { name: 'Reviewer A' });
    expect(onMenuOpenChange).toHaveBeenLastCalledWith(true);
    // While a layer shows, the full run is read.
    await act(async () => {});
    expect(api.get).toHaveBeenCalledWith('local', 'wfr_1');

    fireEvent.click(within(drawer).getByRole('tab', { name: 'Output' }));
    fireEvent.click(within(drawer).getByRole('button', { name: 'Open branch' }));
    expect(chat.actions!.openPanesSideBySide).toHaveBeenCalledWith('caller', ['child-ra'], { focusNodeId: 'child-ra' });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onMenuOpenChange).toHaveBeenLastCalledWith(false);
  });

  it('layers a chip\'s step and the timeline over the drawer, one at a time', () => {
    const { onMenuOpenChange, card } = setup();
    expect(onMenuOpenChange).not.toHaveBeenCalled();
    fireEvent.click(within(card).getByRole('button', { name: 'Author, Done' }));
    expect(screen.getByRole('dialog', { name: 'Author' })).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onMenuOpenChange).toHaveBeenLastCalledWith(false);
    fireEvent.click(within(card).getByRole('button', { name: 'Timeline' }));
    const timeline = screen.getByRole('dialog', { name: 'Timeline' });
    expect(within(timeline).getAllByTestId('graph-timeline-lane').map((row) => row.getAttribute('data-lane'))).toEqual(['author', 'ra']);
    expect(screen.queryByRole('dialog', { name: 'Author' })).toBeNull();
    expect(onMenuOpenChange).toHaveBeenLastCalledWith(true);
  });

  it('has no run controls where its caller is read-only, and keeps the steps and the timeline', () => {
    const { card } = setup({}, { scheduledOnlyJobId: 'job-1' });
    expect(within(card).queryByRole('button', { name: 'Stop all' })).toBeNull();
    expect(within(card).queryByRole('button', { name: 'Skip this step' })).toBeNull();
    expect(within(card).getByRole('button', { name: 'Timeline' })).toBeTruthy();
    expect(within(card).getByRole('button', { name: 'Reviewer A, Needs you' })).toBeTruthy();
  });
});
