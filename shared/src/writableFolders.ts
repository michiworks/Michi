/**
 * The folders a scoped_write Run may write: paths relative to the
 * workspace, in POSIX form. These are string rules only. The Run's
 * execution environment resolves each folder on disk (its real path must
 * stay inside the cwd; a missing folder is made), and the locations Michi
 * never lets a Run reach stay closed inside them.
 */
export const WRITABLE_FOLDER_LIMITS = { folders: 8, length: 256 } as const;

export type WritableFolderResult = { ok: true; folder: string } | { ok: false; message: string; fix: string };
export type WritableFoldersResult = { ok: true; folders: string[] } | { ok: false; message: string; fix: string };

const NAME_FOLDER = 'Name a folder relative to the workspace, such as "docs/"';

/** One folder as written ("docs", "./docs/", "e2e\\specs") in its one form ("docs", "e2e/specs"). */
export function normalizeWritableFolder(value: unknown): WritableFolderResult {
  if (typeof value !== 'string') return { ok: false, message: 'a writable folder must be a string', fix: NAME_FOLDER };
  const raw = value.trim().replace(/\\/g, '/');
  if (!raw) return { ok: false, message: 'a writable folder is empty', fix: NAME_FOLDER };
  if (raw.length > WRITABLE_FOLDER_LIMITS.length) {
    return { ok: false, message: `writable folder "${raw.slice(0, 40)}…" is longer than ${WRITABLE_FOLDER_LIMITS.length} characters`, fix: 'Name a shorter folder' };
  }
  if ([...raw].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f)) return { ok: false, message: 'a writable folder contains a control character', fix: NAME_FOLDER };
  if (raw.startsWith('/') || raw.startsWith('~') || /^[A-Za-z]:/.test(raw)) {
    return { ok: false, message: `writable folder "${raw}" is not relative to the workspace`, fix: NAME_FOLDER };
  }
  const parts = raw.split('/').filter((part) => part !== '' && part !== '.');
  if (parts.includes('..')) return { ok: false, message: `writable folder "${raw}" leaves the workspace`, fix: NAME_FOLDER };
  if (!parts.length) {
    return { ok: false, message: `writable folder "${raw}" is the whole workspace`, fix: 'Use access "write" for the whole workspace, or name a folder inside it' };
  }
  return { ok: true, folder: parts.join('/') };
}

/** Whether normalized `folder` is normalized `parent` or a folder inside it. */
export function folderWithin(folder: string, parent: string): boolean {
  return folder === parent || folder.startsWith(`${parent}/`);
}

/**
 * A list of 1-8 folders read as one set: each normalized, in the order
 * given, without repeats or folders inside another one listed.
 */
export function readWritableFolders(value: unknown): WritableFoldersResult {
  const { folders: max } = WRITABLE_FOLDER_LIMITS;
  if (!Array.isArray(value) || value.length === 0 || value.length > max) {
    return {
      ok: false,
      message: Array.isArray(value) ? `writable lists ${value.length} folders` : 'writable must be a list of folders',
      fix: `List 1-${max} folders relative to the workspace, such as ["docs/"]`,
    };
  }
  const normalized: string[] = [];
  for (const item of value) {
    const result = normalizeWritableFolder(item);
    if (!result.ok) return result;
    normalized.push(result.folder);
  }
  const folders = normalized.filter((folder, index) =>
    normalized.indexOf(folder) === index && !normalized.some((other) => other !== folder && folderWithin(folder, other)));
  return { ok: true, folders };
}

/** Whether every folder of `folders` is inside one of `within` (both normalized). */
export function foldersWithin(folders: readonly string[], within: readonly string[]): boolean {
  return folders.every((folder) => within.some((parent) => folderWithin(folder, parent)));
}
