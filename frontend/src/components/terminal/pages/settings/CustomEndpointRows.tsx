import { useId, useState } from 'react';
import { saveCustomPiEndpoint, type AgentProviderInfo } from '../../../../services/api';
import { confirmDialog } from '../../../ui/ConfirmDialog';
import { Button } from '../../../ui/controls';
import { SettingsNote } from './SettingsMotion';
import { SettingsRow } from './SettingsSection';

export function CustomEndpointRows({ provider, model, onChanged }: { provider: AgentProviderInfo; model?: string; onChanged: () => void }) {
  const savedUrl = provider.customEndpoint?.baseUrl ?? '';
  const urlEditable = provider.customEndpoint?.urlEditable !== false;
  const keyFromEnv = provider.customEndpoint?.keyFromEnv === true;
  const [baseUrl, setBaseUrl] = useState(savedUrl);
  const [modelId, setModelId] = useState(model ?? '');
  const [apiKey, setKey] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const id = useId();
  const boundKey = baseUrl.trim().replace(/\/+$/, '') === savedUrl && provider.hasKey;
  const canSave = !!baseUrl.trim() && !!(apiKey.trim() || boundKey);
  const submit = async (clear = false) => {
    if (saving || !canSave) return;
    if (clear && !await confirmDialog({ title: `Clear the saved key for ${savedUrl}?`, message: 'It is deleted from Michi. To use it again, you have to paste it again.', confirmLabel: 'Clear' })) return;
    setSaving(true);
    setError('');
    try {
      const result = await saveCustomPiEndpoint({ baseUrl: baseUrl.trim(), modelId: clear ? model ?? '' : modelId.trim(),
        ...(clear ? { apiKey: null } : apiKey.trim() && { apiKey: apiKey.trim() }) });
      if (!result.ok) { setError(result.error); return; }
      setKey('');
      onChanged();
    } catch (err) { setError(err instanceof Error ? err.message : 'Couldn’t save the endpoint.'); }
    finally { setSaving(false); }
  };
  return <form onSubmit={event => { event.preventDefault(); void submit(); }}>
    <SettingsRow label="Base URL" labelFor={`${id}-url`}
      description={urlEditable ? 'The API root before /chat/completions.' : 'Set by the backend administrator.'}>
      <input id={`${id}-url`} className="ui-input" type="url" inputMode="url" autoComplete="off" spellCheck={false}
        value={baseUrl} readOnly={!urlEditable} disabled={saving} placeholder="https://api.example.com/v1"
        onChange={e => { setBaseUrl(e.target.value); setKey(''); setError(''); }} />
    </SettingsRow>
    <SettingsRow label="Model ID" labelFor={`${id}-model`} description="Enter a model ID, or save the endpoint and pick a listed model under New chats.">
      <input id={`${id}-model`} className="ui-input" autoComplete="off" spellCheck={false} value={modelId} disabled={saving}
        onChange={e => setModelId(e.target.value)} />
    </SettingsRow>
    <SettingsRow label="Endpoint API key" labelFor={keyFromEnv ? undefined : `${id}-key`}
      description={keyFromEnv ? 'Set by OPENAI_COMPATIBLE_API_KEY.' : boundKey ? 'Key saved for this URL.' : 'Enter a key for this URL.'}
      control={<>
        {boundKey && !keyFromEnv && <Button variant="ghost" disabled={saving} onClick={() => void submit(true)}>Clear key</Button>}
        <Button type="submit" variant="primary" disabled={!canSave} busy={saving} busyLabel="Saving…">Save endpoint</Button>
      </>}>
      {!keyFromEnv && <input id={`${id}-key`} className="ui-input" type="password" value={apiKey} disabled={saving}
        autoComplete="off" spellCheck={false} onChange={e => setKey(e.target.value)} />}
      <SettingsNote failed>{error && <p role="alert" className="settings-row__note">{error}</p>}</SettingsNote>
    </SettingsRow>
  </form>;
}
