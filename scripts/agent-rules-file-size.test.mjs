import assert from 'node:assert/strict';
import test from 'node:test';
import { read } from './lib/agent-rules.mjs';

// The files that kept growing until they were split (2026-12-28). A ceiling
// leaves room for a fix, not for a feature: that goes where `instead` says.
// Lower a ceiling after moving code out; do not raise one to make room.
const CEILINGS = [
  { file: 'frontend/src/components/terminal/TPane.tsx', lines: 2400, instead: 'a hook or component beside it; scroll and reading position live in usePaneTranscriptScroll.ts' },
  { file: 'frontend/src/state/workspacePersistence.ts', lines: 3100, instead: 'workspacePersistenceRows.ts, workspacePersistenceConfirmations.ts or workspacePersistenceDelta.ts' },
  { file: 'backend/src/routes/michi.ts', lines: 1850, instead: 'a service; what opening a session does lives in services/nodeSessionEnsure.ts' },
];

for (const { file, lines, instead } of CEILINGS) {
  test(`${file} stays within ${lines} lines`, () => {
    const count = read(file).trimEnd().split('\n').length;
    assert.ok(count <= lines, `${file} has ${count} lines, over ${lines}. Put the new code in ${instead}.`);
  });
}
