import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PREFS } from '../../../../state/prefs';
import { ModelPane } from './ModelPane';

const setPref = vi.fn();
const setPermissionSettings = vi.fn();
const refreshAgentStatus = vi.fn();
const saveAgentOptions = vi.hoisted(() => vi.fn());
const listAgentModels = vi.hoisted(() => vi.fn());
const saveWebSearchKey = vi.hoisted(() => vi.fn());
const clearWebSearchKey = vi.hoisted(() => vi.fn());
const saveProviderKey = vi.hoisted(() => vi.fn());
const saveCustomPiEndpoint = vi.hoisted(() => vi.fn());
const clearProviderKey = vi.hoisted(() => vi.fn());
const verifyProviderKey = vi.hoisted(() => vi.fn());
const confirmDialog = vi.hoisted(() => vi.fn());
const warmRuntimeCatalog = vi.hoisted(() => vi.fn());
const peekRuntimeCatalog = vi.hoisted(() => vi.fn());
let agentStatus: any = null;
let prefsOverride: Partial<typeof DEFAULT_PREFS> = {};

vi.mock('../../../../state/chatStore', () => ({
  useChatStore: () => ({ agentStatus, refreshAgentStatus }),
}));

vi.mock('../../../../services/api', () => ({
  saveAgentOptions,
  listAgentModels,
  saveWebSearchKey,
  clearWebSearchKey,
  saveProviderKey,
  saveCustomPiEndpoint,
  clearProviderKey,
  verifyProviderKey,
  warmRuntimeCatalog,
}));

vi.mock('../../../../services/api/agentRuntime', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../services/api/agentRuntime')>(),
  peekRuntimeCatalog,
}));

vi.mock('../../../ui/ConfirmDialog', () => ({ confirmDialog }));

vi.mock('../../../../state/prefs', async () => {
  const actual = await vi.importActual<typeof import('../../../../state/prefs')>('../../../../state/prefs');
  return {
    ...actual,
    usePrefs: () => ({ prefs: { ...actual.DEFAULT_PREFS, ...prefsOverride }, setPref, setPermissionSettings }),
  };
});

function keyProvider(overrides: Record<string, unknown> = {}) {
  return { id: 'google', label: 'Google AI', keyLabel: 'Gemini API key', envVars: [], defaultModel: 'gemini-4-argon',
    keyUrl: 'https://aistudio.google.com/apikey', supportsReasoning: true, hasKey: true, ...overrides };
}

function keyStatus(provider = keyProvider()) {
  return { runtime: 'pi', label: 'Pi', provider: provider.id, model: 'gemini-4-argon', providers: [provider], hasRequiredKey: true,
    availableRuntimes: [], capabilities: { apiKeys: true } };
}

describe('ModelPane Kiro sidecar title setting', () => {
  beforeEach(() => {
    setPref.mockClear();
    setPermissionSettings.mockReset().mockResolvedValue(undefined);
    refreshAgentStatus.mockClear();
    saveAgentOptions.mockReset().mockResolvedValue({ ok: true });
    saveWebSearchKey.mockReset().mockResolvedValue({ ok: true });
    clearWebSearchKey.mockReset().mockResolvedValue({ ok: true });
    saveProviderKey.mockReset().mockResolvedValue({ ok: true });
    clearProviderKey.mockReset().mockResolvedValue({ ok: true });
    verifyProviderKey.mockReset().mockResolvedValue({ ok: true, model: 'gemini-4-argon', latencyMs: 142 });
    confirmDialog.mockReset().mockResolvedValue(true);
    warmRuntimeCatalog.mockReset().mockResolvedValue(undefined);
    peekRuntimeCatalog.mockReset();
    // A pane that lists Claude shows Claude subagent defaults, which loads Claude's catalog.
    listAgentModels.mockReset().mockResolvedValue({ models: [], sanitizedModel: null });
    agentStatus = null;
    prefsOverride = {};
  });

  function nativeResumeStatus(runtime = 'codex') {
    return { runtime, label: runtime === 'codex' ? 'Codex' : 'Claude',
      capabilities: { nativeResume: true }, availableRuntimes: [], hasRequiredKey: true,
      capabilityDescriptor: { sessionFork: { availability: 'native' } },
      nativeResumeByRuntime: { codex: true, claude: false },
      nativeForkByRuntime: { codex: true, claude: false } };
  }

  // Model, provider and effort ids belong to the runtime Settings shows; the
  // backend rejects a save if its active runtime has changed since.
  it('shows Workflows only for the selected runtime and preserves its saved preference', async () => {
    agentStatus = { runtime: 'claude', label: 'Claude', capabilities: {}, hasRequiredKey: true,
      availableRuntimes: [{ id: 'kiro', label: 'Kiro', available: true }, { id: 'claude', label: 'Claude', available: true }],
      workflowRuntimes: ['kiro'], workflowsByRuntime: { kiro: true } };
    const view = render(<ModelPane activeProjectId={null} />);
    expect(screen.queryByRole('switch', { name: /Workflows/ })).toBeNull();
    agentStatus = { ...agentStatus, runtime: 'kiro', label: 'Kiro' };
    view.rerender(<ModelPane activeProjectId={null} />);
    const workflows = screen.getByRole('switch', { name: 'Workflows for Kiro' });
    expect(workflows.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(workflows);
    await waitFor(() => expect(saveAgentOptions).toHaveBeenCalledExactlyOnceWith({ workflowsByRuntime: { kiro: false } }));
    agentStatus = { ...agentStatus, runtime: 'codex', label: 'Codex' };
    view.rerender(<ModelPane activeProjectId={null} />);
    expect(screen.queryByRole('switch', { name: /Workflows/ })).toBeNull();
  });

  it('hides unavailable choices and allows recovery when only one other runtime is available', async () => {
    agentStatus = { runtime: 'claude', label: 'Claude', capabilities: {}, hasRequiredKey: true,
      availableRuntimes: [{ id: 'crew', label: 'Kiro Crew', available: false }, { id: 'kiro', label: 'Kiro', available: true }] };
    render(<ModelPane activeProjectId={null} />);
    const picker = screen.getByRole('combobox', { name: 'Runtime' });
    expect(within(picker).queryByRole('option', { name: /Kiro Crew/ })).toBeNull();
    expect((picker as HTMLSelectElement).value).toBe('');
    fireEvent.change(picker, { target: { value: 'kiro' } });
    await waitFor(() => expect(saveAgentOptions).toHaveBeenCalledExactlyOnceWith({ runtime: 'kiro' }));
  });

  it('keeps a runtime pick in the select while it saves, then shows its cached models without loading', async () => {
    let finishSave!: (result: { ok: true }) => void;
    saveAgentOptions.mockImplementationOnce(() => new Promise((resolve) => { finishSave = resolve; }));
    agentStatus = { runtime: 'kiro', label: 'Kiro', provider: 'anthropic', model: 'opus-5.5', hasRequiredKey: true,
      availableRuntimes: [{ id: 'kiro', label: 'Kiro', available: true }, { id: 'codex', label: 'Codex', available: true, defaultProvider: 'openai' }],
      capabilities: { models: true } };
    listAgentModels.mockImplementation(({ runtime }: { runtime: string }) => runtime === 'kiro'
      ? Promise.resolve({ models: [{ id: 'opus-5.5', label: 'Opus 5.5' }], sanitizedModel: null }) : new Promise(() => {}));
    peekRuntimeCatalog.mockImplementation((_base: string, runtime: string, provider?: string) => runtime === 'codex' && provider === 'openai'
      ? { models: [{ id: 'gpt-5.4', label: 'GPT-5.4' }], providers: [], capabilities: { models: true } } : undefined);
    const view = render(<ModelPane activeProjectId={null} />);
    // Warmed under the provider status will name once Codex is the default.
    await waitFor(() => expect(warmRuntimeCatalog).toHaveBeenCalledWith('codex', 'openai', { connectionId: 'local' }));
    const picker = screen.getByRole('combobox', { name: 'Runtime' }) as HTMLSelectElement;
    fireEvent.change(picker, { target: { value: 'codex' } });
    expect(picker.value).toBe('codex');
    await act(async () => finishSave({ ok: true }));
    expect(picker.value).toBe('codex');
    agentStatus = { ...agentStatus, runtime: 'codex', label: 'Codex', provider: 'openai', model: 'gpt-5.4' };
    view.rerender(<ModelPane activeProjectId={null} />);
    expect(picker.value).toBe('codex');
    const model = screen.getByRole('combobox', { name: 'Model' });
    expect(model.textContent).toContain('GPT-5.4');
    expect(model.textContent).not.toContain('Loading');
    await waitFor(() => expect(listAgentModels).toHaveBeenLastCalledWith(expect.objectContaining({ runtime: 'codex', provider: 'openai' })));
  });

  it('selects a custom endpoint before its model is known and disables providers with no chat models', async () => {
    agentStatus = keyStatus();
    agentStatus.providers.push(keyProvider({ id: 'openai-compatible', label: 'OpenAI-compatible', customEndpoint: {}, defaultModel: '' }),
      keyProvider({ id: 'typesafe', label: 'TypeSafe', hasChatModels: false, defaultModel: '' }));
    render(<ModelPane activeProjectId={null} />);
    const picker = screen.getByRole('combobox', { name: 'Provider' });
    expect(within(picker).getByRole('option', { name: /TypeSafe/ })).toHaveProperty('disabled', true);
    fireEvent.change(picker, { target: { value: 'openai-compatible' } });
    expect(saveAgentOptions).toHaveBeenCalledExactlyOnceWith({ provider: 'openai-compatible', expectedRuntime: 'pi' });
    await waitFor(() => expect(picker).toHaveProperty('disabled', false));
  });

  it('saves a hand-entered endpoint and model when the provider has no catalog', async () => {
    agentStatus = keyStatus(keyProvider({ id: 'openai-compatible', label: 'OpenAI-compatible', hasKey: false, customEndpoint: {} }));
    agentStatus.model = '';
    agentStatus.capabilities.models = true;
    saveCustomPiEndpoint.mockResolvedValue({ ok: true });
    render(<ModelPane activeProjectId={null} />);
    await waitFor(() => expect(listAgentModels).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'https://models.example/v1' } });
    fireEvent.change(screen.getByLabelText('Model ID'), { target: { value: 'private/model-7' } });
    const key = screen.getByLabelText('Endpoint API key');
    expect(key).toHaveProperty('type', 'password');
    fireEvent.change(key, { target: { value: 'synthetic-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save endpoint' }));
    await waitFor(() => expect(saveCustomPiEndpoint).toHaveBeenCalledWith({
      baseUrl: 'https://models.example/v1', modelId: 'private/model-7', apiKey: 'synthetic-key',
    }));
    await waitFor(() => expect(key).toHaveProperty('value', ''));
    await waitFor(() => expect(listAgentModels).toHaveBeenCalledTimes(2));
  });

  it('clears the saved endpoint key and asks for a new one when changing the URL', async () => {
    const baseUrl = 'https://configured.example/v1';
    agentStatus = keyStatus(keyProvider({ id: 'openai-compatible', label: 'OpenAI-compatible', customEndpoint: { baseUrl } }));
    agentStatus.model = 'private-model';
    saveCustomPiEndpoint.mockReset().mockResolvedValue({ ok: true });
    render(<ModelPane activeProjectId={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Clear key' }));
    await waitFor(() => expect(saveCustomPiEndpoint).toHaveBeenCalledWith({ baseUrl, modelId: 'private-model', apiKey: null }));
    expect(confirmDialog).toHaveBeenCalledOnce();
    fireEvent.change(screen.getByLabelText('Endpoint API key'), { target: { value: 'replacement' } });
    fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'https://changed.example/v1' } });
    expect(screen.getByLabelText('Endpoint API key')).toHaveProperty('value', '');
    expect(screen.getByRole('button', { name: 'Save endpoint' })).toHaveProperty('disabled', true);
    expect(screen.queryByRole('button', { name: 'Clear key' })).toBeNull();
  });

  it('puts the select back on the saved runtime when a runtime pick fails', async () => {
    saveAgentOptions.mockResolvedValueOnce({ ok: false, error: 'Codex is not installed' });
    agentStatus = { runtime: 'kiro', label: 'Kiro', capabilities: {}, hasRequiredKey: true,
      availableRuntimes: [{ id: 'kiro', label: 'Kiro', available: true }, { id: 'codex', label: 'Codex', available: true }] };
    render(<ModelPane activeProjectId={null} />);
    const picker = screen.getByRole('combobox', { name: 'Runtime' }) as HTMLSelectElement;
    fireEvent.change(picker, { target: { value: 'codex' } });
    expect(picker.value).toBe('codex');
    expect((await screen.findByRole('alert')).textContent).toBe('Codex is not installed');
    expect(picker.value).toBe('kiro');
  });

  it('saves model and effort for the runtime Settings shows', async () => {
    agentStatus = { runtime: 'kiro', label: 'Kiro', model: 'opus-5.5', reasoning: 'low', hasRequiredKey: true,
      availableRuntimes: [], capabilities: { models: true, reasoning: true, supportedReasoningLevels: ['low', 'high'] } };
    listAgentModels.mockResolvedValue({ models: [{ id: 'opus-5.5', label: 'Opus 5.5' }, { id: 'sonnet-5.5', label: 'Sonnet 5.5' }], sanitizedModel: null });
    render(<ModelPane activeProjectId={null} />);
    const model = screen.getByRole('combobox', { name: 'Model' });
    await waitFor(() => expect(model.textContent).toContain('Opus 5.5'));
    fireEvent.click(model);
    // A short catalog is a plain list: no filter field.
    expect(screen.queryByRole('searchbox', { name: 'Filter models' })).toBeNull();
    const list = screen.getByRole('listbox', { name: 'Models' });
    expect(within(list).getByRole('option', { name: /Opus 5\.5/ }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(within(list).getByRole('option', { name: /Sonnet 5\.5/ }));
    await waitFor(() => expect(saveAgentOptions).toHaveBeenCalledExactlyOnceWith({ model: 'sonnet-5.5', expectedRuntime: 'kiro' }));
    expect(screen.queryByRole('listbox', { name: 'Models' })).toBeNull();
    // A few effort levels read side by side, named as the composer names them.
    const effort = screen.getByRole('radiogroup', { name: 'Reasoning effort' });
    expect(within(effort).getAllByRole('radio').map((radio) => radio.getAttribute('value'))).toEqual(['low', 'high']);
    expect((within(effort).getByRole('radio', { name: 'Low' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(effort).getByRole('radio', { name: 'High' }));
    await waitFor(() => expect(saveAgentOptions).toHaveBeenLastCalledWith({ reasoning: 'high', expectedRuntime: 'kiro' }));
  });

  it('lists effort in a select when there are more levels than fit side by side', async () => {
    agentStatus = { runtime: 'codex', label: 'Codex', model: 'gpt', reasoning: 'medium', hasRequiredKey: true, availableRuntimes: [],
      capabilities: { models: true, reasoning: true, supportedReasoningLevels: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] } };
    listAgentModels.mockResolvedValue({ models: [{ id: 'gpt', label: 'GPT' }], sanitizedModel: null });
    render(<ModelPane activeProjectId={null} />);
    expect(screen.queryByRole('radiogroup', { name: 'Reasoning effort' })).toBeNull();
    const effort = screen.getByRole('combobox', { name: 'Reasoning effort' }) as HTMLSelectElement;
    expect(within(effort).getAllByRole('option').map((option) => option.textContent)).toEqual(['Minimal', 'Low', 'Medium', 'High', 'Extra high', 'Max']);
    expect(effort.value).toBe('medium');
    fireEvent.change(effort, { target: { value: 'xhigh' } });
    await waitFor(() => expect(saveAgentOptions).toHaveBeenLastCalledWith({ reasoning: 'xhigh', expectedRuntime: 'codex' }));
  });

  it('filters the Pi catalog inside the model list and picks with the keyboard', async () => {
    agentStatus = { runtime: 'pi', label: 'Pi', provider: 'openrouter', model: 'stealth/ox-alpha', hasRequiredKey: true,
      providers: [keyProvider({ id: 'openrouter', label: 'OpenRouter', requiresUserKey: false })],
      availableRuntimes: [], capabilities: { models: true, providerModels: true } };
    listAgentModels.mockResolvedValue({ sanitizedModel: null, models: [
      { id: 'stealth/ox-alpha', label: 'Ox Alpha' },
      { id: 'anthropic/claude-sonnet-4.6', label: 'Claude Sonnet 4.6' },
      { id: 'google/gemini-3-pro', label: 'Gemini 3 Pro' },
    ] });
    render(<ModelPane activeProjectId={null} />);
    const model = screen.getByRole('combobox', { name: 'Model' });
    await waitFor(() => expect(model.textContent).toContain('Ox Alpha'));
    // One control: the filter lives in the list, not above it.
    expect(screen.queryByRole('searchbox', { name: 'Filter models' })).toBeNull();
    fireEvent.click(model);
    expect(model.getAttribute('aria-expanded')).toBe('true');
    const filter = screen.getByRole('searchbox', { name: 'Filter models' });
    expect(document.activeElement).toBe(filter);
    fireEvent.change(filter, { target: { value: 'gemini' } });
    const list = screen.getByRole('listbox', { name: 'Models' });
    expect(within(list).getAllByRole('option').map((option) => option.textContent)).toEqual([expect.stringContaining('Gemini 3 Pro')]);
    expect(screen.getByRole('status').textContent).toBe('1 of 3 models');
    fireEvent.keyDown(filter, { key: 'Enter' });
    await waitFor(() => expect(saveAgentOptions).toHaveBeenCalledExactlyOnceWith({ model: 'google/gemini-3-pro', expectedRuntime: 'pi' }));
    expect(document.activeElement).toBe(model);

    fireEvent.click(model);
    fireEvent.change(screen.getByRole('searchbox', { name: 'Filter models' }), { target: { value: 'nothing' } });
    expect(screen.getByRole('status').textContent).toBe('No models match “nothing”.');
    fireEvent.keyDown(screen.getByRole('searchbox', { name: 'Filter models' }), { key: 'Escape' });
    expect(screen.queryByRole('listbox', { name: 'Models' })).toBeNull();
    expect(document.activeElement).toBe(model);
    expect(saveAgentOptions).toHaveBeenCalledTimes(1);
  });

  it('shows a saved key as a status beside Verify, Replace and Clear, and asks for a key only when replacing', async () => {
    agentStatus = keyStatus();
    render(<ModelPane activeProjectId={null} />);
    expect(screen.getByText('Key saved')).toBeTruthy();
    expect(screen.queryByLabelText('Google AI API key')).toBeNull();
    expect(screen.getByRole('link', { name: 'Open Google AI key console ↗' }).getAttribute('href')).toBe('https://aistudio.google.com/apikey');

    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(verifyProviderKey).toHaveBeenCalledExactlyOnceWith('google', { key: undefined, model: 'gemini-4-argon' }));
    expect((await screen.findByText(/^Verified Google AI/)).textContent).toBe('Verified Google AI / gemini-4-argon in 142ms.');

    fireEvent.click(screen.getByRole('button', { name: 'Replace…' }));
    const input = screen.getByLabelText('Google AI API key') as HTMLInputElement;
    expect(input.type).toBe('password');
    expect(document.activeElement).toBe(input);
    expect(screen.queryByRole('button', { name: 'Replace…' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Google AI API key')).toBeNull();
    // Replace… takes the field's place, and focus with it.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Replace…' }));

    fireEvent.click(screen.getByRole('button', { name: 'Replace…' }));
    fireEvent.change(screen.getByLabelText('Google AI API key'), { target: { value: 'new-key' } });
    fireEvent.keyDown(screen.getByLabelText('Google AI API key'), { key: 'Enter' });
    await waitFor(() => expect(saveProviderKey).toHaveBeenCalledExactlyOnceWith('google', 'new-key'));
    await waitFor(() => expect(screen.queryByLabelText('Google AI API key')).toBeNull());
    expect(refreshAgentStatus).toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Replace…' }));

    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(clearProviderKey).toHaveBeenCalledExactlyOnceWith('google'));
    expect(confirmDialog).toHaveBeenCalledOnce();
  });

  it('asks for the key when none is saved', async () => {
    agentStatus = keyStatus(keyProvider({ hasKey: false }));
    render(<ModelPane activeProjectId={null} />);
    expect(screen.getByText('Key required')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Replace…' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
    const save = screen.getByRole('button', { name: 'Save key' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Google AI API key'), { target: { value: 'first-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(verifyProviderKey).toHaveBeenCalledExactlyOnceWith('google', { key: 'first-key', model: 'gemini-4-argon' }));
    fireEvent.click(save);
    await waitFor(() => expect(saveProviderKey).toHaveBeenCalledExactlyOnceWith('google', 'first-key'));
  });

  it('reports a key save or clear that throws and frees its button', async () => {
    agentStatus = keyStatus(keyProvider({ hasKey: false }));
    saveProviderKey.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const view = render(<ModelPane activeProjectId={null} />);
    fireEvent.change(screen.getByLabelText('Google AI API key'), { target: { value: 'first-key' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Failed to fetch');
    expect((screen.getByRole('button', { name: 'Save key' }) as HTMLButtonElement).disabled).toBe(false);

    agentStatus = keyStatus();
    view.rerender(<ModelPane activeProjectId={null} />);
    refreshAgentStatus.mockClear();
    clearProviderKey.mockRejectedValueOnce(new Error('Remote connection is unavailable'));
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Remote connection is unavailable'));
    expect(refreshAgentStatus).toHaveBeenCalledOnce();
  });

  it('sets the global permission mode in its own row, offering the modes its runtimes support', async () => {
    prefsOverride = { globalPermissions: true, permissionMode: 'yolo' };
    agentStatus = { runtime: 'kiro', label: 'Kiro', capabilities: {}, hasRequiredKey: true,
      availableRuntimes: [{ id: 'kiro', label: 'Kiro', available: true }] };
    const view = render(<ModelPane activeProjectId={null} />);
    const mode = screen.getByRole('combobox', { name: 'Permission mode' }) as HTMLSelectElement;
    // Kiro has no YOLO; a saved YOLO shows (and runs) as Trust.
    expect(mode.value).toBe('trust');
    expect(within(mode).getAllByRole('option').map((option) => option.textContent)).toEqual(['Ask', 'Trust']);
    fireEvent.change(mode, { target: { value: 'ask' } });
    await waitFor(() => expect(setPermissionSettings).toHaveBeenCalledExactlyOnceWith({ global: true, mode: 'ask' }));

    agentStatus = { ...agentStatus, availableRuntimes: [{ id: 'kiro', label: 'Kiro', available: true, approveForMe: true }, { id: 'claude', label: 'Claude', available: true }] };
    view.rerender(<ModelPane activeProjectId={null} />);
    expect(within(screen.getByRole('combobox', { name: 'Permission mode' })).getAllByRole('option').map((option) => option.textContent))
      .toEqual(['Ask', 'Approve for me', 'Trust', 'YOLO']);

    prefsOverride = { globalPermissions: false };
    view.rerender(<ModelPane activeProjectId={null} />);
    // Off, the mode stays below its switch, disabled, keeping its value.
    expect((screen.getByRole('combobox', { name: 'Permission mode' }) as HTMLSelectElement).disabled).toBe(true);
  });

  it('switches provider for the runtime Settings shows', async () => {
    const provider = (id: string) => ({ id, label: id.toUpperCase(), keyLabel: '', envVars: [], defaultModel: `${id}-default`, supportsReasoning: false, hasKey: true });
    agentStatus = { runtime: 'pi', label: 'Pi', provider: 'p1', providers: [provider('p1'), provider('p2')], hasRequiredKey: true,
      availableRuntimes: [], capabilities: { providerModels: true } };
    render(<ModelPane activeProjectId={null} />);
    fireEvent.change(screen.getByDisplayValue(/^P1/), { target: { value: 'p2' } });
    await waitFor(() => expect(saveAgentOptions).toHaveBeenCalledExactlyOnceWith({ provider: 'p2', model: 'p2-default', expectedRuntime: 'pi' }));
  });

  it('keeps the Native Fork preference on failure and supports retry', async () => {
    agentStatus = nativeResumeStatus();
    saveAgentOptions.mockResolvedValueOnce({ ok: false, error: 'Unable to persist fork preference' });
    render(<ModelPane activeProjectId={null} />);
    const fork = screen.getByRole('switch', { name: 'Native Fork for Codex' });
    fireEvent.click(fork);
    expect((await screen.findByRole('alert')).textContent).toContain('Unable to persist fork preference');
    expect(fork.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(fork);
    await waitFor(() => expect(fork.getAttribute('aria-checked')).toBe('false'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says that crossing YOLO restarts Claude chats and stops their workflows, only when Claude is available', () => {
    const status = (runtime: string) => ({
      runtime, label: runtime,
      capabilities: { modes: false, permissions: false, providerModels: false, reasoning: false, apiKeys: false, warmSessions: false, saveContext: false, spawnBranches: false },
      availableRuntimes: [], hasRequiredKey: true,
    });
    prefsOverride = { globalPermissions: true, permissionMode: 'yolo' };
    agentStatus = status('claude');
    const { rerender } = render(<ModelPane activeProjectId={null} />);
    expect(screen.getByText(/restarts it on its next message, which stops any workflow it is running/)).toBeTruthy();
    agentStatus = status('codex');
    rerender(<ModelPane activeProjectId={null} />);
    expect(screen.queryByText(/stops any workflow it is running/)).toBeNull();
  });

  it('renders for the active, available Kiro runtime and enables the preference', () => {
    agentStatus = {
      runtime: 'kiro',
      label: 'Kiro',
      capabilities: {
        modes: false, permissions: false, providerModels: false, reasoning: false,
        apiKeys: false, warmSessions: false, saveContext: false, spawnBranches: false,
      },
      availableRuntimes: [
        { id: 'kiro', label: 'Kiro', available: true },
        { id: 'codex', label: 'Codex', available: true },
      ],
      hasRequiredKey: true,
    };

    render(<ModelPane activeProjectId={null} />);

    const toggle = screen.getByRole('switch', { name: 'Generate Kiro titles in background' });
    expect(toggle.getAttribute('aria-checked')).toBe(String(DEFAULT_PREFS.enableKiroSidecarTitles));

    fireEvent.click(toggle);
    expect(setPref).toHaveBeenCalledExactlyOnceWith('enableKiroSidecarTitles', true);
  });

  it('sets how many follow-ups show, 0 turning them off, and whether a phone opens them', () => {
    agentStatus = { runtime: 'codex', label: 'Codex', capabilities: {}, hasRequiredKey: true, availableRuntimes: [] };
    const { unmount } = render(<ModelPane activeProjectId={null} />);
    const counts = screen.getByRole('radiogroup', { name: 'Follow-up questions' });
    expect((within(counts).getByRole('radio', { name: '3' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(counts).getByRole('radio', { name: '1' }));
    expect(setPref.mock.calls).toEqual([['enableFollowUps', true], ['followUpCount', 1]]);
    setPref.mockClear();
    fireEvent.click(within(counts).getByRole('radio', { name: '0' }));
    expect(setPref.mock.calls).toEqual([['enableFollowUps', false]]);
    setPref.mockClear();
    const phone = screen.getByRole('switch', { name: 'Expand follow-ups on phone' });
    expect(phone.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(phone);
    expect(setPref).toHaveBeenCalledExactlyOnceWith('expandFollowUpsOnPhone', true);
    unmount();

    prefsOverride = { enableFollowUps: false, followUpCount: 2 };
    render(<ModelPane activeProjectId={null} />);
    expect((within(screen.getByRole('radiogroup', { name: 'Follow-up questions' })).getByRole('radio', { name: '0' }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByRole('switch', { name: 'Expand follow-ups on phone' })).toHaveProperty('disabled', true);
  });

  it('offers the Claude prompt cache only while Claude is selected and saves the choice', () => {
    agentStatus = { runtime: 'codex', label: 'Codex', capabilities: {}, hasRequiredKey: true,
      availableRuntimes: [{ id: 'codex', label: 'Codex', available: true }, { id: 'claude', label: 'Claude', available: true }] };
    const view = render(<ModelPane activeProjectId={null} />);

    expect(screen.queryByText('Prompt cache')).toBeNull();
    agentStatus = { ...agentStatus, runtime: 'claude', label: 'Claude' };
    view.rerender(<ModelPane activeProjectId={null} />);
    const cache = screen.getByRole('radiogroup', { name: 'Claude prompt cache' });
    expect(screen.getByText('One-hour cache writes cost more.').className).toBe('settings-row__desc');
    expect(within(cache).getByRole('radio', { name: '1 hour' })).toHaveProperty('checked', true);
    fireEvent.click(within(cache).getByRole('radio', { name: '5 minutes' }));
    expect(setPref).toHaveBeenCalledExactlyOnceWith('claudePromptCacheTtl', '5m');

    agentStatus = { ...agentStatus, runtime: 'codex', label: 'Codex' };
    view.rerender(<ModelPane activeProjectId={null} />);
    expect(screen.queryByRole('radiogroup', { name: 'Claude prompt cache' })).toBeNull();
  });

  // The backend decides availability (desktop backends and Railway report
  // providers; other hosted backends and the kill switch omit them).
  it('shows Web search exactly when the backend reports search providers', () => {
    const base = { runtime: 'kiro', label: 'Kiro', capabilities: {}, availableRuntimes: [], hasRequiredKey: true };
    agentStatus = base;
    const view = render(<ModelPane activeProjectId={null} />);
    expect(screen.queryByText('Web search')).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Web search provider' })).toBeNull();

    agentStatus = { ...base, webSearchProvider: null, webSearchProviders: [
      { id: 'jina', label: 'Jina Search', keyLabel: 'Jina API key', keyUrl: 'https://jina.ai/reader/', description: '', hasKey: false },
    ] };
    view.rerender(<ModelPane activeProjectId={null} />);
    expect(screen.getByText('Web search')).toBeTruthy();
    const provider = screen.getByRole('combobox', { name: 'Web search provider' }) as HTMLSelectElement;
    expect(provider.value).toBe('');
    expect(within(provider).getByRole('option', { name: 'Jina Search (key required)' })).toBeTruthy();
    expect(screen.queryByLabelText('Jina Search API key')).toBeNull();
  });

  it('configures the selected web-search provider without exposing its saved key', async () => {
    agentStatus = {
      runtime: 'pi',
      label: 'Pi',
      capabilities: {
        modes: false, permissions: false, providerModels: false, reasoning: false,
        apiKeys: false, warmSessions: false, saveContext: false, spawnBranches: false,
      },
      availableRuntimes: [],
      hasRequiredKey: true,
      webSearchProvider: 'jina',
      webSearchProviders: [
        {
          id: 'jina', label: 'Jina Search', keyLabel: 'Jina API key',
          keyUrl: 'https://jina.ai/reader/', description: 'LLM-ready web results.', hasKey: false,
        },
        {
          id: 'tavily', label: 'Tavily', keyLabel: 'Tavily API key',
          keyUrl: 'https://app.tavily.com/home', description: 'Agent-focused results.', hasKey: true,
        },
      ],
    };

    render(<ModelPane activeProjectId={null} />);

    const provider = screen.getByRole('combobox', { name: 'Web search provider' });
    expect((provider as HTMLSelectElement).value).toBe('jina');
    expect(screen.getByText('Key required')).toBeTruthy();

    fireEvent.change(provider, { target: { value: 'tavily' } });
    await waitFor(() => expect(saveAgentOptions).toHaveBeenCalledWith({ webSearchProvider: 'tavily' }));

    fireEvent.change(screen.getByLabelText('Jina Search API key'), {
      target: { value: 'jina-test-key' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save key' }));
    await waitFor(() => expect(saveWebSearchKey).toHaveBeenCalledWith('jina', 'jina-test-key'));
    expect(refreshAgentStatus).toHaveBeenCalled();
  });

  it('saves a web-search key on Enter, from the shared key field', async () => {
    agentStatus = { runtime: 'kiro', label: 'Kiro', capabilities: {}, availableRuntimes: [], hasRequiredKey: true,
      webSearchProvider: 'jina', webSearchProviders: [
        { id: 'jina', label: 'Jina Search', keyLabel: 'Jina API key', keyUrl: 'https://jina.ai/reader/', description: '', hasKey: false },
      ] };
    render(<ModelPane activeProjectId={null} />);
    const field = screen.getByLabelText('Jina Search API key');
    expect(field.className).toBe('ui-input');
    expect(field.getAttribute('style')).toBeNull();
    expect(screen.getByRole('button', { name: 'Save key' }).className).toContain('ui-btn');
    fireEvent.change(field, { target: { value: 'jina-test-key' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(saveWebSearchKey).toHaveBeenCalledWith('jina', 'jina-test-key'));
  });

  it('shows a web-search key clear that throws', async () => {
    agentStatus = { runtime: 'kiro', label: 'Kiro', capabilities: {}, availableRuntimes: [], hasRequiredKey: true,
      webSearchProvider: 'tavily', webSearchProviders: [
        { id: 'tavily', label: 'Tavily', keyLabel: 'Tavily API key', keyUrl: 'https://app.tavily.com/home', description: '', hasKey: true },
      ] };
    clearWebSearchKey.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    render(<ModelPane activeProjectId={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect((await screen.findByText('Failed to fetch')).getAttribute('role')).toBe('alert');
  });
});
