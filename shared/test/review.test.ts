import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { computeReviewVerdict, isCrId, isReviewReadStale, reviewDraftTarget, reviewSourceKey, type ReviewFinding } from '../src/index';

const anchor = { path: 'a.ts', side: 'new' as const, startLine: 1, endLine: 1, lineText: 'x', contextBefore: [], contextAfter: [] };
const finding = (id: string, severity: ReviewFinding['severity'], confidence: ReviewFinding['confidence']): ReviewFinding =>
  ({ id, path: 'a.ts', anchor, severity, confidence, title: id, detail: '' });

describe('computeReviewVerdict', () => {
  test('a verified blocker means rework, a verified should-fix means fix', () => {
    assert.deepEqual(computeReviewVerdict([finding('b', 'block', 'verified'), finding('s', 'should', 'verified')]), { verdict: 'rework', because: ['b'] });
    assert.deepEqual(computeReviewVerdict([finding('s', 'should', 'verified')]), { verdict: 'fix', because: ['s'] });
  });

  test('likely findings and nits never hold the change back', () => {
    assert.equal(computeReviewVerdict([finding('b', 'block', 'likely'), finding('n', 'nit', 'verified')]).verdict, 'ship');
  });

  test('a finding that is no longer open stops counting', () => {
    assert.equal(computeReviewVerdict([finding('s', 'should', 'verified')], () => false).verdict, 'ship');
  });
});

describe('review sources and drafts', () => {
  test('source keys name the source and, for a CR, the revisions compared', () => {
    assert.equal(reviewSourceKey({ kind: 'cr', crId: 'CR-1', pair: { from: 'base', to: 3 } }), 'cr:CR-1:base..3');
    assert.equal(reviewSourceKey({ kind: 'worktree', workspaceId: 'w', against: 'HEAD' }), 'worktree:w:HEAD');
  });

  test('CR ids are checked before they reach a tool argument', () => {
    assert.equal(isCrId('CR-246813579'), true);
    assert.equal(isCrId('CR-1; rm'), false);
    assert.equal(isCrId(42), false);
  });

  test('every draft kind has one target', () => {
    assert.equal(reviewDraftTarget('reply'), 'cr');
    assert.equal(reviewDraftTarget('desc'), 'cr');
    assert.equal(reviewDraftTarget('fix'), 'michi');
    assert.equal(reviewDraftTarget('apply'), 'local');
  });
});

describe('isReviewReadStale', () => {
  test('a later revision makes a CR read stale', () => {
    assert.equal(isReviewReadStale({ revision: 3 }, { latestRevision: 4 }), true);
    assert.equal(isReviewReadStale({ revision: 3 }, { latestRevision: 3 }), false);
  });

  test('a source without revisions compares the diffs read', () => {
    assert.equal(isReviewReadStale({ diffHash: 'a' }, { diffHash: 'b' }), true);
    assert.equal(isReviewReadStale({ diffHash: 'a' }, { diffHash: 'a' }), false);
    assert.equal(isReviewReadStale({}, {}), false);
  });
});
