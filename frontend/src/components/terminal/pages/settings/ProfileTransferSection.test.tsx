import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProfileBundleEnvelope, ProfileBundlePreview } from 'michi-shared';
import { ProfileTransferSection } from './ProfileTransferSection';
import { setKnownBackendConnections } from '../../../../config/backendConnections';
import {
  downloadProfileBundle, exportProfileBundle, importProfileBundle, previewProfileBundle,
} from '../../../../services/api/profileBundle';

vi.mock('../../../../services/api/profileBundle', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../../services/api/profileBundle')>(),
  exportProfileBundle: vi.fn(), previewProfileBundle: vi.fn(), importProfileBundle: vi.fn(), downloadProfileBundle: vi.fn(),
}));

const bundle: ProfileBundleEnvelope = {
  format: 'michi-profile', version: 1, createdAt: 1,
  kdf: { name: 'scrypt', logN: 17, r: 8, p: 1, salt: 'AAAAAAAAAAAAAAAAAAAAAA==' },
  cipher: { name: 'aes-256-gcm', iv: 'AAAAAAAAAAAAAAAA', tag: 'AAAAAAAAAAAAAAAAAAAAAA==' },
  data: 'AA==',
};
const preview: ProfileBundlePreview = {
  exportedAt: Date.UTC(2026, 10, 26), sourceVersion: '0.9.0',
  sections: [
    { id: 'prefs', total: 3, add: 0, update: 2, same: 1, skip: 0, notes: [] },
    { id: 'memory', total: 4, add: 3, update: 0, same: 1, skip: 0, notes: [{ code: 'workspaces_created', count: 1, names: ['Alpha'] }] },
    { id: 'skills', total: 1, add: 0, update: 0, same: 0, skip: 1, notes: [{ code: 'skills_kept', count: 1, names: ['carry-me'] }] },
    { id: 'scheduledJobs', total: 1, add: 1, update: 0, same: 0, skip: 0, notes: [{ code: 'jobs_paused', count: 1 }] },
  ],
};
const PASS = 'correct horse battery';

function typeInto(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function chooseFile(text: string) {
  fireEvent.change(screen.getByLabelText('Profile file'), { target: { files: [
    { name: 'mine.michi-profile', size: text.length, text: () => Promise.resolve(text) },
  ] } });
}

beforeEach(() => {
  vi.clearAllMocks();
  setKnownBackendConnections([]);
});
afterEach(() => setKnownBackendConnections([]));

describe('Move to another Michi', () => {
  it('exports only once the passphrase is long enough and typed twice the same', async () => {
    vi.mocked(exportProfileBundle).mockResolvedValue(bundle);
    render(<ProfileTransferSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Export…' }));
    const download = screen.getByRole('button', { name: 'Download' });
    typeInto('Passphrase', 'short');
    expect(download.getAttribute('aria-disabled')).toBe('true');
    typeInto('Passphrase', PASS);
    typeInto('Again', `${PASS}!`);
    expect(screen.getByText('Does not match')).toBeTruthy();
    fireEvent.click(download);
    expect(exportProfileBundle).not.toHaveBeenCalled();
    typeInto('Again', PASS);
    fireEvent.click(download);
    await waitFor(() => expect(downloadProfileBundle).toHaveBeenCalledWith(bundle));
    expect(exportProfileBundle).toHaveBeenCalledExactlyOnceWith(PASS);
    expect(screen.queryByLabelText('Passphrase')).toBeNull();
  });

  it('previews a file before importing, imports only the chosen parts, then offers a reload', async () => {
    vi.mocked(previewProfileBundle).mockResolvedValue(preview);
    vi.mocked(importProfileBundle).mockResolvedValue({ sections: preview.sections.filter((plan) => plan.id !== 'prefs'), failed: [], reload: true });
    render(<ProfileTransferSection />);
    chooseFile(JSON.stringify(bundle));
    await screen.findByLabelText('Passphrase');
    typeInto('Passphrase', PASS);
    fireEvent.click(await screen.findByRole('button', { name: 'Preview' }));
    await screen.findByText('Import into this Michi');
    expect(previewProfileBundle).toHaveBeenCalledWith('local', bundle, PASS);
    expect(screen.getByText('New workspace: Alpha')).toBeTruthy();
    expect(screen.getByText('Arrive paused')).toBeTruthy();
    expect(screen.getByText('Kept as here: carry-me')).toBeTruthy();
    // Nothing to do in Skills: its switch is off and cannot be turned on.
    const skills = screen.getByRole('switch', { name: 'Import Skills' }) as HTMLButtonElement;
    expect([skills.getAttribute('aria-checked'), skills.disabled]).toEqual(['false', true]);
    fireEvent.click(screen.getByRole('switch', { name: 'Import Preferences' }));
    expect(importProfileBundle).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    await screen.findByRole('button', { name: 'Reload Michi' });
    expect(importProfileBundle).toHaveBeenCalledExactlyOnceWith('local', bundle, PASS, ['memory', 'scheduledJobs']);
  });

  it('keeps the passphrase form after a wrong passphrase', async () => {
    vi.mocked(previewProfileBundle).mockRejectedValue(new Error('The passphrase is wrong, or the file was changed'));
    render(<ProfileTransferSection />);
    chooseFile(JSON.stringify(bundle));
    await screen.findByLabelText('Passphrase');
    typeInto('Passphrase', 'not it at all');
    fireEvent.click(await screen.findByRole('button', { name: 'Preview' }));
    expect((await screen.findByRole('alert')).textContent).toContain('passphrase is wrong');
    expect(screen.getByRole('button', { name: 'Preview' })).toBeTruthy();
  });

  it('refuses a file that is not a profile without decrypting anything', async () => {
    render(<ProfileTransferSection />);
    chooseFile('{"app":"michi","workspaces":[]}');
    expect((await screen.findByRole('alert')).textContent).toContain('.michi-profile');
    expect(previewProfileBundle).not.toHaveBeenCalled();
  });

  it('sends a profile to a connected remote Michi and imports it there', async () => {
    act(() => setKnownBackendConnections([{ id: 'c1', name: 'c-dev', transport: 'ssh', hasToken: true, createdAt: 1, updatedAt: 1 }]));
    vi.mocked(exportProfileBundle).mockResolvedValue(bundle);
    vi.mocked(previewProfileBundle).mockResolvedValue(preview);
    vi.mocked(importProfileBundle).mockResolvedValue({ sections: preview.sections, failed: [], reload: true });
    render(<ProfileTransferSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Export…' }));
    typeInto('Passphrase', PASS);
    typeInto('Again', PASS);
    fireEvent.click(screen.getByRole('button', { name: 'Send to c-dev' }));
    await screen.findByText('Import into c-dev');
    expect(previewProfileBundle).toHaveBeenCalledWith('c1', bundle, PASS);
    expect(downloadProfileBundle).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    await screen.findByText('Imported into c-dev');
    expect(importProfileBundle).toHaveBeenCalledWith('c1', bundle, PASS, ['prefs', 'memory', 'scheduledJobs']);
    // A remote's import needs no reload here.
    expect(screen.queryByRole('button', { name: 'Reload Michi' })).toBeNull();
  });
});
