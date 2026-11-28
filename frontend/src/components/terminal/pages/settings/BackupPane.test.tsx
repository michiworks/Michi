import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_BACKUP_INCLUDE, type BackupContents } from 'michi-shared';
import { BackupPane } from './BackupPane';
import {
  downloadBackup, exportBackup, fetchBackupContents, readBackupFile, restoreBackup, type BackupFile,
} from '../../../../services/api/backup';

vi.mock('../../../../services/api/backup', async importOriginal => ({
  ...await importOriginal<typeof import('../../../../services/api/backup')>(),
  fetchBackupContents: vi.fn(), exportBackup: vi.fn(), restoreBackup: vi.fn(), downloadBackup: vi.fn(), readBackupFile: vi.fn(),
}));
const MB = 1024 * 1024;
const bytes = (conversations: number, toolOutput: number) => ({ conversations, archived: MB, toolOutput, archivedToolOutput: MB, agentRuns: 2 * MB });
const contents: BackupContents = { gzipRatio: 0.5, workspaces: [
  { id: 'ws-a', name: 'Alpha', conversations: 3, archivedConversations: 1, artifacts: 2, bytes: bytes(20 * MB, 100 * MB) },
  { id: 'ws-b', name: 'Beta', conversations: 1, archivedConversations: 0, artifacts: 0, bytes: bytes(4 * MB, 0) },
] };
const exported = { blob: new Blob(['x']), filename: 'michi-backup.jsonl.gz' };
const file: BackupFile = { kind: 'json', backup: { app: 'michi', version: 1, workspaces: [] }, exportedAt: 1,
  workspaces: [{ id: 'old-a', name: 'Recovered A' }, { id: 'old-b', name: 'Recovered B' }] };
function choose() {
  fireEvent.change(screen.getByLabelText('Backup file'), { target: { files: [new File(['{}'], 'backup.json')] } });
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fetchBackupContents).mockResolvedValue(contents);
});
describe('Backup and restore', () => {
  it('exports every Workspace with the default parts, and shows the compressed estimate', async () => {
    vi.mocked(exportBackup).mockResolvedValue(exported);
    render(<BackupPane />);
    expect(await screen.findByText('Alpha')).toBeTruthy();
    // Alpha 20 + 2 MB, Beta 4 + 2 MB, halved by the measured ratio.
    expect(screen.getByText('≈ 14 MB')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Export backup' }));
    await waitFor(() => expect(downloadBackup).toHaveBeenCalledWith(exported));
    expect(exportBackup).toHaveBeenCalledWith({ workspaceIds: ['ws-a', 'ws-b'], include: DEFAULT_BACKUP_INCLUDE }, expect.anything());
  });

  it('exports only the ticked Workspaces with the parts switched on', async () => {
    vi.mocked(exportBackup).mockResolvedValue(exported);
    render(<BackupPane />);
    fireEvent.click(await screen.findByRole('checkbox', { name: /Beta/ }));
    const toolOutput = screen.getByRole('button', { name: /Tool output/ });
    expect(toolOutput.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(toolOutput);
    fireEvent.click(screen.getByRole('button', { name: /Agent Runs/ }));
    expect(screen.getByText('1 of 2 workspaces')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Export backup' }));
    await waitFor(() => expect(exportBackup).toHaveBeenCalledWith({ workspaceIds: ['ws-a'],
      include: { ...DEFAULT_BACKUP_INCLUDE, toolOutput: true, agentRuns: false } }, expect.anything()));
  });

  it('cannot export with no Workspace ticked', async () => {
    render(<BackupPane />);
    fireEvent.click(await screen.findByRole('button', { name: 'None' }));
    expect((screen.getByRole('button', { name: 'Export backup' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    expect((screen.getByRole('button', { name: 'Export backup' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('retries a failed export and a failed measurement from their error rows', async () => {
    vi.mocked(fetchBackupContents).mockRejectedValueOnce(new Error('Unavailable'));
    vi.mocked(exportBackup).mockRejectedValueOnce(new Error('Backup failed: 502')).mockResolvedValueOnce(exported);
    render(<BackupPane />);
    fireEvent.click(await screen.findByRole('button', { name: 'Measure again' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Export backup' }));
    expect((await screen.findByRole('alert')).textContent).toContain('502');
    fireEvent.click(screen.getByRole('button', { name: 'Export again' }));
    await waitFor(() => expect(downloadBackup).toHaveBeenCalledWith(exported));
    expect(exportBackup).toHaveBeenCalledTimes(2);
  });

  it('previews the file, restores only the chosen Workspaces once, and offers reload', async () => {
    vi.mocked(readBackupFile).mockResolvedValue(file);
    vi.mocked(restoreBackup).mockResolvedValue({ workspaceCount: 1 });
    render(<BackupPane />);
    choose();
    const restore = await screen.findByRole('button', { name: 'Restore backup' });
    expect(restoreBackup).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('group', { name: 'Workspaces to restore' })).getByRole('checkbox', { name: /Recovered A/ }));
    fireEvent.click(restore);
    fireEvent.click(restore);
    await screen.findByRole('button', { name: 'Reload Michi' });
    expect(restoreBackup).toHaveBeenCalledExactlyOnceWith(file, ['old-b']);
    expect(screen.queryByRole('button', { name: 'Restore backup' })).toBeNull();
  });

  it('rejects unreadable files without importing', async () => {
    vi.mocked(readBackupFile).mockRejectedValue(new Error('Choose a valid JSON backup file.'));
    render(<BackupPane />);
    choose();
    expect((await screen.findByRole('alert')).textContent).toContain('valid JSON');
    expect(restoreBackup).not.toHaveBeenCalled();
  });

  it('keeps the preview after a server failure', async () => {
    vi.mocked(readBackupFile).mockResolvedValue(file);
    vi.mocked(restoreBackup).mockRejectedValue(new Error('Invalid backup: foreign reference'));
    render(<BackupPane />);
    choose();
    fireEvent.click(await screen.findByRole('button', { name: 'Restore backup' }));
    expect((await screen.findByRole('alert')).textContent).toContain('foreign reference');
    expect(screen.queryByRole('button', { name: 'Reload Michi' })).toBeNull();
  });
});
