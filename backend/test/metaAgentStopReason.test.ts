import { KiroSignedOutError } from '../src/agents/kiro/kiroAuth';
import { KIRO_QUOTA_MARKERS } from 'michi-runtime/internal/adapters/kiro/kiroErrorMarkers';
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { classifyMetaAgentRunError, errorFirstLine, isSignInFailure, isWorkspaceDataFailure } from '../src/services/metaAgent/stopReason';

const classify = (error: string, runtimeId = 'claude') => {
  const { reason, message } = classifyMetaAgentRunError(error, { runtimeId, workspaceName: 'sample-notes' });
  return { reason, message };
};

describe('Meta agent stop reasons', () => {
  test('a CLI that is not installed names the runtime the error names', () => {
    assert.deepEqual(classify('codex binary not found. Tried: /usr/local/bin/codex, /home/u/.local/bin/codex. Install with: npm install -g @openai/codex, or set CODEX_CLI_BIN.'),
      { reason: 'runtime-missing', message: 'Codex is not installed on this computer' });
    assert.deepEqual(classify('claude binary not found. Tried: /usr/local/bin/claude. Install with: npm install -g @anthropic-ai/claude-code', 'codex'),
      { reason: 'runtime-missing', message: 'Claude is not installed on this computer' });
    assert.deepEqual(classify('kiro-cli not found (looked for /home/u/.local/bin/kiro-cli)', 'codex'),
      { reason: 'runtime-missing', message: 'Kiro is not installed on this computer' });
    assert.deepEqual(classify('spawn /home/u/.local/bin/kiro-cli ENOENT', 'kiro'),
      { reason: 'runtime-missing', message: 'Kiro is not installed on this computer' });
  });

  test('missing sign-in or API key, from each runtime\'s own message', () => {
    assert.deepEqual(classify('No claude auth found. Set ANTHROPIC_API_KEY, or run `claude /login`, or set CLAUDE_CODE_USE_BEDROCK=1 with AWS creds.'),
      { reason: 'signed-out', message: 'Claude is not signed in' });
    assert.deepEqual(classify('No Codex auth found. Expected /home/u/.codex/auth.json. Run `codex login` to authenticate.', 'claude'),
      { reason: 'signed-out', message: 'Codex is not signed in' });
    assert.deepEqual(classify('ExpiredTokenException: The security token included in the request is expired', 'kiro'),
      { reason: 'signed-out', message: 'Kiro is not signed in' });
    assert.deepEqual(classify('Invalid API key · Please run /login'), { reason: 'signed-out', message: 'Claude is not signed in' });
    assert.deepEqual(classify('Anthropic API key not configured', 'pi'), { reason: 'signed-out', message: 'Pi has no API key set up' });
  });

  test('credentials the provider rejected count as a sign-in failure', () => {
    assert.deepEqual(classify('Claude authentication failed. Refresh the CLI credentials and retry; the original session is retained.. Paused after 5 failed runs in a row.'),
      { reason: 'signed-out', message: 'Claude\'s credentials were rejected' });
    assert.deepEqual(classify('The model call failed: Claude authentication failed. Refresh the CLI credentials and retry.'),
      { reason: 'signed-out', message: 'Claude\'s credentials were rejected' });
    assert.equal(classify('403 The security token included in the request is expired').reason, 'signed-out');
    assert.equal(isSignInFailure('Claude authentication failed. Refresh the CLI credentials and retry. Paused after 6 failed runs in a row.'), true);
    assert.equal(isSignInFailure('No claude auth found. Set ANTHROPIC_API_KEY, or run `claude /login`.'), true);
    assert.equal(isSignInFailure('The model call failed: Claude\'s structured answer timed out after 180000 ms'), false);
    assert.equal(isSignInFailure('Claude AI usage limit reached|1761234567'), false);
    assert.equal(isSignInFailure(null), false);
  });

  test('AWS credential loading and export failures recover as sign-in failures', () => {
    for (const error of [
      'stream disconnected before completion: failed to load AWS credentials: AWS credential export command exited with exit status: 1',
      'AWS credential export command exited with exit status: 1',
      'API Error: Could not load AWS credentials · Could not load credentials from any providers. Check or refresh your AWS credentials and try again.',
      'AWS credentials unavailable. Refresh your credentials in your terminal, then retry.',
    ]) {
      assert.deepEqual(classify(error, 'codex'), { reason: 'signed-out', message: 'Codex could not load AWS credentials' });
      assert.equal(isSignInFailure(`${error}. Paused after 5 failed runs in a row.`), true);
    }
  });

  test('Kiro startup and Crew readiness failures surface as signed out', () => {
    assert.equal(classify(new KiroSignedOutError().message, 'kiro').reason, 'signed-out');
    assert.equal(classify('Kiro CLI setup or sign-in is required', 'crew').reason, 'signed-out');
  });

  test('names the configured runtime in stop messages, including an unknown id', () => {
    for (const [id, label] of [['crew', 'Kiro Crew'], ['antigravity', 'Antigravity'], ['custom', 'custom']]) {
      assert.equal(classify('429 Too Many Requests', id).message, `${label} reached its usage or rate limit`);
    }
  });

  test('usage and rate limits', () => {
    assert.deepEqual(classify('Claude AI usage limit reached|1761234567'), { reason: 'quota', message: 'Claude reached its usage or rate limit' });
    assert.equal(classify('You\'ve hit your usage limit. Upgrade to Pro or try again later.', 'codex').message, 'Codex reached its usage or rate limit');
    assert.equal(classify('MonthlyRequestCount limit reached', 'kiro').reason, 'quota');
    for (const marker of KIRO_QUOTA_MARKERS) assert.equal(classify(`Internal error: ${marker}Exceeded`, 'kiro').reason, 'quota', marker);
    assert.equal(classify('429 Too Many Requests', 'pi').reason, 'quota');
  });

  test('a batch the reader cannot read needs attention', () => {
    assert.deepEqual(classify('A pending maintenance source is no longer readable; progress retained'),
      { reason: 'needs-attention', message: 'A conversation in sample-notes could not be read' });
  });

  test('a write the workspace\'s stored conversations refuse is a workspace-data stop', () => {
    assert.deepEqual(classify('active tree must belong to the same workspace. Paused after 5 failed runs in a row.'),
      { reason: 'workspace-data', message: 'Conversation data in sample-notes is out of step' });
    for (const error of [
      'node parent and child must belong to the same tree',
      'tree t-1 root must belong to the same workspace and tree',
      'link edge endpoints must belong to the same tree',
      'node n-1 was replayed with different graph identity',
      'tree t-1 was replayed with a different root',
      'edge e-1 belongs to a different workspace',
      'graph prerequisite transaction did not materialize canonical rows',
    ]) assert.equal(classify(error).reason, 'workspace-data', error);
    assert.equal(isWorkspaceDataFailure('active tree must belong to the same workspace. Paused after 5 failed runs in a row.'), true);
    assert.equal(isWorkspaceDataFailure('Claude AI usage limit reached|1761234567'), false);
    assert.equal(isWorkspaceDataFailure(null), false);
  });

  test('anything else is reported by its first line, without the auto-pause suffix', () => {
    assert.deepEqual(classify('Maintenance plan has unfinished source decisions; progress retained. Paused after 5 failed runs in a row.'),
      { reason: 'other', message: 'Maintenance plan has unfinished source decisions; progress retained' });
    assert.deepEqual(classify('\n  The model refused\n    at stack (x.ts:1)'), { reason: 'other', message: 'The model refused' });
    assert.equal(classify('').message, 'The run stopped without an error message');
    assert.equal(errorFirstLine('x'.repeat(300)).length, 200);
  });
});
