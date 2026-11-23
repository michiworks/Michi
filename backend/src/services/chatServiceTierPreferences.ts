import type { DatabaseSync } from 'node:sqlite';
import { isServiceTierId } from 'michi-shared';

function preferenceKey(userId?: string | null): string | null {
  if (process.env.MICHI_CLOUD === '1') return userId ? `chat_service_tier:user:${userId}` : null;
  return 'chat_service_tier:desktop';
}

/** New chats snapshot this choice; existing chats keep their own tier. */
export function readDefaultChatServiceTier(db: DatabaseSync, userId?: string | null): string | null {
  const key = preferenceKey(userId);
  if (!key) return null;
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as { value: string } | undefined;
  return isServiceTierId(row?.value) ? row.value : null;
}

export function writeDefaultChatServiceTier(db: DatabaseSync, tier: string | null, userId?: string | null): void {
  const key = preferenceKey(userId);
  if (!key) throw new Error('Speed preferences require an authenticated owner');
  if (tier === null) db.prepare('DELETE FROM meta WHERE key = ?').run(key);
  else db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)').run(key, tier);
}
