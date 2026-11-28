import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_BACKUP_INCLUDE } from 'michi-shared';
import { exportBackup, parseBackup, readBackupFile, restoreBackup, type BackupFile } from './backup';

const backup = { app: 'michi' as const, version: 1 as const, workspaces: [] };
const header = { app: 'michi', version: 4, exportedAt: 7, include: DEFAULT_BACKUP_INCLUDE,
  workspaces: [{ id: 'ws-a', name: 'Alpha', conversations: 2, messages: 4 }, { id: 'ws-b', name: 'Beta', conversations: 1, messages: 1 }] };
const gzip = (text: string) => new Response(new Response(text).body!.pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
// Response's Blob, not the DOM environment's: it streams and slices as a browser File does.
const asFile = async (data: ArrayBuffer | string, name: string) => Object.assign(await new Response(data).blob(), { name }) as unknown as File;
const archive = () => gzip(`${JSON.stringify(header)}\n${JSON.stringify({ type: 'workspace', big: 'x'.repeat(100_000) })}\n`);
afterEach(() => vi.unstubAllGlobals());

describe('portable backup API', () => {
  it('supports JSON files of versions 1 to 3 and rejects unsupported or incomplete ones', () => {
    expect(parseBackup(JSON.stringify(backup))).toEqual(backup);
    expect(parseBackup(JSON.stringify({ ...backup, version: 3, agents: {} })).version).toBe(3);
    for (const value of [null, {}, { ...backup, version: 4 }, { ...backup, version: 2 }, { ...backup, workspaces: [{}] }]) {
      expect(() => parseBackup(JSON.stringify(value))).toThrow();
    }
  });

  it('reads only the header of a streamed archive for the preview', async () => {
    const file = await readBackupFile(await asFile(await archive(), 'backup.jsonl.gz'));
    expect(file).toMatchObject({ kind: 'archive', exportedAt: 7, workspaces: header.workspaces });
    await expect(readBackupFile(await asFile(await gzip('{"app":"other"}\n'), 'x.gz'))).rejects.toThrow('not a supported Michi backup');
  });

  it('restores the chosen Workspaces of an archive by sending the file as is', async () => {
    const fetch = vi.fn().mockImplementation(async () => new Response(JSON.stringify({ workspaceCount: 1 })));
    vi.stubGlobal('fetch', fetch);
    const file = await readBackupFile(await asFile(await archive(), 'backup.jsonl.gz'));
    await restoreBackup(file, ['ws-b']);
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/backup/import?mode=merge&workspaces=ws-b'),
      expect.objectContaining({ method: 'POST', headers: { 'Content-Type': 'application/gzip' }, body: (file as Extract<BackupFile, { kind: 'archive' }>).file }));
    await restoreBackup(file, ['ws-a', 'ws-b']);
    expect(fetch.mock.calls[1][0]).toMatch(/\/backup\/import\?mode=merge$/);
  });

  it('always imports JSON files with merge and preserves archive IDs', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ workspaceCount: 0 })));
    vi.stubGlobal('fetch', fetch);
    const file = await readBackupFile(await asFile(JSON.stringify(backup), 'backup.json'));
    await restoreBackup(file, []);
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/backup/import?mode=merge'),
      expect.objectContaining({ method: 'POST', body: JSON.stringify(backup) }));
  });

  it('surfaces server errors and never retries an import automatically', async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'Invalid backup' }), { status: 400 }));
    vi.stubGlobal('fetch', fetch);
    await expect(restoreBackup({ kind: 'json', backup, workspaces: [] }, [])).rejects.toThrow('Invalid backup');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('posts the selection and counts the archive as it arrives', async () => {
    const archiveBytes = await archive();
    const fetch = vi.fn().mockResolvedValue(new Response(archiveBytes));
    vi.stubGlobal('fetch', fetch);
    const onBytes = vi.fn();
    const selection = { workspaceIds: ['ws-a'], include: DEFAULT_BACKUP_INCLUDE };
    const result = await exportBackup(selection, { onBytes });
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/backup/export'),
      expect.objectContaining({ method: 'POST', body: JSON.stringify(selection) }));
    expect(result.filename).toMatch(/^michi-backup-.*\.jsonl\.gz$/);
    expect(result.blob.size).toBe(archiveBytes.byteLength);
    expect(onBytes).toHaveBeenLastCalledWith(archiveBytes.byteLength);
  });
});
