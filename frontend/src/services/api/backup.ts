import {
  BACKUP_STREAM_CONTENT_TYPE, parseBackupStreamHeader, type BackupContents, type BackupSelection,
} from 'michi-shared';
import { API_BASE_URL } from '../../config/env';
import { responseError } from './httpError';
import { downloadBlob } from '../../lib/download';

// Portable archives must retain their original IDs, without remote entity mapping.
export interface PortableBackup {
  app: 'michi';
  version: 1 | 2 | 3;
  exportedAt?: number;
  workspaces: Array<{ workspace: { id: string; name?: string }; [key: string]: unknown }>;
  agents?: unknown;
}

/** A chosen file, read only as far as the restore preview needs. */
export type BackupFile =
  | { kind: 'archive'; file: Blob; exportedAt: number; workspaces: BackupFileWorkspace[] }
  | { kind: 'json'; backup: PortableBackup; exportedAt?: number; workspaces: BackupFileWorkspace[] };

interface BackupFileWorkspace { id: string; name: string; conversations?: number }

/** The JSON body limit of the server, for files of versions 1–3; a streamed archive has none. */
const MAX_BACKUP_BYTES = 50 * 1024 * 1024;

export function parseBackup(text: string): PortableBackup {
  let value: any;
  try { value = JSON.parse(text); } catch { throw new Error('Choose a valid JSON backup file.'); }
  if (!value || value.app !== 'michi' || ![1, 2, 3].includes(value.version)
    || !Array.isArray(value.workspaces)
    || (value.version !== 1 && (!value.agents || typeof value.agents !== 'object'))
    || value.workspaces.some((entry: any) => !entry?.workspace || typeof entry.workspace.id !== 'string'
      || ['trees', 'nodes', 'edges', 'messages', 'contexts'].some(key => !Array.isArray(entry[key])))) {
    throw new Error('This file is not a supported Michi backup.');
  }
  return value;
}

export async function fetchBackupContents(signal?: AbortSignal): Promise<BackupContents> {
  const response = await fetch(`${API_BASE_URL}/backup/contents`, { signal });
  if (!response.ok) throw await responseError(response, 'Measuring');
  return response.json();
}

/** Downloads the selection's archive, reporting bytes as they arrive. */
export async function exportBackup(selection: BackupSelection, options: {
  signal?: AbortSignal; onBytes?: (bytes: number) => void;
} = {}): Promise<{ blob: Blob; filename: string }> {
  const response = await fetch(`${API_BASE_URL}/backup/export`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(selection), signal: options.signal,
  });
  if (!response.ok) throw await responseError(response, 'Backup');
  // Named here: a cross-origin API (development) does not expose Content-Disposition.
  const filename = `michi-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.jsonl.gz`;
  const chunks: BlobPart[] = [];
  let bytes = 0;
  const reader = response.body?.getReader();
  if (!reader) return { blob: await response.blob(), filename };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    bytes += value.byteLength;
    options.onBytes?.(bytes);
  }
  return { blob: new Blob(chunks, { type: BACKUP_STREAM_CONTENT_TYPE }), filename };
}

export function downloadBackup({ blob, filename }: { blob: Blob; filename: string }): void {
  downloadBlob(blob, filename);
}

async function firstLine(file: Blob): Promise<string> {
  const reader = file.stream().pipeThrough(new DecompressionStream('gzip')).pipeThrough(new TextDecoderStream()).getReader();
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (value) text += value;
      const end = text.indexOf('\n');
      if (end >= 0) return text.slice(0, end);
      if (done) return text;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

/** Reads what a restore needs to show: a streamed archive's header line, or a JSON file whole. */
export async function readBackupFile(file: File): Promise<BackupFile> {
  const head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  if (head[0] === 0x1f && head[1] === 0x8b) {
    const header = parseBackupStreamHeader(await firstLine(file).catch(() => ''));
    if (!header) throw new Error('This file is not a supported Michi backup.');
    return { kind: 'archive', file, exportedAt: header.exportedAt, workspaces: header.workspaces };
  }
  if (file.size > MAX_BACKUP_BYTES) throw new Error('Backup files must be 50 MiB or smaller.');
  const backup = parseBackup(await file.text());
  return {
    kind: 'json', backup, exportedAt: backup.exportedAt,
    workspaces: backup.workspaces.map(({ workspace }) => ({ id: workspace.id, name: workspace.name ?? workspace.id })),
  };
}

/** Restores the chosen Workspaces of the file as new copies. */
export async function restoreBackup(file: BackupFile, workspaceIds: readonly string[]): Promise<{ workspaceCount: number }> {
  const only = workspaceIds.length < file.workspaces.length ? `&workspaces=${workspaceIds.map(encodeURIComponent).join(',')}` : '';
  const response = await fetch(`${API_BASE_URL}/backup/import?mode=merge${only}`, file.kind === 'archive'
    ? { method: 'POST', headers: { 'Content-Type': BACKUP_STREAM_CONTENT_TYPE }, body: file.file }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(file.backup) });
  if (!response.ok) throw await responseError(response, 'Restore');
  return response.json();
}
