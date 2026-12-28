import { useSettingsResourceKey } from './useSettingsResourceKey';
import { useBackendScope } from '../../../../hooks/useBackendScope';
import { useCachedRead } from '../../../../state/cachedRead';
import { SettingsNote, useChoiceEntrance, ChoiceRows } from './SettingsMotion';
import { useEffect, useRef, useState } from 'react';
import type { AgentProviderInfo, VerifyProviderKeyResult, BedrockCredentialSource, BedrockConfigInput } from '../../../../services/api';
import { getBedrockConfig, saveBedrockConfig as saveBedrock, clearBedrockConfig, verifyBedrockConfig } from '../../../../services/api';
import { confirmDialog } from '../../../ui/ConfirmDialog';
import { Button } from '../../../ui/controls';
import { SettingsRow, SettingsSection } from './SettingsSection';
import { SettingsErrorRow, SettingsSkeleton } from './SettingsStatus';
import { Radio } from './controls';

const BEDROCK_REGIONS = [
  'us-east-1',
  'us-east-2',
  'us-west-2',
  'eu-west-1',
  'eu-west-2',
  'eu-west-3',
  'eu-central-1',
  'ap-southeast-1',
  'ap-southeast-2',
  'ap-northeast-1',
  'ap-northeast-2',
  'ap-south-1',
  'sa-east-1',
  'ca-central-1',
];

function BedrockForm({
  scope, provider,
  onChanged,
}: {
  scope: string;
  provider: AgentProviderInfo;
  onChanged: () => void;
}) {
  const choice = useChoiceEntrance();
  const configKey = useSettingsResourceKey('bedrock-settings', scope);
  const { data: config, error: loadError, refresh: load } = useCachedRead(configKey, getBedrockConfig);
  const [regionEdit, setRegion] = useState<string | null>(null);
  const [sourceEdit, setCredentialSource] = useState<BedrockCredentialSource | null>(null);
  const region = regionEdit ?? (config?.region || 'us-east-1');
  const credentialSource = sourceEdit ?? (config?.credentialSource && config.credentialSource !== 'env' ? config.credentialSource : 'profile');
  const [profile, setProfile] = useState('');
  const [bearerToken, setBearerToken] = useState('');
  const [accessKeyId, setAccessKeyId] = useState('');
  const [secretAccessKey, setSecretAccessKey] = useState('');
  const [authRefreshCommand, setAuthRefreshCommand] = useState('');
  const [saving, setSaving] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [verifyResult, setVerifyResult] = useState<VerifyProviderKeyResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const feedback = useRef<HTMLParagraphElement>(null);
  useEffect(() => { feedback.current?.scrollIntoView?.({ block: 'nearest' }); }, [error, verifyResult]);

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    setVerifyResult(null);
    const body: BedrockConfigInput = {
      region,
      credentialSource,
      authRefreshCommand: authRefreshCommand.trim() || undefined,
    };
    if (credentialSource === 'profile') body.profile = profile.trim();
    if (credentialSource === 'bearer-token') body.bearerToken = bearerToken.trim();
    if (credentialSource === 'access-keys') {
      body.accessKeyId = accessKeyId.trim();
      body.secretAccessKey = secretAccessKey.trim();
    }
    try {
      const result = await saveBedrock(body);
      if (!result.ok) {
        setError('error' in result ? result.error : 'Failed to save');
        return;
      }
      await load();
      setRegion(edit => edit === regionEdit ? null : edit);
      setCredentialSource(edit => edit === sourceEdit ? null : edit);
      onChanged();
    } catch (err: any) {
      setError(err?.message ?? 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  const handleVerify = async () => {
    setVerifying(true);
    setError(null);
    setVerifyResult(null);
    try {
      const result = await verifyBedrockConfig();
      setVerifyResult(result);
    } catch (err: any) {
      setVerifyResult({ ok: false, error: err?.message ?? 'Verification failed' });
    } finally {
      setVerifying(false);
    }
  };

  const handleClear = async () => {
    if (!(await confirmDialog({
      title: 'Clear all saved Bedrock credentials?',
      message: 'They are deleted from Michi. To use them again, you have to enter them again.',
      confirmLabel: 'Clear',
    }))) return;
    setError(null);
    try {
      const result = await clearBedrockConfig();
      if (!result.ok) {
        setError(result.error);
        return;
      }
    } catch (err: any) {
      setError(err?.message ?? 'Failed to clear');
      return;
    }
    setProfile('');
    setBearerToken('');
    setAccessKeyId('');
    setSecretAccessKey('');
    setAuthRefreshCommand('');
    setVerifyResult(null);
    await load();
    setRegion(null);
    setCredentialSource(null);
    onChanged();
  };

  const envDetected = config?.envDetected ?? false;

  return <SettingsSection title={provider.label}>
    {loadError && !config ? <SettingsErrorRow message="Couldn’t load Bedrock settings." onRetry={() => void load()} /> : !config ? <SettingsSkeleton rows={4} /> : <>
      <SettingsRow label="Region" disabled={envDetected} reason={envDetected ? 'Settings are supplied by the environment.' : undefined}
        control={<select aria-label="Region" className="ui-select settings-row__select" disabled={envDetected}
          value={config.envRegion || region} onChange={(e) => setRegion(e.target.value)}>
          {Array.from(new Set([...BEDROCK_REGIONS, config.envRegion || region])).map((r) => <option key={r}>{r}</option>)}
        </select>} />
      <SettingsRow label="Credentials" disabled={envDetected} status={envDetected ? config.envProfile || 'Environment' : undefined}
        control={!envDetected && <Radio label="Credential source" value={credentialSource} onChange={value => { choice.mark(); setCredentialSource(value); }}
          opts={[{ value: 'profile', label: 'AWS Profile' }, { value: 'bearer-token', label: 'Bearer Token' },
            { value: 'access-keys', label: 'Access Keys' }, { value: 'auto', label: 'Auto (SDK default chain)' }]} />}>
        <ChoiceRows pointer={choice.pointer}>{!envDetected && credentialSource === 'profile' && <input className="ui-input" aria-label="Profile name" placeholder="Profile name (e.g. claude)" value={profile} onChange={(e) => setProfile(e.target.value)} />}</ChoiceRows>
        <ChoiceRows pointer={choice.pointer}>{!envDetected && credentialSource === 'bearer-token' && <input className="ui-input" type="password" aria-label="Bearer token" placeholder="Bearer token" value={bearerToken} onChange={(e) => setBearerToken(e.target.value)} />}</ChoiceRows>
        <ChoiceRows pointer={choice.pointer}>{!envDetected && credentialSource === 'access-keys' && <div className="settings-key-editor">
          <input className="ui-input" aria-label="Access Key ID" placeholder="Access Key ID" value={accessKeyId} onChange={(e) => setAccessKeyId(e.target.value)} />
          <input className="ui-input" type="password" aria-label="Secret Access Key" placeholder="Secret Access Key" value={secretAccessKey} onChange={(e) => setSecretAccessKey(e.target.value)} />
        </div>}</ChoiceRows>
      </SettingsRow>
      <SettingsRow label="Auto-refresh command" description="Runs when credentials expire." disabled={envDetected}
        control={<input aria-label="Auto-refresh command" className="ui-input" disabled={envDetected} value={authRefreshCommand}
          placeholder="aws sso login --profile my-profile" onChange={(e) => setAuthRefreshCommand(e.target.value)} />} />
      <SettingsRow label="Connection" description={config.configured && !envDetected ? `Credentials saved (${config.credentialSource}).` : undefined}
        control={<><Button variant="primary" busy={saving} disabled={envDetected} onClick={() => void handleSave()}>Save</Button>
          <Button busy={verifying} onClick={() => void handleVerify()}>Verify connection</Button>
          <Button variant="ghost" disabled={envDetected} onClick={() => void handleClear()}>Clear</Button></>}>
        <SettingsNote failed={verifyResult?.ok === false}>{verifyResult && <p ref={feedback} className="settings-row__note" role={verifyResult.ok ? 'status' : 'alert'}>
          {verifyResult.ok ? `Verified${verifyResult.model ? ` — ${verifyResult.model}` : ''}${verifyResult.latencyMs ? ` in ${verifyResult.latencyMs}ms` : ''}` : verifyResult.error ?? 'Verification failed'}
        </p>}</SettingsNote>
        <SettingsNote failed>{error && <p ref={feedback} role="alert" className="settings-row__note">{error}</p>}</SettingsNote>
      </SettingsRow>
    </>}
  </SettingsSection>;
}

export function BedrockConfigPanel(props: Omit<Parameters<typeof BedrockForm>[0], 'scope'>) {
  const scope = useBackendScope().key;
  return <BedrockForm key={scope} scope={scope} {...props} />;
}
