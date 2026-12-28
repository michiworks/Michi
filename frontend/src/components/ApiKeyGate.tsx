import { SettingsNote } from './terminal/pages/settings/SettingsMotion';
import React, { useEffect, useId, useRef, useState } from 'react';
import { saveAgentOptions, saveProviderKey, verifyProviderKey } from '../services/api';
import type { VerifyProviderKeyResult } from '../services/api';
import { providerOptionSuffix, providerRequiresUserKey, shouldPromptForProviderKey, verifyModelFor } from '../lib/providerCapabilities';
import { useWidthSettle } from '../motion/useWidthSettle';
import { LabelSwap } from './terminal/agentBlockMotion';
import { ModalShell } from './ui/ModalShell';
import { CheckIcon } from './terminal/icons';
import { Button } from './ui/controls';
import { ErrorDetails } from './ui/ErrorDetails';
import { isLocalConnectionId } from '../config/backendIdentity';
import { useChatProjects } from '../state/chatStore';
import { usePrefs } from '../state/prefs';

function GateBody({ kind, children }: { kind: 'unreachable' | 'key'; children: React.ReactNode }) {
  const panel = useRef<HTMLElement>(null);
  useWidthSettle(panel, kind);
  return <div ref={el => { panel.current = el?.closest<HTMLElement>('.ui-modal-panel') ?? null; }}>
    <LabelSwap as="div" k={kind}>{children}</LabelSwap>
  </div>;
}

/**
 * Capability-driven key gate — the unified Pi (or any BYOK runtime) key window.
 *
 * Renders a {@link ModalShell} only when the active runtime advertises
 * `capabilities.apiKeys` AND `hasRequiredKey` is false. Runtimes that don't
 * need a key (Kiro, Claude, …) never surface this. It shares the same shell,
 * `.term-glass` material, `--term-*` tokens, and `.ui-input`/`.ui-select`/
 * `.ui-btn` primitives as every other dialog — it used to be a one-off on the
 * legacy `--fg`/`--accent` token family with hand-rolled scrim + inline styles.
 *
 * First-run ordering: while onboarding is incomplete, {@link FirstRunSetup}
 * owns the experience, so the key modal stays suppressed until onboarding is
 * marked complete (its "Set up … key" action flips that flag, then this takes
 * over). The backend-unreachable notice is NOT gated — it's useful cold-start
 * feedback regardless of onboarding state.
 *
 * Status, its retry and the unreachable flag come from the chat store, so
 * the window always describes the backend of the active workspace, the one
 * a saved key goes to.
 *
 * Behavior on submit:
 * - If the user picked a provider different from `status.provider`, persist
 *   that via `saveAgentOptions({ provider })` first.
 * - Persist the typed key via `saveProviderKey(provider, key)`.
 * - Reload status; once `hasRequiredKey` flips true, we render null.
 */
export default function ApiKeyGate() {
  const { prefs } = usePrefs();
  const { agentStatus: status, agentStatusUnreachable, agentStatusConnectionId, refreshAgentStatus } = useChatProjects();
  const [key, setKey] = useState('');
  const [selectedProvider, setSelectedProvider] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [verifying, setVerifying] = useState(false);
  // What failed, and the backend's or the network's own words for Details.
  const [error, setError] = useState<{ title: string; detail?: string } | null>(null);
  const [verifyResult, setVerifyResult] = useState<VerifyProviderKeyResult | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const reopenWithNextStatusRef = useRef(false);
  const errorId = useId();
  const verifyId = useId();

  useEffect(() => {
    // Allow other parts of the app (chatStreamRunner on auth errors, the
    // Settings provider picker, FirstRunSetup's "Set up key" action) to force
    // the gate to re-show. `detail.silent: true` refreshes status without
    // re-opening the modal — used when Settings switches to a provider that
    // already has a saved key.
    const handler = (e: Event) => {
      const silent = (e as CustomEvent).detail?.silent === true;
      if (silent) setDismissed(true);
      reopenWithNextStatusRef.current = !silent;
    };
    window.addEventListener('michi:reload-agent-status', handler);
    return () => window.removeEventListener('michi:reload-agent-status', handler);
  }, []);

  // A reload undoes a dismissal together with the status it brings back: the
  // status on hand may belong to the runtime the user just switched away from.
  useEffect(() => {
    if (!status || !reopenWithNextStatusRef.current) return;
    reopenWithNextStatusRef.current = false;
    setDismissed(false);
  }, [status]);

  // Follow the backend's active provider when it changes (Settings switched
  // to Cerebras). Depend on provider id only so a status refetch does not
  // clobber a different provider the user picked inside this form.
  useEffect(() => {
    if (!status) return;
    const providers = (status.providers ?? []).filter(p => p.hasChatModels !== false && providerRequiresUserKey(p) && !p.customEndpoint);
    if (providers.length === 0) return;
    if (status.provider && providers.some((p) => p.id === status.provider)) {
      setSelectedProvider(status.provider);
      return;
    }
    setSelectedProvider((current) => current || providers[0]!.id);
  }, [status?.provider]);

  // Retry keeps the notice up, in flight, until a status arrives or the
  // reload gives up again (every reload first clears the unreachable flag).
  const [retrying, setRetrying] = useState(false);
  useEffect(() => { if (agentStatusUnreachable) setRetrying(false); }, [agentStatusUnreachable]);
  useEffect(() => { setRetrying(false); }, [status]);

  // Backend persistently unreachable — a hard-blocking notice with a retry.
  // Not gated on onboarding: it's useful cold-start feedback either way.
  // Local only: its advice is for the desktop app, a remote outage has its
  // own recovery UI, and blocking would also cover the local workspaces.
  // Judged by the backend the failed reads went to, not the active workspace:
  // the two can disagree, and a remote outage then showed this local notice.
  const localBackend = isLocalConnectionId(agentStatusConnectionId);
  if ((agentStatusUnreachable || retrying) && localBackend) {
    return (
      <ModalShell anchor="top" open onClose={() => {}} title="Michi" width={420} dismissible={false}>
        <GateBody kind="unreachable"><div style={{ padding: '8px 20px 20px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <div style={{ fontFamily: 'var(--ui-font)', fontSize: 'var(--fs-2xl)', fontWeight: 700, color: 'var(--term-fg)' }}>
              Backend not reachable
            </div>
            <div style={{ fontSize: 'var(--fs-lg)', color: 'var(--term-muted)', lineHeight: 1.55, marginTop: 5 }}>
              The Michi backend isn't responding. If you launched the app from Finder, try quitting and
              re-opening it.
            </div>
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <Button variant="primary" busy={retrying} busyLabel="Retrying…" onClick={() => { setRetrying(true); refreshAgentStatus(); }}>
              Retry
            </Button>
          </div>
        </div></GateBody>
      </ModalShell>
    );
  }

  // Not ready yet, runtime doesn't need an API key, dismissed, or
  // onboarding still owns the flow — show nothing. The shell stays mounted so
  // it fades out what it last showed and can take the scrim over from the
  // first-run Setup card. A reload keeps deciding from the status it has, so
  // the window neither drops out while a saved key is checked nor waits for a
  // fetch when Setup hands over to it; a dismissed window reopens only with
  // the status the reload brings back.
  // Show when the *active* provider needs a key, even if hasRequiredKey is
  // true because some other provider (e.g. DeepSeek) already has one.
  const closed = <ModalShell anchor="top" open={false} onClose={() => setDismissed(true)}>{null}</ModalShell>;
  if (!status) return closed;
  if (prefs.onboardingCompletedAt == null) return closed;
  if (!status.capabilities.apiKeys) return closed;
  if (dismissed) return closed;
  const activeProvider = (status.providers ?? []).find((p) => p.id === status.provider);
  // This provider needs its address and model alongside the key in Settings.
  if (activeProvider?.customEndpoint) return closed;
  const activeNeedsKey = !!activeProvider && shouldPromptForProviderKey(activeProvider);
  if (status.hasRequiredKey && !activeNeedsKey) return closed;

  const providers = (status.providers ?? []).filter(p => p.hasChatModels !== false && providerRequiresUserKey(p) && !p.customEndpoint);
  const selectedProviderInfo =
    providers.find((p) => p.id === selectedProvider) ||
    providers.find((p) => p.id === status.provider) ||
    providers[0];
  const selectedHasKey = !!selectedProviderInfo?.hasKey;
  const canSubmit = selectedHasKey || !!key.trim();
  const canVerify = selectedHasKey || !!key.trim();
  const defaultModel = selectedProviderInfo?.defaultModel || status.model || '';
  // A rejected save and a failed verify both say what is wrong with the key.
  const keyProblems = [error && errorId, verifyResult?.ok === false && verifyId].filter(Boolean).join(' ') || undefined;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit || saving || !selectedProviderInfo) return;
    setSaving(true);
    setError(null);
    try {
      if (selectedProviderInfo.id !== status.provider) {
        await saveAgentOptions({ provider: selectedProviderInfo.id, expectedRuntime: status.runtime });
      }
      if (key.trim()) {
        const result = await saveProviderKey(selectedProviderInfo.id, key.trim());
        if (!result.ok) {
          setError({ title: 'Couldn’t save the key', detail: result.error });
          return;
        }
      }
      // Reload status; if hasRequiredKey is now true the modal will unmount.
      refreshAgentStatus();
    } catch (err: any) {
      setError({ title: 'Couldn’t save the key', detail: err?.message });
    } finally {
      setSaving(false);
    }
  };

  const handleVerify = async () => {
    if (!canVerify || verifying || !selectedProviderInfo) return;
    setVerifying(true);
    setError(null);
    setVerifyResult(null);
    try {
      const result = await verifyProviderKey(selectedProviderInfo.id, {
        key: key.trim() || undefined,
        model: verifyModelFor(selectedProviderInfo, status),
      });
      setVerifyResult(result);
    } catch (err: any) {
      setVerifyResult({ ok: false, error: err?.message });
    } finally {
      setVerifying(false);
    }
  };

  return (
    <ModalShell anchor="top"
      open
      onClose={() => setDismissed(true)}
      title={`Set up ${status.label}`}
      width={480}
    >
      <GateBody kind="key"><form onSubmit={handleSubmit}>
        <div
          className="term-scrollbar"
          style={{ padding: '8px 20px 20px', display: 'flex', flexDirection: 'column', gap: 16, overflowY: 'auto' }}
        >
          <div>
            <div style={{ fontFamily: 'var(--ui-font)', fontSize: 'var(--fs-3xl)', fontWeight: 700, color: 'var(--term-fg)' }}>
              Add a provider key
            </div>
            <div style={{ fontSize: 'var(--fs-lg)', color: 'var(--term-muted)', lineHeight: 1.55, marginTop: 5 }}>
              {status.label} runs on your own AI provider. Pick one and paste a key — it's saved locally and
              never leaves this device.
            </div>
          </div>

          {providers.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
              <label className="t-small-heading gate-field-label" style={FIELD_LABEL}>Provider</label>
              <select
                className="ui-select"
                value={selectedProviderInfo?.id ?? ''}
                onChange={(e) => {
                  setSelectedProvider(e.target.value);
                  setKey('');
                  setError(null);
                  setVerifyResult(null);
                }}
              >
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                    {providerOptionSuffix(p)}
                  </option>
                ))}
              </select>
            </div>
          )}

          {selectedProviderInfo?.keyUrl && (
            <a
              className="ui-link"
              href={selectedProviderInfo.keyUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{ fontSize: 'var(--fs-lg)', width: 'fit-content' }}
            >
              Open {selectedProviderInfo.label} key console ↗
            </a>
          )}

          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            <label className="t-small-heading gate-field-label" style={FIELD_LABEL}>API key</label>
            <input
              className="ui-input"
              type="password"
              value={key}
              onChange={(e) => {
                setKey(e.target.value);
                setError(null);
                setVerifyResult(null);
              }}
              placeholder={
                selectedHasKey ? 'Saved key present (paste to replace)' : selectedProviderInfo?.keyLabel ?? 'API key'
              }
              aria-invalid={keyProblems ? true : undefined}
              aria-describedby={keyProblems}
              autoFocus
            />
          </div>

          <SettingsNote failed>{error && (
            <div>
              <div id={errorId} role="alert" style={{ fontSize: 'var(--fs-lg)', color: 'var(--term-danger-text)' }}>{error.title}</div>
              <ErrorDetails text={error.detail} />
            </div>
          )}</SettingsNote>

          <SettingsNote>{verifyResult?.ok && (
            <div id={verifyId} role="status" style={{ fontFamily: 'var(--font-mono)', fontSize: 'var(--fs-md)', color: 'var(--term-digest)' }}>
              <CheckIcon size="sm" style={{ verticalAlign: -2, marginRight: 6 }} />
              {`Verified · ${selectedProviderInfo?.label ?? selectedProviderInfo?.id ?? ''}${verifyResult.model ? ` · ${verifyResult.model}` : ''}${verifyResult.latencyMs ? ` · ${verifyResult.latencyMs}ms` : ''}`}
            </div>
          )}</SettingsNote>
          <SettingsNote failed>{verifyResult?.ok === false && (
            <div>
              <div id={verifyId} role="alert" style={{ fontSize: 'var(--fs-lg)', color: 'var(--term-danger-text)' }}>Couldn’t verify the key</div>
              <ErrorDetails text={verifyResult.error} />
            </div>
          )}</SettingsNote>
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            padding: '12px 20px',
            borderTop: '1px solid var(--term-line)',
            flexShrink: 0,
          }}
        >
          <span style={{ fontSize: 'var(--fs-md)', color: 'var(--term-muted)', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {defaultModel && (
              <>
                Default model: <b style={{ color: 'var(--term-mid)', fontWeight: 600 }}>{defaultModel}</b>
              </>
            )}
          </span>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexShrink: 0 }}>
            <Button variant="ghost" onClick={() => setDismissed(true)} disabled={saving || verifying}>
              Cancel
            </Button>
            <Button busy={verifying} busyLabel="Verifying…" onClick={() => void handleVerify()} disabled={!canVerify || saving}>
              Verify
            </Button>
            <Button busy={saving} busyLabel="Saving…" type="submit" variant="primary" disabled={!canSubmit || verifying}>
              {selectedHasKey && !key.trim() ? 'Use provider' : 'Get Started'}
            </Button>
          </div>
        </div>
      </form></GateBody>
    </ModalShell>
  );
}

/** A field's label is a small heading (index.css .t-small-heading) in the mono face. */
const FIELD_LABEL: React.CSSProperties = {
  fontFamily: 'var(--font-mono)',
  fontSize: 'var(--fs-xs)',
};
