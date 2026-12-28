import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyModelPickerPreferences, modelPickerKey, type ModelPickerPreferences } from 'michi-shared';
import { ComposerModelPicker, resetPickerMemoryForTests, type ComposerModelPickerProps } from './ComposerModelPicker';
import { fetchModelPickerData, saveModelPickerPreferences } from '../../services/api/modelPicker';
import type { PickerGroup } from './useModelPickerCatalogs';

vi.mock('../../services/api/modelPicker', () => ({ fetchModelPickerData: vi.fn(), saveModelPickerPreferences: vi.fn() }));
const more = vi.hoisted(() => ({ groups: [] as PickerGroup[], fixed: false }));
vi.mock('./useModelPickerCatalogs', () => ({ useModelPickerCatalogs: (p: ComposerModelPickerProps) => ({
  scope: { base: '/api', key: 'local' }, ownerScope: 'local', groups: more.fixed ? more.groups : [{ id: 'codex', runtime: p.resolvedBinding.runtime,
    provider: p.resolvedBinding.provider, label: 'Codex', models: p.providerModels,
    capabilities: p.catalogCapabilities ?? p.agentStatus?.capabilities ?? null,
    providerInfo: p.providers?.[0], loading: p.modelsLoading, error: p.modelsError, waiting: p.modelsWaiting, retry: p.onRetryModels }, ...more.groups],
}) }));
const caps = { modes: true, permissions: true, models: true, providerModels: false, reasoning: true,
  supportedReasoningLevels: ['low', 'medium', 'high', 'xhigh'] as const,
  apiKeys: false, nativeResume: false, warmSessions: true, saveContext: true, spawnBranches: true };
const props = (): ComposerModelPickerProps => ({
  connectionId: undefined,
  anchor: { x: 100, y: 650, anchorBottom: 610 },
  agentStatus: { runtime: 'codex', label: 'Codex', model: 'fast', reasoning: 'medium', hasRequiredKey: true,
    availableRuntimes: [{ id: 'codex', label: 'Codex', available: true }], capabilities: { ...caps, supportedReasoningLevels: [...caps.supportedReasoningLevels] } },
  resolvedBinding: { runtime: 'codex', model: 'fast', reasoning: 'medium', provider: undefined, source: 'global' },
  catalogCapabilities: null, providerModels: [{ id: 'fast', label: 'Fast' }, { id: 'deep', label: 'Deep' }],
  modelsLoading: false, modelsError: null, onSwitchRuntime: vi.fn(), onSaveModel: vi.fn(),
  onSaveReasoning: vi.fn(), onRetryModels: vi.fn(), onClose: vi.fn(),
});
const model = (name: string) => screen.getAllByRole('menuitemradio', { name }).at(-1)!;
const search = () => screen.getByRole('searchbox', { name: 'Search models' });
/** The rail tab whose models are shown. */
const lit = () => screen.queryAllByRole('button', { pressed: true }).find(b => b.classList.contains('composer-picker-rail-button'))?.getAttribute('aria-label');
const slider = () => screen.getByRole<HTMLInputElement>('slider', { name: 'Thinking effort' });
const setEffort = (index: number) => fireEvent.change(slider(), { target: { value: String(index) } });
const inUse = () => screen.getByRole('group', { name: 'Model in use' }).querySelector('.composer-picker-name')?.textContent;
const id = (model: string) => ({ runtime: 'codex', model });
class TestPointerEvent extends MouseEvent {
  pointerType: string;
  constructor(type: string, init: PointerEventInit = {}) { super(type, init); this.pointerType = init.pointerType ?? ''; }
}
let preferences: ModelPickerPreferences;
beforeEach(() => {
  resetPickerMemoryForTests();
  more.groups = []; more.fixed = false;
  preferences = emptyModelPickerPreferences();
  vi.stubGlobal('innerWidth', 1024);
  vi.stubGlobal('PointerEvent', TestPointerEvent);
  vi.mocked(fetchModelPickerData).mockImplementation(async () => ({ preferences, usage: [] }));
  vi.mocked(saveModelPickerPreferences).mockImplementation(async (_base, patch) => {
    preferences = { ...preferences, ...patch, efforts: patch.effort
      ? { ...preferences.efforts, [modelPickerKey(patch.effort.model)]: patch.effort.level } : preferences.efforts };
    return preferences;
  });
});
afterEach(() => { vi.clearAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('ComposerModelPicker commit rules', () => {
  it('a row and an effort save at once and keep the picker open; Enter closes it', async () => {
    const p = props(); render(<ComposerModelPicker {...p} />);
    fireEvent.click(model('Deep'));
    await waitFor(() => expect(p.onSaveModel).toHaveBeenCalledExactlyOnceWith('deep'));
    expect(p.onClose).not.toHaveBeenCalled();
    expect(model('Deep').getAttribute('aria-checked')).toBe('true');
    setEffort(2);
    await waitFor(() => expect(p.onSaveReasoning).toHaveBeenLastCalledWith('high'));
    expect(slider().getAttribute('aria-valuetext')).toBe('High');
    expect(p.onSaveModel).toHaveBeenCalledTimes(1);
    expect(p.onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(slider(), { key: 'Enter' });
    await waitFor(() => expect(p.onClose).toHaveBeenCalledOnce());
  });
  it('picking the chat\'s own model over a queued change keeps its running effort (05A)', async () => {
    const p = { ...props(), resolvedBinding: { runtime: 'codex', model: 'deep', reasoning: 'high', provider: undefined, source: 'node' } as const,
      savedBinding: { runtime: 'codex', model: 'fast', reasoning: 'medium', provider: undefined, source: 'node' } as const };
    render(<ComposerModelPicker {...p} />);
    fireEvent.click(model('Fast'));
    await waitFor(() => expect(p.onSaveModel).toHaveBeenCalledExactlyOnceWith('fast'));
    await waitFor(() => expect(saveModelPickerPreferences).toHaveBeenCalled());
    expect(p.onSaveReasoning).not.toHaveBeenCalled();
    expect(slider().getAttribute('aria-valuetext')).toBe('Medium');
  });
  it('picking the model a default resolves to saves its name; an effort alone does not', async () => {
    const p = props(); p.resolvedBinding = { ...p.resolvedBinding, model: undefined };
    render(<ComposerModelPicker {...p} />);
    expect(model('Fast').getAttribute('aria-checked')).toBe('true');
    setEffort(2);
    await waitFor(() => expect(p.onSaveReasoning).toHaveBeenCalledExactlyOnceWith('high'));
    expect(p.onSaveModel).not.toHaveBeenCalled();
    fireEvent.click(model('Fast'));
    await waitFor(() => expect(p.onSaveModel).toHaveBeenCalledExactlyOnceWith('fast'));
  });
  it('from the search field Enter applies the highlighted model, arrows its effort, and Enter again closes', async () => {
    const p = props(); render(<ComposerModelPicker {...p} />);
    fireEvent.keyDown(search(), { key: 'ArrowDown' });
    fireEvent.keyDown(search(), { key: 'Enter' });
    await waitFor(() => expect(p.onSaveModel).toHaveBeenCalledWith('deep'));
    expect(p.onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(search(), { key: 'ArrowRight' });
    fireEvent.keyDown(search(), { key: 'Enter' });
    await waitFor(() => expect(p.onClose).toHaveBeenCalledOnce());
    expect(p.onSaveReasoning).toHaveBeenLastCalledWith('high');
    expect(p.onSaveModel).toHaveBeenCalledTimes(1);
  });
  it('maps Max to Extra high when a new model has fewer levels, and remembers a later choice', async () => {
    const p = props(); p.resolvedBinding.reasoning = 'max';
    p.providerModels = [{ id: 'fast', label: 'Fast', supportedReasoningLevels: ['low', 'high', 'max'] },
      { id: 'deep', label: 'Deep', supportedReasoningLevels: ['low', 'medium', 'xhigh'] }];
    render(<ComposerModelPicker {...p} />);
    fireEvent.click(model('Deep'));
    await waitFor(() => expect(p.onSaveReasoning).toHaveBeenCalledWith('xhigh'));
    expect(slider().getAttribute('aria-valuetext')).toBe('Extra high');
    fireEvent.click(model('Fast'));
    await waitFor(() => expect(p.onSaveModel).toHaveBeenLastCalledWith('fast'));
    fireEvent.click(model('Deep'));
    await waitFor(() => expect(p.onSaveReasoning).toHaveBeenLastCalledWith('xhigh'));
  });
  it('keeps a failed selection open and reports the failure', async () => {
    const p = props(); vi.mocked(p.onSaveModel).mockRejectedValueOnce(new Error('Refused'));
    render(<ComposerModelPicker {...p} />); fireEvent.click(model('Deep'));
    expect((await screen.findByRole('alert')).textContent).toContain('Refused');
    expect(p.onClose).not.toHaveBeenCalled();
    expect(model('Fast').getAttribute('aria-checked')).toBe('true');
  });
  it('serializes a rapid model selection and effort commit', async () => {
    let release!: () => void;
    const p = props(); vi.mocked(p.onSaveModel).mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    render(<ComposerModelPicker {...p} />); fireEvent.click(model('Deep'));
    await waitFor(() => expect(p.onSaveModel).toHaveBeenCalledOnce());
    // The footer is already the clicked model's, so this effort is for it.
    expect(inUse()).toBe('Deep');
    setEffort(2);
    fireEvent.keyDown(search(), { key: 'Enter' });
    await act(async () => {});
    expect(p.onSaveReasoning).not.toHaveBeenCalled(); expect(p.onClose).not.toHaveBeenCalled();
    await act(async () => release());
    await waitFor(() => expect(p.onClose).toHaveBeenCalledOnce());
    expect(p.onSaveModel).toHaveBeenCalledTimes(1);
    expect(p.onSaveReasoning).toHaveBeenLastCalledWith('high');
  });
  it('a refused model drops the effort picked for it, and Enter does not close over the reason', async () => {
    let refuse!: (error: Error) => void;
    const p = props(); vi.mocked(p.onSaveModel).mockImplementationOnce(() => new Promise<void>((_, reject) => { refuse = reject; }));
    render(<ComposerModelPicker {...p} />); fireEvent.click(model('Deep'));
    await waitFor(() => expect(p.onSaveModel).toHaveBeenCalledOnce());
    setEffort(3); fireEvent.keyDown(search(), { key: 'Enter' });
    await act(async () => refuse(new Error('Refused')));
    expect((await screen.findByRole('alert')).textContent).toBe('Refused');
    await waitFor(() => expect(inUse()).toBe('Fast'));
    expect(slider().getAttribute('aria-valuetext')).toBe('Medium');
    expect(p.onSaveReasoning).not.toHaveBeenCalled(); expect(p.onSaveModel).toHaveBeenCalledOnce(); expect(p.onClose).not.toHaveBeenCalled();
  });
  it('held arrow keys send the first level and the last, not every one between', async () => {
    let release!: () => void;
    const p = props(); p.resolvedBinding.reasoning = 'low';
    vi.mocked(p.onSaveReasoning).mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    render(<ComposerModelPicker {...p} />);
    fireEvent.keyDown(search(), { key: 'ArrowRight' });
    await waitFor(() => expect(p.onSaveReasoning).toHaveBeenCalledOnce());
    fireEvent.keyDown(search(), { key: 'ArrowRight' }); fireEvent.keyDown(search(), { key: 'ArrowRight' }); fireEvent.keyDown(search(), { key: 'ArrowRight' });
    expect(slider().getAttribute('aria-valuetext')).toBe('Extra high');
    await act(async () => release());
    await waitFor(() => expect(vi.mocked(p.onSaveReasoning).mock.calls).toEqual([['medium'], ['xhigh']]));
  });
  it('a failed effort goes back to the saved one', async () => {
    const p = props(); vi.mocked(p.onSaveReasoning).mockRejectedValueOnce(new Error('Refused'));
    render(<ComposerModelPicker {...p} />); setEffort(3);
    expect((await screen.findByRole('alert')).textContent).toBe('Refused');
    expect(slider().getAttribute('aria-valuetext')).toBe('Medium');
  });
  it('an effort is remembered for its model even when the picker closes before its save returns', async () => {
    let release!: () => void;
    const p = props(); vi.mocked(p.onSaveReasoning).mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    const view = render(<ComposerModelPicker {...p} />); setEffort(3);
    await waitFor(() => expect(p.onSaveReasoning).toHaveBeenCalledOnce());
    view.unmount(); await act(async () => release());
    expect(preferences.efforts[modelPickerKey(id('fast'))]).toBe('xhigh');
  });
  it('shows the effort the next message uses, not an older one remembered for the model', async () => {
    preferences.efforts = { [modelPickerKey(id('fast'))]: 'low' };
    const p = { ...props(), savedBinding: { ...props().resolvedBinding, reasoning: 'medium' } as const };
    p.resolvedBinding = { ...p.resolvedBinding, reasoning: 'high' };
    render(<ComposerModelPicker {...p} />); await act(async () => {});
    expect(slider().getAttribute('aria-valuetext')).toBe('High');
  });
  it('Esc and outside dismiss and restore the composer', async () => {
    const composer = document.createElement('div'); composer.className = 'terminal-composer';
    const field = document.createElement('textarea'), trigger = document.createElement('button');
    composer.append(field, trigger); document.body.append(composer);
    try {
      const p = props(); p.anchor.trigger = trigger;
      const view = render(<ComposerModelPicker {...p} />);
      fireEvent.keyDown(window, { key: 'Escape' }); expect(p.onClose).toHaveBeenCalledOnce(); expect(document.activeElement).toBe(field);
      view.unmount(); vi.mocked(p.onClose).mockClear();
      render(<ComposerModelPicker {...p} />); fireEvent.pointerDown(document.body);
      expect(p.onClose).toHaveBeenCalledOnce(); expect(document.activeElement).toBe(field);
    } finally { composer.remove(); }
  });
  it('does not intercept IME confirmation', () => {
    const p = props(); render(<ComposerModelPicker {...p} />);
    fireEvent.keyDown(search(), { key: 'Enter', isComposing: true }); expect(p.onSaveModel).not.toHaveBeenCalled();
  });
});

describe('favorites and list states', () => {
  it('freezes shortcuts across pinning and rerenders, and Cmd+N applies the favorite and closes (mock 00)', async () => {
    preferences.slots = [id('deep'), id('fast')];
    vi.mocked(fetchModelPickerData).mockImplementation(async () => ({ preferences, usage: [{ ...id('fast'), count: 5 }, { ...id('deep'), count: 2 }] }));
    const p = props(); const view = render(<ComposerModelPicker {...p} />);
    await waitFor(() => expect(screen.getAllByText('⌘1')).toHaveLength(1));
    expect(screen.getAllByText('⌘1')[0].closest('.composer-picker-model')?.textContent).toContain('Deep');
    fireEvent.click(screen.getAllByRole('button', { name: 'Pin Fast' })[0]);
    await waitFor(() => expect(preferences.pins).toEqual([id('fast')]));
    view.rerender(<ComposerModelPicker {...p} />);
    expect(screen.getAllByText('⌘1')[0].closest('.composer-picker-model')?.textContent).toContain('Deep');
    fireEvent.keyDown(search(), { key: '1', metaKey: true });
    await waitFor(() => expect(p.onSaveModel).toHaveBeenCalledWith('deep'));
    await waitFor(() => expect(p.onClose).toHaveBeenCalled());
  });
  it('filters labels, IDs and descriptions; keeps an off-catalog current model checked', async () => {
    const p = props(); p.resolvedBinding.model = 'legacy'; p.providerModels = [{ id: 'deep', label: 'Deep', description: 'Vision' }];
    render(<ComposerModelPicker {...p} />);
    expect(model('legacy').getAttribute('aria-checked')).toBe('true');
    fireEvent.change(search(), { target: { value: 'vision' } }); expect(model('Deep')).toBeTruthy();
    expect(screen.queryByRole('menuitemradio', { name: 'legacy' })).toBeNull();
    fireEvent.change(search(), { target: { value: 'absent' } }); expect(screen.getByText('No matching models')).toBeTruthy();
  });
  it('shows per-group loading skeletons, retry and no-images state', () => {
    const p = props(); p.modelsLoading = true; p.modelsError = 'Unavailable'; p.providerModels = [{ id: 'fast', label: 'Fast', imageInput: false }];
    render(<ComposerModelPicker {...p} />);
    expect(screen.getByText('Loading', { exact: true })).toBeTruthy();
    expect(screen.getByText('Couldn’t load models')).toBeTruthy();
    expect(document.querySelectorAll('.composer-picker-skeletons > span')).toHaveLength(2);
    expect(screen.getByLabelText('No images')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry Codex' })); expect(p.onRetryModels).toHaveBeenCalledOnce();
  });
  it('dims and disables the current provider after it loses its key', () => {
    const p = props(); p.providers = [{ id: 'google', label: 'Google', hasKey: false, keyLabel: 'Key', envVars: [], defaultModel: 'fast', supportsReasoning: true }];
    render(<ComposerModelPicker {...p} />);
    expect(screen.getByText('No API key')).toBeTruthy(); expect((model('Deep') as HTMLButtonElement).disabled).toBe(true);
  });
  it('keeps the running dot on the old model after choosing the next model', async () => {
    const p = props(); render(<ComposerModelPicker {...p} runningModel={id('fast')} />);
    fireEvent.click(model('Deep')); await waitFor(() => expect(p.onSaveModel).toHaveBeenCalledWith('deep'));
    expect(screen.getByLabelText('Replying with this model').closest('.composer-picker-model')?.textContent).toContain('Fast');
    expect(model('Deep').getAttribute('aria-checked')).toBe('true');
  });
  it('pointing at a row does not change what the footer is about', () => {
    render(<ComposerModelPicker {...props()} />);
    const deep = model('Deep').closest('.composer-picker-model')!;
    fireEvent.pointerEnter(deep, { clientX: 100, pointerType: 'mouse' });
    expect(deep.hasAttribute('data-highlighted')).toBe(true);
    expect(inUse()).toBe('Fast');
    fireEvent.pointerLeave(screen.getByRole('menu', { name: 'Models' }), { pointerType: 'mouse' });
    expect(model('Fast').closest('.composer-picker-model')!.hasAttribute('data-highlighted')).toBe(true);
  });
});

describe('phone and extra controls', () => {
  it('a phone gets the summary picker of before 2026-12-21, not the rail', () => {
    vi.stubGlobal('innerWidth', 390); render(<ComposerModelPicker {...props()} />);
    expect(screen.getByRole('button', { name: 'Select model: Fast' })).toBeTruthy();
    expect(screen.getByRole('slider', { name: 'Thinking effort' })).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Model groups' })).toBeNull();
  });
  it('only shows switches for runtime extras, retaining Ultracode unavailable status', async () => {
    const p = props(); const view = render(<ComposerModelPicker {...p} />);
    expect(screen.queryByRole('switch')).toBeNull();
    view.rerender(<ComposerModelPicker {...p} catalogCapabilities={{ ...p.agentStatus!.capabilities, ultracode: true }}
      ultracode={{ enabled: true, available: false }} onSaveUltracode={vi.fn()} />);
    const toggle = screen.getByRole('switch', { name: 'Ultracode' });
    expect(toggle.getAttribute('data-unavailable')).toBe('true'); expect(toggle.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(toggle); await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    expect(document.querySelector('.ui-switch')).toBeTruthy();
  });
  it('saves speed using the shared switch without closing', async () => {
    const p = props(); const onSaveServiceTier = vi.fn(); p.providerModels = [{ id: 'fast', label: 'Fast', serviceTiers: [{ id: 'fast', name: 'Fast mode' }] }];
    render(<ComposerModelPicker {...p} serviceTier={null} onSaveServiceTier={onSaveServiceTier} />);
    fireEvent.click(screen.getByRole('switch', { name: 'Fast mode' }));
    await waitFor(() => expect(onSaveServiceTier).toHaveBeenCalledWith('fast'));
    expect(p.onClose).not.toHaveBeenCalled();
  });
  it('runs at one speed: turning a tier on turns the other off at once, and a refused one turns back', async () => {
    const p = props(); const onSaveServiceTier = vi.fn();
    p.providerModels = [{ id: 'fast', label: 'Fast', serviceTiers: [{ id: 'fast', name: 'Fast mode' }, { id: 'ultrafast', name: 'Ultrafast' }] }];
    render(<ComposerModelPicker {...p} serviceTier="fast" onSaveServiceTier={onSaveServiceTier} />);
    const on = () => screen.getAllByRole('switch', { checked: true }).map(s => s.textContent);
    expect(on()).toEqual(['Fast mode']);
    onSaveServiceTier.mockRejectedValueOnce(new Error('Refused'));
    fireEvent.click(screen.getByRole('switch', { name: 'Ultrafast' }));
    expect(on()).toEqual(['Ultrafast']);
    await screen.findByRole('alert'); expect(on()).toEqual(['Fast mode']);
    fireEvent.click(screen.getByRole('switch', { name: 'Ultrafast' }));
    await waitFor(() => expect(onSaveServiceTier).toHaveBeenLastCalledWith('ultrafast'));
    expect(on()).toEqual(['Ultrafast']);
  });
  it('a model with nothing to choose says so instead of drawing a slider', () => {
    const p = props(); p.providerModels = [{ id: 'fast', label: 'Fast', supportsReasoning: false }];
    render(<ComposerModelPicker {...p} />);
    expect(screen.queryByRole('slider')).toBeNull(); expect(screen.getByText('No effort levels')).toBeTruthy();
  });
});

it('arrows run past the end of Favorites into the runtimes\' own tabs', async () => {
  preferences.slots = [id('fast'), id('deep')];
  vi.mocked(fetchModelPickerData).mockImplementation(async () => ({ preferences, usage: [id('fast'), id('deep')].map(m => ({ ...m, count: 1 })) }));
  const p = props(); p.providerModels = [...p.providerModels, { id: 'third', label: 'Third' }];
  render(<ComposerModelPicker {...p} />);
  await waitFor(() => expect(lit()).toBe('Favorites'));
  await screen.findByText('⌘2');
  fireEvent.keyDown(search(), { key: 'ArrowDown' }); expect(lit()).toBe('Favorites');
  fireEvent.keyDown(search(), { key: 'ArrowDown' }); expect(lit()).toBe('Codex');
  fireEvent.keyDown(search(), { key: 'ArrowDown' }); fireEvent.keyDown(search(), { key: 'ArrowDown' });
  fireEvent.keyDown(search(), { key: 'Enter' });
  await waitFor(() => expect(p.onSaveModel).toHaveBeenCalledWith('third'));
});

it('search Enter selects the visible match and never an invisible previous highlight', async () => {
  const p = props(); render(<ComposerModelPicker {...p} />);
  fireEvent.change(search(), { target: { value: 'Deep' } }); fireEvent.keyDown(search(), { key: 'Enter' });
  await waitFor(() => expect(p.onSaveModel).toHaveBeenCalledExactlyOnceWith('deep'));
  fireEvent.change(search(), { target: { value: 'nothing matches' } }); fireEvent.keyDown(search(), { key: 'Enter' });
  await act(async () => {}); expect(p.onSaveModel).toHaveBeenCalledTimes(1);
});

it('waits for stored pins before enabling pin writes', async () => {
  let resolve!: (value: Awaited<ReturnType<typeof fetchModelPickerData>>) => void;
  vi.mocked(fetchModelPickerData).mockReturnValueOnce(new Promise(done => { resolve = done; }));
  render(<ComposerModelPicker {...props()} />);
  const pin = screen.getByRole<HTMLButtonElement>('button', { name: 'Pin Deep' });
  expect(pin.disabled).toBe(true);
  await act(async () => resolve({ preferences: { ...emptyModelPickerPreferences(), pins: [id('fast')] }, usage: [] }));
  fireEvent.click(screen.getByRole('button', { name: 'Codex' }));
  fireEvent.click(screen.getByRole('button', { name: 'Pin Deep' }));
  await waitFor(() => expect(preferences.pins.map(m => m.model)).toEqual(['fast', 'deep']));
});

it('a model already saved remains checked if saving its effort then fails', async () => {
  const p = props(); p.onSaveReasoning = vi.fn().mockRejectedValueOnce(new Error('Effort refused'));
  const view = render(<ComposerModelPicker {...p} />);
  p.onSaveModel = vi.fn(() => { p.resolvedBinding = { ...p.resolvedBinding, model: 'deep' }; view.rerender(<ComposerModelPicker {...p} />); });
  view.rerender(<ComposerModelPicker {...p} />);
  fireEvent.click(model('Deep'));
  expect((await screen.findByRole('alert')).textContent).toBe('Effort refused');
  expect(model('Deep').getAttribute('aria-checked')).toBe('true');
  expect(p.onClose).not.toHaveBeenCalled();
});

it('lists a whole provider, with a current model its catalog no longer has', () => {
  const p = props(); p.resolvedBinding = { ...p.resolvedBinding, runtime: 'pi', provider: 'openrouter', model: 'missing' };
  p.providerModels = Array.from({ length: 8 }, (_, i) => ({ id: `model-${i}`, label: `Model ${i}` }));
  render(<ComposerModelPicker {...p} />);
  expect(screen.getByRole('menu', { name: 'Models' }).querySelectorAll('[role="menuitemradio"]')).toHaveLength(9);
  expect(model('missing').getAttribute('aria-checked')).toBe('true');
});

it('draws a long provider in steps, and as far as the arrows go', () => {
  const p = props(); p.providerModels = Array.from({ length: 300 }, (_, i) => ({ id: i ? `model-${i}` : 'fast', label: `Model ${i}` }));
  render(<ComposerModelPicker {...p} />);
  const drawn = () => screen.getByRole('menu', { name: 'Models' }).querySelectorAll('.composer-picker-model').length;
  expect(drawn()).toBe(60);
  fireEvent.keyDown(search(), { key: 'ArrowUp' });
  expect(search().getAttribute('aria-activedescendant')).toBe(model('Model 299').id);
  fireEvent.change(search(), { target: { value: 'model 1' } }); expect(drawn()).toBe(60);
  fireEvent.scroll(screen.getByRole('menu', { name: 'Models' }), { target: { scrollTop: 1 } }); expect(drawn()).toBe(111);
});

it('typing keeps the first hit highlighted when a row lands under a resting pointer', () => {
  render(<ComposerModelPicker {...props()} />);
  const rowOf = (name: string) => model(name).closest('.composer-picker-model')!;
  fireEvent.pointerMove(rowOf('Fast'), { clientX: 50, clientY: 90, pointerType: 'mouse' });
  fireEvent.keyDown(search(), { key: 'a' }); fireEvent.change(search(), { target: { value: 'codex' } });
  fireEvent.pointerEnter(rowOf('Deep'), { clientX: 50, clientY: 90, pointerType: 'mouse' });
  expect(rowOf('Fast').hasAttribute('data-highlighted')).toBe(true);
  fireEvent.pointerMove(rowOf('Deep'), { clientX: 50, clientY: 95, pointerType: 'mouse' });
  fireEvent.pointerEnter(rowOf('Deep'), { clientX: 49, clientY: 96, pointerType: 'mouse' });
  expect(rowOf('Deep').hasAttribute('data-highlighted')).toBe(true);
});

it('announces the highlighted model while keyboard focus stays in search', () => {
  render(<ComposerModelPicker {...props()} />);
  fireEvent.keyDown(search(), { key: 'ArrowDown' });
  expect(document.activeElement).toBe(search());
  expect(search().getAttribute('aria-activedescendant')).toBe(model('Deep').id);
});

describe('the rail', () => {
  const claude = (over: Partial<PickerGroup> = {}): PickerGroup => ({ id: 'claude', runtime: 'claude', label: 'Claude', models: [{ id: 'opus', label: 'Opus 5.5' }],
    capabilities: { ...caps, supportedReasoningLevels: ['low', 'max'] }, loading: false, error: null, waiting: false, retry: vi.fn(), ...over } as PickerGroup);

  /** The picker over a binding its saves change, as every composer gives it. */
  function Bound({ p }: { p: ComposerModelPickerProps }) {
    const [binding, setBinding] = useState(p.resolvedBinding);
    return <ComposerModelPicker {...p} resolvedBinding={binding}
      onSwitchRuntime={(runtime) => { p.onSwitchRuntime(runtime); setBinding(b => ({ ...b, runtime, model: undefined })); }}
      onSaveModel={(id) => { p.onSaveModel(id); setBinding(b => ({ ...b, model: id })); }}
      onSaveReasoning={(reasoning) => { p.onSaveReasoning(reasoning); setBinding(b => ({ ...b, reasoning })); }} />;
  }
  const rail = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
  // The mocked catalogs' first group follows the binding's runtime; these keep both runtimes in place.
  const both = () => { more.fixed = true; more.groups = [claude({ id: 'codex', runtime: 'codex', label: 'Codex', models: props().providerModels, capabilities: { ...caps, supportedReasoningLevels: [...caps.supportedReasoningLevels] } }),
    claude({ models: [{ id: 'opus', label: 'Opus 5.5' }, { id: 'sonnet', label: 'Sonnet 5.6' }] })]; };

  it('one click on a runtime shows only its models and switches to the first, keeping the picker open', async () => {
    both(); const p = props(); render(<Bound p={p} />); await act(async () => {});
    expect(lit()).toBe('Codex'); expect(screen.queryByRole('menuitemradio', { name: 'Opus 5.5' })).toBeNull();
    rail('Claude');
    expect(lit()).toBe('Claude'); expect(screen.queryByRole('menuitemradio', { name: 'Fast' })).toBeNull();
    expect(inUse()).toBe('Opus 5.5'); expect(model('Opus 5.5').getAttribute('aria-checked')).toBe('true');
    expect(model('Opus 5.5').closest('.composer-picker-model')!.hasAttribute('data-highlighted')).toBe(true);
    await waitFor(() => expect(p.onSaveModel).toHaveBeenCalledExactlyOnceWith('opus'));
    expect(p.onSwitchRuntime).toHaveBeenCalledExactlyOnceWith('claude');
    expect(p.onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(search(), { key: 'Enter' });
    await waitFor(() => expect(p.onClose).toHaveBeenCalledOnce());
  });

  it('going back to a runtime brings back the model and effort it had', async () => {
    both(); preferences.efforts = { [modelPickerKey({ runtime: 'claude', model: 'opus' })]: 'low' };
    const p = props(); p.resolvedBinding = { ...p.resolvedBinding, model: 'deep', reasoning: 'high' };
    render(<Bound p={p} />); await act(async () => {});
    rail('Claude');
    await waitFor(() => expect(p.onSaveReasoning).toHaveBeenLastCalledWith('low'));
    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
    rail('Codex');
    await waitFor(() => expect(p.onSaveModel).toHaveBeenLastCalledWith('deep'));
    await waitFor(() => expect(p.onSaveReasoning).toHaveBeenLastCalledWith('high'));
    expect(inUse()).toBe('Deep');
  });

  it('Favorites and the runtime in use only show their lists', async () => {
    both(); preferences.pins = [{ runtime: 'claude', model: 'opus' }];
    const p = props(); render(<Bound p={p} />); await act(async () => {});
    rail('Favorites'); await act(async () => {});
    expect(model('Opus 5.5').getAttribute('aria-checked')).toBe('false');
    rail('Codex'); await act(async () => {});
    expect(lit()).toBe('Codex');
    expect(p.onSwitchRuntime).not.toHaveBeenCalled(); expect(p.onSaveModel).not.toHaveBeenCalled();
  });

  it('a runtime still loading is switched to when its models arrive, unless another tab or a search was opened', async () => {
    const arrive = async (leave?: () => void) => {
      both(); const loaded = more.groups[1]; more.groups = [more.groups[0], { ...loaded, models: [], loading: true }];
      const p = props(); const view = render(<Bound p={p} />); await act(async () => {});
      rail('Claude'); leave?.();
      expect(p.onSwitchRuntime).not.toHaveBeenCalled();
      more.groups = [more.groups[0], loaded];
      view.rerender(<Bound p={p} />); await act(async () => {});
      fireEvent.change(search(), { target: { value: '' } }); await act(async () => {});
      view.unmount();
      return p;
    };
    expect((await arrive()).onSaveModel).toHaveBeenCalledExactlyOnceWith('opus');
    expect((await arrive(() => rail('Favorites'))).onSwitchRuntime).not.toHaveBeenCalled();
    expect((await arrive(() => fireEvent.change(search(), { target: { value: 'deep' } }))).onSwitchRuntime).not.toHaveBeenCalled();
  });

  it('quick clicks down the rail send the first runtime and the last, not the ones between', async () => {
    both(); more.groups.push(claude({ id: 'kiro', runtime: 'kiro', label: 'Kiro', models: [{ id: 'auto', label: 'Auto' }] }), claude({ id: 'crew', runtime: 'crew', label: 'Crew', models: [{ id: 'team', label: 'Team' }] }));
    let release!: () => void;
    const p = props(); p.onSwitchRuntime = vi.fn(() => new Promise<void>(done => { release = done; }));
    render(<ComposerModelPicker {...p} />); await act(async () => {});
    rail('Claude'); await act(async () => {});
    rail('Kiro'); rail('Crew');
    expect(inUse()).toBe('Team');
    await act(async () => release());
    await waitFor(() => expect(p.onSwitchRuntime).toHaveBeenLastCalledWith('crew'));
    await act(async () => release());
    expect(p.onSwitchRuntime).toHaveBeenCalledTimes(2);
    expect(p.onSaveModel).toHaveBeenLastCalledWith('team');
  });

  it('opens on Favorites when the model in use is one, at once from the second opening on', async () => {
    preferences.pins = [id('fast')];
    const first = render(<ComposerModelPicker {...props()} />);
    expect(lit()).toBe('Codex');
    await waitFor(() => expect(lit()).toBe('Favorites'));
    first.unmount();
    vi.mocked(fetchModelPickerData).mockReturnValue(new Promise(() => {}));
    render(<ComposerModelPicker {...props()} />);
    expect(lit()).toBe('Favorites'); expect(model('Fast').getAttribute('aria-checked')).toBe('true');
  });

  it('reopens with a model pinned the last time, before the favorites are read again', async () => {
    preferences.pins = [id('fast')];
    const first = render(<ComposerModelPicker {...props()} />);
    await waitFor(() => expect(lit()).toBe('Favorites'));
    fireEvent.click(screen.getByRole('button', { name: 'Codex' }));
    fireEvent.click(screen.getByRole('button', { name: 'Pin Deep' }));
    await screen.findByRole('button', { name: 'Unpin Deep' });
    first.unmount();
    vi.mocked(fetchModelPickerData).mockReturnValue(new Promise(() => {}));
    render(<ComposerModelPicker {...props()} />);
    expect(model('Deep').closest('.composer-picker-model')?.textContent).toContain('⌘2');
  });

  it('stays on the runtime a row was aimed at while the favorites were on their way', async () => {
    let resolve!: (value: Awaited<ReturnType<typeof fetchModelPickerData>>) => void;
    vi.mocked(fetchModelPickerData).mockReturnValueOnce(new Promise(done => { resolve = done; }));
    render(<ComposerModelPicker {...props()} />);
    fireEvent.keyDown(search(), { key: 'ArrowDown' });
    await act(async () => resolve({ preferences: { ...emptyModelPickerPreferences(), pins: [id('fast')] }, usage: [] }));
    expect(lit()).toBe('Codex');
  });

  it('search finds models of every runtime, whichever tab is open', async () => {
    more.groups = [claude()]; const p = props(); render(<ComposerModelPicker {...p} />); await act(async () => {});
    fireEvent.change(search(), { target: { value: 'opus' } });
    expect(lit()).toBeUndefined();
    fireEvent.keyDown(search(), { key: 'Enter' });
    await waitFor(() => expect(p.onSwitchRuntime).toHaveBeenCalledWith('claude'));
    await waitFor(() => expect(p.onSaveModel).toHaveBeenCalledWith('opus'));
  });

  it('the footer follows a model changed elsewhere while the picker is open', async () => {
    const p = props(); const view = render(<ComposerModelPicker {...p} />); await act(async () => {});
    view.rerender(<ComposerModelPicker {...p} resolvedBinding={{ ...p.resolvedBinding, model: 'deep' }} />);
    expect(inUse()).toBe('Deep');
  });

  it('names every group; Pi\'s providers drop the suffix their line gives them', async () => {
    more.groups = [['cerebras', 'Cerebras'], ['google', 'Google']].map(([provider, label]) => claude({ id: `pi:${provider}`, runtime: 'pi', provider, label: `${label} · Pi`,
      providerInfo: { id: provider, label, hasKey: true, keyLabel: '', envVars: [], defaultModel: '', supportsReasoning: true } }));
    render(<ComposerModelPicker {...props()} />); await act(async () => {});
    const shown = (name: string) => screen.getByRole('button', { name }).querySelector('.composer-picker-name')?.textContent;
    expect(shown('Codex')).toBe('Codex'); expect(shown('Google · Pi')).toBe('Google');
    // A maker without a drawn mark shows its initial.
    expect(screen.getByRole('button', { name: 'Cerebras · Pi' }).textContent).toBe('CCerebras');
  });
});
