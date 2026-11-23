import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  AgentRunCompletionMode, AgentRunEventType, AgentRunInvocationMode, AgentRunStatus,
  type AgentRunAttemptDtoV1, type AgentRunDtoV1, type AgentRunEventV1,
  type AgentRunInteractionDtoV1,
} from 'michi-shared';
import type { LocatedAgentResource } from '../../../state/agentIdentity';

import { kbd } from '../../../lib/platform';
import { AgentRunPane } from './AgentRunPane';

const HASH = 'b'.repeat(64);
const resource: LocatedAgentResource<AgentRunDtoV1> = { backendConnectionId: 'remote-b', value: {
  version: 1, id: 'run-pane', ownerUserId: 'owner', workspaceId: 'ws', definitionId: null, definitionRevision: null,
  effectiveDefinition: { version: 1, name: 'Deleted Definition Snapshot', description: 'Works', instructions: 'Work',
    runtimeProfile: { version: 1, runtimeId: 'claude', modelId: 'sonnet' }, fallbackChain: [], capabilitySnapshot: { version: 1, entries: [] },
    permissionPolicy: { version: 1, preset: 'build', categories: {}, maxDelegationDepth: 1, maxConcurrentRuns: 2, maxWallTimeMs: 1000, maxAttempts: 2 },
    contextPolicy: { version: 1, includeWorkspaceInstructions: true, allowMessageContext: true, allowFileContext: true, allowArtifactContext: true, maxEstimatedChars: 1000 } },
  invocationMode: AgentRunInvocationMode.Manual, completionMode: AgentRunCompletionMode.Detach,
  parentRunId: null, parentNodeId: null, parentTurnId: null, parentMessageId: null, parentToolCallId: null, parentAttemptId: null,
  task: 'Inspect the code', contextManifest: { version: 1, entries: [{ kind: 'summary', label: 'Brief', content: 'Context', sha256: HASH }], assembledAt: 1, estimatedChars: 7 },
  expectedResult: null, executionEnvironment: { version: 1, kind: 'shared_workspace', cwd: '/tmp', sourceWorkspaceId: 'ws', snapshotHash: HASH, createdAt: 1 },
  status: AgentRunStatus.Running, waitingReason: null, activeAttemptId: 'attempt-1', resultBundle: null,
  latestEventSeq: 1, createdAt: 1, startedAt: 2, completedAt: null, archivedAt: null, expiresAt: null,
} };
const attempt: AgentRunAttemptDtoV1 = { version: 1, id: 'attempt-1', runId: 'run-pane', attemptIndex: 0, profileIndex: 0,
  runtimeProfile: { version: 1, runtimeId: 'claude', modelId: 'sonnet' }, status: 'running', publicSessionId: 'session', recoveryEnvelope: null,
  startedAt: 2, checkpointAt: null, completedAt: null, error: null };
const events: AgentRunEventV1[] = [{ version: 1, runId: 'run-pane', seq: 0, attemptId: 'attempt-1',
  type: AgentRunEventType.Assistant, payload: { text: 'FULL TRANSCRIPT DETAIL' }, createdAt: 3 }];
const pending: AgentRunInteractionDtoV1 = { version: 1, id: 'interaction-1', runId: 'run-pane', attemptId: 'attempt-1',
  kind: 'permission', status: 'pending', request: { tool: 'bash' }, response: null, createdAt: 4, resolvedAt: null };

describe('AgentRunPane', () => {
  it('renders the delegated task as the first message and opens agent metadata from the header', () => {
    render(<AgentRunPane run={resource} attempts={[attempt]} events={events} onClose={() => {}} />);
    expect(screen.getByTestId('run-task').textContent).toContain('Inspect the code');
    expect(screen.queryByTestId('run-metadata-popover')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Agent metadata' }));
    const popover = screen.getByTestId('run-metadata-popover');
    expect(popover.textContent).toContain('build preset');
    expect(popover.textContent).toContain('shared workspace');
    expect(popover.textContent).toContain('context · 1 items · immutable');
    fireEvent.click(screen.getByRole('button', { name: 'Agent metadata' }));
    expect(screen.queryByRole('dialog', { name: 'Agent metadata' })).toBeNull();
  });

  it('names the delegation policy rule the Run was spawned under, or only its profile when spawn_agent named that', () => {
    const { rerender } = render(<AgentRunPane run={resource} delegation={{ taskClass: 'simple_research', profileName: 'codex-quick' }} onClose={() => {}} />);
    fireEvent.click(screen.getByRole('button', { name: 'Agent metadata' }));
    expect(screen.getByTestId('run-metadata-popover').textContent).toContain('policySimple research → codex-quick');
    rerender(<AgentRunPane run={resource} delegation={{ taskClass: null, profileName: 'codex-quick' }} onClose={() => {}} />);
    expect(screen.getByTestId('run-metadata-popover').textContent).toContain('policycodex-quickenvironment');
  });

  it('moves focus into agent metadata, and back to the name on Esc and on a press outside it', async () => {
    render(<AgentRunPane run={resource} attempts={[attempt]} events={events} onClose={() => {}} />);
    const name = screen.getByRole('button', { name: 'Agent metadata' });
    fireEvent.click(name);
    expect(screen.getByTestId('run-metadata-popover')).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.textContent).toContain('context · 1 items'));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Agent metadata' })).toBeNull();
    expect(document.activeElement).toBe(name);
    expect(name.getAttribute('aria-expanded')).toBe('false');
    // Fading out, it is inert and leaves the next Esc to the page.
    expect(screen.getByTestId('run-metadata-popover').closest('[inert]')).not.toBeNull();
    const page = vi.fn();
    window.addEventListener('keydown', page);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    window.removeEventListener('keydown', page);
    expect(page).toHaveBeenCalledOnce();

    fireEvent.click(name);
    await waitFor(() => expect(screen.getByTestId('run-metadata-popover').contains(document.activeElement)).toBe(true));
    fireEvent.pointerDown(screen.getByText('FULL TRANSCRIPT DETAIL'));
    expect(screen.queryByRole('dialog', { name: 'Agent metadata' })).toBeNull();
    expect(document.activeElement).toBe(name);
  });

  it('queues steering by default and exposes immediate stop as a distinct action', () => {
    const send = vi.fn();
    render(<AgentRunPane run={resource} attempts={[attempt]} onClose={() => {}} onSendInput={send} />);
    const input = screen.getByLabelText('Steer Agent Run');
    fireEvent.change(input, { target: { value: 'Continue safely' } });
    fireEvent.click(screen.getByRole('button', { name: 'Queue input' }));
    expect(send).toHaveBeenLastCalledWith(
      { backendConnectionId: 'remote-b', id: 'run-pane' },
      { version: 1, text: 'Continue safely', mode: 'queued', expectedAttemptId: 'attempt-1' },
    );
    fireEvent.change(input, { target: { value: 'Redirect now' } });
    fireEvent.click(screen.getByRole('button', { name: 'Stop & redirect' }));
    expect(send.mock.calls.at(-1)?.[1].mode).toBe('immediate');
  });

  it('queues on Enter and stops & redirects on Alt+Enter, as its buttons say', () => {
    const send = vi.fn();
    render(<AgentRunPane run={resource} attempts={[attempt]} onClose={() => {}} onSendInput={send} />);
    const input = screen.getByLabelText('Steer Agent Run');
    expect(screen.getByRole('button', { name: 'Queue input' }).textContent).toContain(kbd('enter'));
    expect(screen.getByRole('button', { name: 'Stop & redirect' }).textContent).toContain(kbd('alt', 'enter'));
    fireEvent.change(input, { target: { value: 'Keep going' } });
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
    expect(send).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(send).toHaveBeenLastCalledWith(
      { backendConnectionId: 'remote-b', id: 'run-pane' },
      { version: 1, text: 'Keep going', mode: 'queued', expectedAttemptId: 'attempt-1' },
    );
    fireEvent.change(input, { target: { value: 'Redirect now' } });
    fireEvent.keyDown(input, { key: 'Enter', altKey: true });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls.at(-1)?.[1]).toMatchObject({ text: 'Redirect now', mode: 'immediate' });
  });

  it('removes pending actions after interaction resolution and closes by composite identity', () => {
    const close = vi.fn();
    const respond = vi.fn();
    const { rerender } = render(<AgentRunPane run={resource} interactions={[pending]} onClose={close} onRespondInteraction={respond} />);
    expect(screen.getByTestId('pending-interaction-actions')).not.toBeNull();
    rerender(<AgentRunPane run={resource} interactions={[{ ...pending, status: 'resolved', response: { decision: 'allow' }, resolvedAt: 5 }]} onClose={close} onRespondInteraction={respond} />);
    expect(screen.queryByTestId('pending-interaction-actions')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Close Run Pane' }));
    expect(close).toHaveBeenCalledWith({ backendConnectionId: 'remote-b', id: 'run-pane' });
  });

  it('says when the parent agent, not the user, answered a permission', () => {
    const answered = (response: AgentRunInteractionDtoV1['response']) => ({ ...pending, status: 'resolved' as const, response, resolvedAt: 5 });
    const { rerender } = render(<AgentRunPane run={resource} interactions={[answered({ decision: 'allow' })]} onClose={() => {}} />);
    expect(screen.getByText('resolved')).not.toBeNull();
    rerender(<AgentRunPane run={resource} interactions={[answered({ version: 1, text: 'no', decision: 'deny', answeredBy: { kind: 'parent_agent', nodeId: 'chat-a' } })]} onClose={() => {}} />);
    expect(screen.getByText('denied by the parent agent')).not.toBeNull();
  });

  it('keeps Allow, aria-disabled, while its answer is sent, then gives focus to the answered request', () => {
    const respond = vi.fn();
    const props = { run: resource, onClose: () => {}, onRespondInteraction: respond };
    const { rerender } = render(<AgentRunPane {...props} interactions={[pending]} />);
    const allow = screen.getByRole('button', { name: 'Allow' });
    allow.focus();
    fireEvent.click(allow);
    rerender(<AgentRunPane {...props} interactions={[pending]} busy />);
    expect(allow.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(allow);
    expect(respond).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(allow);
    rerender(<AgentRunPane {...props} interactions={[{ ...pending, status: 'resolved', response: { decision: 'allow' }, resolvedAt: 5 }]} />);
    expect(document.activeElement?.textContent).toContain('resolved');
  });

  it('shows the result of a run that finishes while it is open, and of one opened finished', () => {
    const resultBundle: NonNullable<AgentRunDtoV1['resultBundle']> = {
      version: 1, status: 'completed', source: 'submitted',
      handoff: { conclusion: 'All checks pass', artifactsOrChanges: 'Changed one file', unresolvedIssues: '' },
      artifacts: [], resourceMutations: [], externalActions: [],
    };
    const finished = { ...resource, value: { ...resource.value, status: AgentRunStatus.Completed, resultBundle, completedAt: 9 } };
    const { rerender, unmount } = render(<AgentRunPane run={resource} onClose={() => {}} />);
    expect(screen.queryByTestId('run-result')).toBeNull();
    rerender(<AgentRunPane run={finished} onClose={() => {}} />);
    expect(screen.getByTestId('run-result').textContent).toContain('All checks pass');
    expect(screen.getByTestId('agent-run-pane').querySelector('header')!.textContent).toContain(`${AgentRunStatus.Completed} ·`);
    unmount();
    render(<AgentRunPane run={finished} onClose={() => {}} />);
    expect(screen.getByTestId('run-result').textContent).toContain('All checks pass');
  });
});
