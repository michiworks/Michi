import { normalizeRuntimeCatalog, type RuntimeCatalogResponse } from 'michi-shared';

// Origin-private files live on the machine running the renderer, including for SSH backends.
const DIRECTORY = 'runtime-catalog-v1';
export function supportsCatalogFiles(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function';
}

async function catalogFile(scope: string, create: boolean) {
  const root = await navigator.storage.getDirectory();
  const directory = await root.getDirectoryHandle(DIRECTORY, { create });
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(scope));
  const name = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return directory.getFileHandle(`${name}.json`, { create });
}

export async function readCatalogFile(scope: string): Promise<RuntimeCatalogResponse | undefined> {
  try {
    const file = await (await catalogFile(scope, false)).getFile();
    const raw = JSON.parse(await file.text());
    if (!Array.isArray(raw?.models) || !Array.isArray(raw.providers)) return;
    const catalog = normalizeRuntimeCatalog(raw);
    if (catalog.capabilities) return catalog;
  } catch { /* Missing or unreadable files fall back to discovery. */ }
}

export async function writeCatalogFile(scope: string, value: RuntimeCatalogResponse): Promise<void> {
  try {
    const stream = await (await catalogFile(scope, true)).createWritable();
    await stream.write(JSON.stringify(value));
    await stream.close();
  } catch { /* Private storage is best effort. */ }
}
