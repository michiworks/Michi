import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

// General readers use the general_memories view. These statements deliberately operate on the underlying table.
const reviewed = [
  'memoryRepository.ts:SELECT MAX(row_id) AS n FROM memories', // Stable ids cover both audiences.
  'memoryRepository.ts:SELECT ${COLUMNS} FROM memories m WHERE m.id = ? AND m.owner_user_id = ?', // Owner Settings / writes.
  'memoryRepository.ts:SELECT ${COLUMNS} FROM memories m WHERE +m.owner_user_id = ?', // Versions follow the starting audience.
  "memoryRepository.ts:SELECT ${COLUMNS} FROM memories m WHERE ${where.join(' AND ')}", // Settings requires an audience.
  'memoryRepository.ts:SELECT ${STORED_COLUMNS} FROM memories m LEFT JOIN nodes n ON n.id = m.source_node_id', // Trusted or material, Companion only.
  "memoryRepository.ts:SELECT ${COLUMNS} FROM memories m WHERE m.owner_user_id = ? AND m.audience = 'companion'", // Renew a choice.
  "memoryRepository.ts:SELECT id FROM memories WHERE owner_user_id = ? AND source_node_id = ? AND origin = 'extracted'", // Leaving Learn erases both.
  'memoryRepository.ts:SELECT ${COLUMNS} FROM memories m WHERE m.owner_user_id = ? ORDER BY m.row_id', // Owner reset.
  "memoryRepository.ts:SELECT id, body, origin FROM memories WHERE owner_user_id = ? AND source_turn_id = ? AND status = 'active' AND audience = ?",
  "memoryRepository.ts:SELECT COUNT(*) AS n FROM memories WHERE owner_user_id = ? AND audience = 'companion' AND status = 'active'",
  'nativeMemoryImport.ts:FROM memories ORDER BY created_at, id LIMIT ?', // A Kiro database, not Michi's.
  'nativeMemoryImport.ts:SELECT 1 FROM memories m WHERE m.id = i.memory_id', // Check whether the imported copy exists.
];

test('new ordinary readers cannot bypass the general memory view unnoticed', () => {
  const directory = path.resolve(__dirname, '../src/services/memory');
  const pending = new Set(reviewed);
  for (const file of fs.readdirSync(directory).filter((name) => name.endsWith('.ts'))) {
    for (const line of fs.readFileSync(path.join(directory, file), 'utf8').split('\n')) {
      if (!/\b(?:from|join)\s+memories\b/i.test(line) || /DELETE FROM memories/i.test(line)) continue;
      const statement = [...pending].find((entry) => entry.startsWith(`${file}:`) && line.includes(entry.slice(file.length + 1)));
      assert.ok(statement, `${file}: ${line.trim()}`);
      pending.delete(statement);
    }
  }
  assert.deepEqual([...pending], []);
});
