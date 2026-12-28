import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';

// macOS disks are case-insensitive: when two modules differ only by case
// (workflowStages.ts beside WorkflowStages.tsx), an import resolves to either
// one, so a build that passes on Linux fails on the Mac. Compare paths without
// the extension, since import specifiers leave it out.

const MODULE = /\.(?:[cm]?[jt]sx?)$/;

test('no two modules differ only by letter case', () => {
  const files = execFileSync('git', ['ls-files'], { encoding: 'utf8' }).split('\n').filter((file) => MODULE.test(file));
  const byKey = new Map();
  for (const file of files) {
    const stem = file.replace(MODULE, '');
    const key = stem.toLowerCase();
    if (!byKey.has(key)) byKey.set(key, new Set());
    byKey.get(key).add(stem);
  }
  const clashes = [...byKey.values()].filter((stems) => stems.size > 1).map((stems) => [...stems].join('  vs  '));
  assert.deepEqual(clashes, [], `Rename one of each pair:\n${clashes.map((c) => `  ${c}`).join('\n')}`);
});
