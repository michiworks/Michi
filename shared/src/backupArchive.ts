/**
 * Selective backups (Settings › Backup & restore): what the picker measures,
 * what an export takes, and the streamed archive it writes.
 *
 * Version 4 is gzip-compressed JSON Lines, one record per line: a header that
 * lists the archive's Workspaces (read alone for the restore preview), then
 * per Workspace its structure and its messages in batches, then the Agent
 * fragment and an end record. No line holds more than one Workspace's
 * structure or one batch, so neither side builds the whole archive as one
 * string (V8 strings stop near 512 MiB; a server with tool output is more).
 */

export const BACKUP_STREAM_VERSION = 4;
export const BACKUP_STREAM_CONTENT_TYPE = 'application/gzip';

export interface BackupInclude {
  /** Artifacts and the notes on their pages. */
  artifacts: boolean;
  /** Archived conversations. */
  archived: boolean;
  /** Tool call results; the calls themselves (name, input, status) always stay. */
  toolOutput: boolean;
  /** Agent Run history; Agent definitions always stay. */
  agentRuns: boolean;
}

export const DEFAULT_BACKUP_INCLUDE: Readonly<BackupInclude> = Object.freeze({
  artifacts: true, archived: false, toolOutput: false, agentRuns: true,
});

export interface BackupSelection {
  workspaceIds: string[];
  include: BackupInclude;
}

/** Uncompressed bytes an export would write for each part of a Workspace. */
export interface BackupWorkspaceBytes {
  conversations: number;
  archived: number;
  toolOutput: number;
  archivedToolOutput: number;
  agentRuns: number;
}

export interface BackupContentsWorkspace {
  id: string;
  name: string;
  conversations: number;
  archivedConversations: number;
  artifacts: number;
  bytes: BackupWorkspaceBytes;
}

export interface BackupContents {
  workspaces: BackupContentsWorkspace[];
  /** Compressed over uncompressed bytes, measured by compressing a sample of messages. */
  gzipRatio: number;
}

export interface BackupStreamHeader {
  app: 'michi';
  version: typeof BACKUP_STREAM_VERSION;
  exportedAt: number;
  include: BackupInclude;
  workspaces: Array<{ id: string; name: string; conversations: number; messages: number }>;
}

/** Uncompressed bytes the selection writes for one Workspace. */
export function selectedBackupBytes(bytes: BackupWorkspaceBytes, include: BackupInclude): number {
  return bytes.conversations
    + (include.archived ? bytes.archived : 0)
    + (include.toolOutput ? bytes.toolOutput + (include.archived ? bytes.archivedToolOutput : 0) : 0)
    + (include.agentRuns ? bytes.agentRuns : 0);
}

const INCLUDE_KEYS = ['artifacts', 'archived', 'toolOutput', 'agentRuns'] as const;

/** A request's selection, or null when it is malformed. Ids are de-duplicated in order. */
export function parseBackupSelection(value: unknown): BackupSelection | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as { workspaceIds?: unknown; include?: unknown };
  if (!Array.isArray(raw.workspaceIds) || raw.workspaceIds.length === 0
    || raw.workspaceIds.some((id) => typeof id !== 'string' || !id || id.length > 256)) return null;
  if (!raw.include || typeof raw.include !== 'object') return null;
  const include = raw.include as Record<string, unknown>;
  if (INCLUDE_KEYS.some((key) => typeof include[key] !== 'boolean')) return null;
  return {
    workspaceIds: [...new Set(raw.workspaceIds as string[])],
    include: Object.fromEntries(INCLUDE_KEYS.map((key) => [key, include[key]])) as unknown as BackupInclude,
  };
}

/** The header line of a version 4 archive, or null when the line is not one. */
export function parseBackupStreamHeader(line: string): BackupStreamHeader | null {
  let value: unknown;
  try { value = JSON.parse(line); } catch { return null; }
  if (!value || typeof value !== 'object') return null;
  const raw = value as Partial<BackupStreamHeader>;
  if (raw.app !== 'michi' || raw.version !== BACKUP_STREAM_VERSION || !Array.isArray(raw.workspaces)
    || raw.workspaces.some((entry) => !entry || typeof entry.id !== 'string' || typeof entry.name !== 'string')) return null;
  return raw as BackupStreamHeader;
}
