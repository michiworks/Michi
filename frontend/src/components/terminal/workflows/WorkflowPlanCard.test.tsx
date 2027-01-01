import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReadyModelsDto, WorkflowRunDtoV1, WorkflowScriptPlanViewV1 } from 'michi-shared';
import { WorkflowPlanCard, scriptChanges, type WorkflowPlanCommands } from './WorkflowPlanCard';

const READY: ReadyModelsDto = vi.hoisted(() => ({
  version: 1,
  runtimes: [
    { runtimeId: 'claude', label: 'Claude', defaultModelId: 'opus', defaultProviderId: null, models: [{ modelId: 'opus', label: 'Opus 5.5' }, { modelId: 'sonnet', label: 'Sonnet 5' }] },
    { runtimeId: 'pi', label: 'Pi', defaultModelId: 'gemini', defaultProviderId: null, models: [{ modelId: 'gemini', label: 'Gemini 3.1 Pro' }] },
  ],
}) satisfies ReadyModelsDto);

vi.mock('../../../services/api/multiModelRuns', async () => {
  const actual = await vi.importActual<typeof import('../../../services/api/multiModelRuns')>('../../../services/api/multiModelRuns');
  return { ...actual, fetchReadyModels: vi.fn(async () => READY) };
});

const SCRIPT = [
  'export const meta = {',
  "  name: 'review-loop',",
  "  agents: { author: { runtime: 'claude', model: 'opus' }, kiroRev: { runtime: 'pi', model: 'gemini' } },",
  '}',
].join('\n');
const PROPOSED = SCRIPT.replace("kiroRev: { runtime: 'pi', model: 'gemini' }", "kiroRev: { runtime: 'kiro', model: 'sonnet' }");

function plan(patch: Partial<WorkflowScriptPlanViewV1> = {}): WorkflowScriptPlanViewV1 {
  return {
    phase: 'proposed', planRevision: 1,
    phases: [
      { title: 'Draft', detail: 'drafts the design', agents: ['author'] },
      { title: 'Review', detail: 'review it', agents: ['codexRev', 'kiroRev'] },
      { title: 'Revise', detail: 'If either wants changes, revises and goes back to 2, up to 3 times', agents: ['author'] },
      { title: 'Decide', detail: 'You decide whether to take it' },
    ],
    roles: [
      { key: 'author', runtimeId: 'claude', runtimeLabel: 'Claude', providerId: null, modelId: 'opus', modelLabel: 'Opus 5.5', access: 'write', executor: 'thread' },
      { key: 'codexRev', runtimeId: 'codex', runtimeLabel: 'Codex', providerId: null, modelId: 'gpt', modelLabel: 'GPT-6.1 sol', access: 'read-only', executor: 'run' },
      { key: 'kiroRev', runtimeId: 'kiro', runtimeLabel: 'Kiro', providerId: null, modelId: 'sonnet', modelLabel: 'Sonnet 5', access: 'read-only', executor: 'run' },
    ],
    script: SCRIPT,
    ...patch,
  };
}

function run(scriptPlan: WorkflowScriptPlanViewV1, patch: Partial<WorkflowRunDtoV1> = {}): WorkflowRunDtoV1 {
  return {
    version: 1, id: 'wfr_plan', runtime: 'michi', nativeId: 'mm_plan', workspaceId: 'ws', nodeId: 'caller', parentToolCallId: 'toolu_1',
    name: 'review-loop', status: 'paused', nodes: [], log: [], actions: [], startedAt: 1, updatedAt: 1, revision: 1, scriptPlan, ...patch,
  };
}

function commands(start: WorkflowPlanCommands['start'] = vi.fn(async () => 'sent' as const)): WorkflowPlanCommands & { [K in keyof WorkflowPlanCommands]: ReturnType<typeof vi.fn> } {
  return { start: vi.fn(start), cancel: vi.fn(), replaceRole: vi.fn() } as never;
}

const IDENTITY = { backendConnectionId: 'local', id: 'wfr_plan' };

describe('WorkflowPlanCard', () => {
  const viewScript = () => fireEvent.click(screen.getByRole('button', { name: 'View script' }));

  it('is a column per phase: its name, what it does, and a seat per role that names its model', () => {
    render(<WorkflowPlanCard run={run(plan())} identity={IDENTITY} commands={commands()} />);
    const card = screen.getByTestId('workflow-plan-card');
    const steps = within(card).getAllByTestId('workflow-plan-step');
    expect(steps.map((step) => [within(step).getByRole('group').getAttribute('aria-label'), step.querySelector('.wf-plan-says')?.textContent, ...within(step).queryAllByTestId('workflow-plan-model').map((seat) => seat.querySelector('.seat__name')?.textContent)])).toEqual([
      ['Draft', 'Drafts the design', 'authorOpus 5.5'], ['Review', 'Review it', 'codexRevGPT-6.1 sol', 'kiroRevSonnet 5'],
      ['Revise', 'If either wants changes, revises and goes back to 2, up to 3 times', 'authorOpus 5.5'], ['Decide', 'You decide whether to take it'],
    ]);
    expect(within(card).getAllByTestId('workflow-plan-model').map((button) => button.getAttribute('data-role'))).toEqual(['author', 'codexRev', 'kiroRev', 'author']);
    expect(within(steps[0]).getByRole('button', { name: 'author: Claude · Opus 5.5, edits files. Change model' })).toBeTruthy();
    expect(within(card).getAllByRole('button').slice(-3)).toEqual(['Start', 'Cancel', 'View script'].map((name) => within(card).getByRole('button', { name })));
  });

  it('draws no mark before its name while it waits, read as Needs you; a requested Start shows a pending ring', () => {
    const { container, rerender } = render(<WorkflowPlanCard run={run(plan())} identity={IDENTITY} commands={commands()} />);
    const head = () => container.querySelector('.seat-ground__head')!;
    expect(head().querySelector('svg')).toBeNull();
    expect(head().textContent).toMatch(/^Needs you: /);
    rerender(<WorkflowPlanCard run={run(plan({ startRequested: true }))} identity={IDENTITY} commands={commands()} />);
    expect(head().querySelector('.wf-head__mark svg')).toBeTruthy();
    expect(head().textContent).not.toContain('Needs you');
  });

  it('a model button opens the ready models under its seat, and a pick edits meta for that role', async () => {
    const controls = commands();
    render(<WorkflowPlanCard run={run(plan())} identity={IDENTITY} commands={controls} />);
    fireEvent.click(screen.getByRole('button', { name: /^kiroRev: Kiro · Sonnet 5/ }));
    const picker = await screen.findByRole('dialog', { name: 'Replace Kiro · Sonnet 5 · ready models only' });
    fireEvent.click(await within(picker).findByRole('button', { name: /Gemini 3\.1 Pro/ }));
    expect(controls.replaceRole).toHaveBeenCalledWith('kiroRev', { runtimeId: 'pi', providerId: null, modelId: 'gemini' });
  });

  it('Start sends the revision the card shows; a revised plan refetches instead', async () => {
    const onRefresh = vi.fn();
    const controls = commands(async () => 'revision_mismatch');
    render(<WorkflowPlanCard run={run(plan({ planRevision: 2 }))} identity={IDENTITY} commands={controls} onRefresh={onRefresh} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    expect(controls.start).toHaveBeenCalledWith(2);
    await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(controls.cancel).toHaveBeenCalledTimes(1);
  });

  it('shows the queued Start on a revised plan and still lets the user cancel', () => {
    const controls = commands();
    render(<WorkflowPlanCard run={run(plan({ planRevision: 2, startRequested: true, needsStart: 'Needs your Start' }))} identity={IDENTITY} commands={controls} />);
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    expect(screen.getByText('Starts when Michi finishes')).toBeTruthy();
    expect(screen.queryByText('Needs your Start')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(controls.cancel).toHaveBeenCalledTimes(1);
  });

  it('shows Starting… while it starts, with both buttons held', () => {
    const controls = commands();
    const card = (pending?: 'start') => <WorkflowPlanCard run={run(plan())} identity={IDENTITY} commands={controls} pending={pending} />;
    const { rerender } = render(card());
    screen.getByRole('button', { name: 'Start' }).focus();
    rerender(card('start'));
    const start = screen.getByRole('button', { name: 'Starting…' }) as HTMLButtonElement;
    expect(start.getAttribute('aria-disabled')).toBe('true');
    expect(start.querySelector('.ui-busy-label [aria-hidden="true"]')?.textContent).toBe('Start');
    expect(document.activeElement).toBe(start);
    fireEvent.click(start);
    expect(controls.start).not.toHaveBeenCalled();
    expect(start.getAttribute('aria-busy')).toBe('true');
    expect((screen.getByRole('button', { name: 'Cancel' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('View script shows the script read-only and marks the lines Michi changed in meta', () => {
    render(<WorkflowPlanCard run={run(plan({ proposedScript: PROPOSED, template: { name: 'compare', source: 'builtin', trusted: false } }))} identity={IDENTITY} commands={commands()} />);
    expect(screen.queryByTestId('workflow-plan-origin')).toBeNull();
    viewScript();
    expect(screen.getByTestId('workflow-plan-origin').textContent).toBe('built-in /compare · edited for this run');
    expect(screen.getByTestId('workflow-plan-script-changes').textContent).toBe('Edited before Start +1 −1');
    const marked = screen.getByTestId('workflow-plan-script').querySelectorAll('mark');
    expect([...marked].map((line) => line.textContent)).toEqual(["  agents: { author: { runtime: 'claude', model: 'opus' }, kiroRev: { runtime: 'pi', model: 'gemini' } },"]);
    fireEvent.click(screen.getByRole('button', { name: 'Hide script' }));
    expect(screen.queryByTestId('workflow-plan-script')).toBeNull();
  });

  it('a saved recipe that waits for Start says why', () => {
    render(<WorkflowPlanCard run={run(plan({ template: { name: 'compare-abc', source: 'personal', trusted: true }, needsStart: 'Needs your Start: this turn read a web page, so /compare-abc won’t start on its own.' }))}
      identity={IDENTITY} commands={commands()} />);
    expect(screen.getByTestId('workflow-plan-why').textContent).toMatch(/read a web page/);
    viewScript();
    expect(screen.getByTestId('workflow-plan-origin').textContent).toBe('your recipe /compare-abc · trusted');
  });

  it('a model that cannot run now holds Start until another is picked', () => {
    const roles = plan().roles.map((role) => (role.key === 'codexRev' ? { ...role, unavailable: true as const } : role));
    render(<WorkflowPlanCard run={run(plan({ roles }))} identity={IDENTITY} commands={commands()} />);
    expect((screen.getByRole('button', { name: 'Start' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('status').textContent).toBe('GPT-6.1 sol can\'t run now. Pick another model to start.');
    expect(screen.getByRole('button', { name: /^codexRev: Codex · GPT-6\.1 sol, not available now/ })).toBeTruthy();
  });

  it('read-only shows the plan without controls; a cancelled plan is one line', () => {
    const { rerender } = render(<WorkflowPlanCard run={run(plan())} identity={IDENTITY} commands={commands()} readOnly />);
    expect(screen.queryByRole('button', { name: 'Start' })).toBeNull();
    expect(screen.queryAllByTestId('workflow-plan-model')).toHaveLength(0);
    expect(screen.getAllByTestId('workflow-plan-role').map((seat) => [seat.tagName, seat.querySelector('.seat__name')?.textContent])[1]).toEqual(['DIV', 'codexRevGPT-6.1 sol']);
    rerender(<WorkflowPlanCard run={run(plan({ phase: 'cancelled' }), { status: 'cancelled', statusDetail: 'Replaced by a newer plan' })} identity={IDENTITY} commands={commands()} />);
    expect(screen.getByTestId('workflow-plan-card').textContent).toContain('replaced by a newer plan');
  });

  it('scriptChanges counts lines added and removed against the proposed script', () => {
    expect(scriptChanges('a\nb\nc', undefined)).toMatchObject({ added: 0, removed: 0 });
    expect(scriptChanges('a\nB\nc\nd', 'a\nb\nc')).toMatchObject({ added: 2, removed: 1 });
  });
});

it('closes the picker on Escape and gives the focus back to the model button', async () => {
  render(<WorkflowPlanCard run={run(plan())} identity={IDENTITY} commands={commands()} />);
  const [button] = screen.getAllByRole('button', { name: /^author: Claude · Opus 5\.5/ });
  button.focus();
  fireEvent.click(button);
  await screen.findByRole('dialog', { name: /Replace Claude · Opus 5\.5/ });
  await act(async () => { fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' }); });
  await waitFor(() => expect(screen.queryByRole('dialog', { name: /Replace Claude/ })).toBeNull());
});
