import assert from 'node:assert/strict';
import test from 'node:test';
import type { ResultBundleV1 } from 'michi-shared';
import { createRunResultCollector, discoverRunWorkerTools, SUBMIT_AGENT_RESULT_TOOL } from '../src/agents/runs/runWorkerTools';
import { chatOwner, runOwner } from './helpers/owners';

const owner = runOwner('run-1', 'attempt-1');

function bundle(conclusion = 'done'): ResultBundleV1 {
  return {
    version: 1, status: 'completed', source: 'inferred',
    handoff: { conclusion, artifactsOrChanges: '', unresolvedIssues: '' },
    artifacts: [], resourceMutations: [], externalActions: [],
  };
}

test('submit_agent_result is discoverable only by Agent Run owners', () => {
  assert.deepEqual(discoverRunWorkerTools(owner), [SUBMIT_AGENT_RESULT_TOOL, 'external_list_tools', 'external_call_tool']);
  assert.deepEqual(discoverRunWorkerTools(chatOwner('node-1')), []);
  assert.throws(() => createRunResultCollector(chatOwner('node-1')), /only to Agent Run/);
});

test('structured submission wins, is source-normalized, and identical retries are idempotent', () => {
  const collector = createRunResultCollector(owner);
  const submitted = collector.submit(owner, bundle('structured'));
  assert.equal(submitted.source, 'submitted');
  assert.strictEqual(collector.submit(owner, bundle('structured')), submitted);
  assert.strictEqual(collector.finalize('fallback text'), submitted);
  assert.throws(() => collector.submit(owner, bundle('different')), /different Result Bundle/);
});

test('submission rejects wrong owners, malformed bundles, and secret-bearing payloads', () => {
  const collector = createRunResultCollector(owner);
  assert.throws(() => collector.submit(runOwner('run-1', 'attempt-2'), bundle()), /owner does not match/);
  assert.throws(() => collector.submit(runOwner('run-2', 'attempt-1'), bundle()), /owner does not match/);
  assert.throws(() => collector.submit(chatOwner('attempt-1'), bundle()), /owner does not match/);
  assert.throws(() => collector.submit(owner, { version: 1 }), /handoff/);
  assert.throws(() => collector.submit(owner, { ...bundle(), structuredResult: { apiKey: 'secret' } }), /secret-bearing fields/);
});

test('fallback inference includes recorded receipts, artifacts, change set, and usage', () => {
  const collector = createRunResultCollector(owner);
  collector.recordArtifact({ id: 'a1', name: 'report', kind: 'file', uri: 'artifact://a1', sha256: null, size: 12 });
  collector.recordResourceMutation({ id: 'm1', kind: 'file_write', summary: 'updated file', idempotencyKey: null, details: null });
  collector.recordExternalAction({ id: 'e1', kind: 'issue', summary: 'opened issue', idempotencyKey: 'k1', details: null, provider: 'tracker', externalId: '42' });
  collector.recordChangeSet({ baseCommit: 'abc', snapshotHash: 'a'.repeat(64), worktreeId: 'wt1', changedFiles: ['a.ts'], summary: 'one file changed', diffArtifactId: null });
  collector.addUsage({ inputTokens: 10, outputTokens: 4 });
  collector.addUsage({ inputTokens: 30, outputTokens: 6, cachedTokens: 20 });
  const result = collector.finalize('Final assistant answer');
  assert.equal(result.source, 'inferred');
  assert.equal(result.handoff.conclusion, 'Final assistant answer');
  assert.equal(result.artifacts.length, 1);
  assert.equal(result.resourceMutations.length, 1);
  assert.equal(result.externalActions.length, 1);
  assert.equal(result.changeSet?.worktreeId, 'wt1');
  assert.deepEqual(result.usage, { inputTokens: 40, outputTokens: 10, cachedTokens: 20 });
});

test('a submitted bundle carries the measured usage, not the one the worker wrote', () => {
  const submitted = () => {
    const collector = createRunResultCollector(owner);
    collector.submit(owner, { ...bundle('structured'), usage: { inputTokens: 1, outputTokens: 1 } });
    return collector;
  };
  const measured = submitted();
  measured.addUsage({ inputTokens: 120, outputTokens: 30 });
  const result = measured.finalize('fallback text');
  assert.equal(result.handoff.conclusion, 'structured');
  assert.deepEqual(result.usage, { inputTokens: 120, outputTokens: 30 });
  assert.equal(submitted().finalize('fallback text').usage, undefined, 'nothing measured: no usage');
});

test('only the execution host can attach a permission denial to the handoff', () => {
  const collector = createRunResultCollector(owner);
  collector.submit(owner, { ...bundle('structured'), permissionDenial: { tool: 'write', reason: 'worker supplied' } });
  assert.equal(collector.finalize('Done').permissionDenial, undefined);
});

test('submission fills what models leave out and still names a field it cannot fill', () => {
  const collector = createRunResultCollector(owner);
  const submitted = collector.submit(owner, {
    status: 'completed',
    handoff: { conclusion: 'Found it' },
    artifacts: [{ name: 'notes.md', uri: 'file:///tmp/notes.md' }],
    resourceMutations: [{ summary: 'edited a.ts' }],
  });
  assert.deepEqual(submitted.handoff, { conclusion: 'Found it', artifactsOrChanges: '', unresolvedIssues: '' });
  assert.deepEqual(submitted.artifacts, [{ id: 'artifact-1', name: 'notes.md', kind: 'unspecified', uri: 'file:///tmp/notes.md', sha256: null, size: null }]);
  assert.deepEqual(submitted.resourceMutations, [{ id: 'mutation-1', kind: 'unspecified', summary: 'edited a.ts', idempotencyKey: null, details: null }]);
  assert.deepEqual(submitted.externalActions, []);
  assert.throws(() => createRunResultCollector(owner).submit(owner, { status: 'completed', handoff: { conclusion: 'x' }, artifacts: [{ uri: 'a' }] }),
    /artifacts\[0\]\.name: must be a string/);
});
