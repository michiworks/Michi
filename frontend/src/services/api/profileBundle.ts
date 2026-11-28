import {
  PROFILE_BUNDLE_EXTENSION,
  PROFILE_BUNDLE_FORMAT,
  PROFILE_BUNDLE_MAX_BYTES,
  type ProfileBundleEnvelope,
  type ProfileBundlePreview,
  type ProfileImportResult,
  type ProfileSectionId,
} from 'michi-shared';
import { backendApiBase, isLocalConnectionId } from '../../config/backendConnections';
import { downloadText } from '../../lib/download';
import { jsonResponse } from './httpError';
import { sendWithUiToken } from './uiToken';

/**
 * Profile bundles (backend routes/profileBundle.ts). Only the UI may call
 * them, so the UI token goes with every call to this window's own backend:
 * it checks it, also before its proxy passes a call on to a remote Michi with
 * that remote's bearer token. The proxy never forwards the token.
 */
async function post(connectionId: string, route: string, body: unknown, operation: string): Promise<unknown> {
  const response = await sendWithUiToken((headers) => fetch(`${backendApiBase(connectionId)}${route}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  }));
  if (response.status === 404 && !isLocalConnectionId(connectionId)) {
    const reply = await response.clone().json().catch(() => null) as { error?: unknown } | null;
    if (reply?.error !== 'Connection not found') throw new Error('That Michi is too old to import a profile; update it first.');
  }
  return jsonResponse(response, operation);
}

export async function exportProfileBundle(passphrase: string): Promise<ProfileBundleEnvelope> {
  return await post('local', '/profile-bundle/export', { passphrase }, 'Export') as ProfileBundleEnvelope;
}

export async function previewProfileBundle(connectionId: string, bundle: ProfileBundleEnvelope, passphrase: string): Promise<ProfileBundlePreview> {
  return await post(connectionId, '/profile-bundle/preview', { bundle, passphrase }, 'Preview') as ProfileBundlePreview;
}

export async function importProfileBundle(connectionId: string, bundle: ProfileBundleEnvelope, passphrase: string,
  sections: readonly ProfileSectionId[]): Promise<ProfileImportResult> {
  return await post(connectionId, '/profile-bundle/import', { bundle, passphrase, sections }, 'Import') as ProfileImportResult;
}

/** A chosen file as a bundle; throws a message to show when it is not one. */
export function parseProfileBundle(text: string): ProfileBundleEnvelope {
  if (text.length > PROFILE_BUNDLE_MAX_BYTES * 1.4) throw new Error('This file is too large to be a Michi profile.');
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error('Choose a .michi-profile file.'); }
  if (!value || typeof value !== 'object' || (value as { format?: unknown }).format !== PROFILE_BUNDLE_FORMAT) {
    throw new Error('Choose a .michi-profile file.');
  }
  return value as ProfileBundleEnvelope;
}

export function downloadProfileBundle(bundle: ProfileBundleEnvelope, now = new Date()): void {
  const day = now.toISOString().slice(0, 10);
  downloadText(`michi-profile-${day}${PROFILE_BUNDLE_EXTENSION}`, JSON.stringify(bundle), 'application/octet-stream');
}
