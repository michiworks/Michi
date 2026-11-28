import { describe, expect, it, vi } from 'vitest';
import { render, waitFor } from '@testing-library/react';
import { useContext, useEffect } from 'react';
import type { WorkflowRunDtoV1, WorkflowTemplateSummaryV1 } from 'michi-shared';
import { WorkflowDomainProvider, useOptionalWorkflowDomain, type WorkflowDomainApi, type WorkflowScriptApi } from '../../../state/workflowDomain';
import { WorkflowScriptProviders, wholeScriptDiff } from './WorkflowScriptProviders';
import { WorkflowLibraryContext, WorkflowScriptCommandsContext, type WorkflowLibrarySource, type WorkflowScriptCommandSource } from './workflowScriptCommands';

const chat = vi.hoisted(() => ({ actions: null as null | Record<string, ReturnType<typeof vi.fn>> }));
vi.mock('../../../state/chatStore', async () => {
  const actual = await vi.importActual<typeof import('../../../state/chatStore')>('../../../state/chatStore');
  return { ...actual, useOptionalChatActions: () => chat.actions };
});
const api = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn() }));
vi.mock('../../../services/api/workflowScripts', async () => {
  const actual = await vi.importActual<typeof import('../../../services/api/workflowScripts')>('../../../services/api/workflowScripts');
  return { ...actual, listWorkflowTemplates: api.list, getWorkflowTemplate: api.get };
});

const IDENTITY = { backendConnectionId: 'local', id: 'wfr_done' };
const DONE = {
  version: 1, id: 'wfr_done', runtime: 'michi', nativeId: 'wfs_done', workspaceId: 'ws', nodeId: 'caller', parentToolCallId: null,
  name: 'review-loop', status: 'completed', nodes: [], log: [], actions: [], startedAt: 1, updatedAt: 2, endedAt: 2, revision: 3,
  save: { name: 'review-loop' }, scriptPlan: { phase: 'started', planRevision: 1, phases: [], roles: [] },
} as WorkflowRunDtoV1;

function setup() {
  const domainApi: WorkflowDomainApi = { get: vi.fn(async () => DONE), act: vi.fn(), answer: vi.fn(), subscribe: vi.fn(() => () => {}) };
  const scriptApi = {
    start: vi.fn(), edit: vi.fn(), cancel: vi.fn(),
    changes: vi.fn(async () => DONE), wait: vi.fn(async () => DONE), save: vi.fn(async () => {}), trust: vi.fn(async () => {}), revoke: vi.fn(async () => {}),
  };
  const seen: { commands?: WorkflowScriptCommandSource | null; library?: WorkflowLibrarySource | null } = {};
  function Probe() {
    seen.commands = useContext(WorkflowScriptCommandsContext);
    seen.library = useContext(WorkflowLibraryContext);
    const domain = useOptionalWorkflowDomain();
    useEffect(() => { void domain?.load(IDENTITY); }, [domain]);
    return null;
  }
  render(
    <WorkflowDomainProvider api={domainApi} scriptApi={scriptApi as unknown as WorkflowScriptApi}>
      <WorkflowScriptProviders><Probe /></WorkflowScriptProviders>
    </WorkflowDomainProvider>,
  );
  return { domainApi, scriptApi, seen };
}

describe('WorkflowScriptProviders', () => {
  it("gives a run's cards Save, Apply, Discard, Check now, Stop waiting and Review diff, each on its route", async () => {
    chat.actions = { openReviewPane: vi.fn(() => 'pane:review:1') };
    try {
      const { domainApi, scriptApi, seen } = setup();
      await waitFor(() => expect(domainApi.get).toHaveBeenCalled());
      const commands = seen.commands!.commandsFor(IDENTITY);
      expect(commands.refreshAuthentication).toBeUndefined();
      commands.save!('repo');
      await waitFor(() => expect(scriptApi.save).toHaveBeenCalledWith('local', { workspaceId: 'ws', name: 'review-loop', source: 'repo', runId: 'wfr_done' }));
      // The run is read again: its card says where it was saved.
      await waitFor(() => expect(domainApi.get).toHaveBeenCalledTimes(2));
      commands.apply!();
      await waitFor(() => expect(scriptApi.changes).toHaveBeenCalledWith('local', 'wfr_done', 'apply'));
      commands.discard!();
      await waitFor(() => expect(scriptApi.changes).toHaveBeenCalledWith('local', 'wfr_done', 'discard'));
      commands.checkWait!('w2');
      await waitFor(() => expect(scriptApi.wait).toHaveBeenCalledWith('local', 'wfr_done', 'check_wait', 'w2'));
      commands.stopWait!('w2');
      await waitFor(() => expect(scriptApi.wait).toHaveBeenCalledWith('local', 'wfr_done', 'stop_wait', 'w2'));
      commands.reviewDiff!();
      expect(chat.actions.openReviewPane).toHaveBeenCalled();
      // A remote's checkout is not this window's: no Review diff there.
      expect(seen.commands!.commandsFor({ backendConnectionId: 'remote-1', id: 'wfr_done' }).reviewDiff).toBeUndefined();
    } finally {
      chat.actions = null;
    }
  });

  it('gives Settings › Workflows the library: entries with their trust, the whole script to review, trust of that version, revoke', async () => {
    const template = (patch: Partial<WorkflowTemplateSummaryV1>): WorkflowTemplateSummaryV1 => ({
      name: 'review-loop', source: 'repo', relPath: 'review-loop.js', sha256: 'a'.repeat(64), bytes: 10, trusted: false, ...patch,
    });
    api.list.mockResolvedValueOnce([
      template({ description: 'Opus drafts', trusted: true, trust: { id: 'wt_1', trustedAt: 1 } }),
      template({ source: 'personal', shadowedBy: 'repo', whenToUse: 'older' }),
      template({ name: 'migrate-callers', source: 'personal', relPath: 'migrate-callers.js', trust: { id: 'wt_2', trustedAt: 1 } }),
      template({ name: 'compare', source: 'builtin', relPath: 'compare.js' }),
    ]);
    api.get.mockResolvedValueOnce({ ...template({ name: 'migrate-callers', source: 'personal', relPath: 'migrate-callers.js', sha256: 'b'.repeat(64) }), script: 'line 1\nline 2\n' });
    const { scriptApi, seen } = setup();
    const entries = await seen.library!.list('ws');
    expect(api.list).toHaveBeenCalledWith('local', 'ws');
    expect(entries.map((entry) => [entry.name, entry.source, entry.trust, entry.trustId, !!entry.shadowed])).toEqual([
      ['review-loop', 'repo', 'trusted', 'wt_1', false],
      ['review-loop', 'personal', 'untrusted', undefined, true],
      ['migrate-callers', 'personal', 'changed', 'wt_2', false],
      ['compare', 'builtin', 'untrusted', undefined, false],
    ]);
    const review = await seen.library!.review(entries[2], 'ws');
    expect(review).toEqual({ diff: wholeScriptDiff('migrate-callers.js', 'line 1\nline 2\n'), sha256: 'b'.repeat(64), whole: true });
    expect(review.diff).toBe('--- /dev/null\n+++ b/migrate-callers.js\n@@ -0,0 +1,2 @@\n+line 1\n+line 2');
    await seen.library!.trust(entries[2], 'ws', review.sha256!);
    expect(scriptApi.trust).toHaveBeenCalledWith('local', 'ws', { source: 'personal', name: 'migrate-callers', sha256: 'b'.repeat(64) });
    await seen.library!.revoke(entries[0], 'ws');
    expect(scriptApi.revoke).toHaveBeenCalledWith('local', 'wt_1');
  });
});
