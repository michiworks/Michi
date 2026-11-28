import assert from 'node:assert/strict';
import { test } from 'node:test';
import { replaceWorkflowRole } from '../src/index';

const SCRIPT = [
  '// review loop',
  'export const meta = {',
  "  name: 'review-loop',",
  "  description: 'drafts, then reviews',",
  '  agents: {',
  "    author:   { runtime: 'claude', model: 'claude-opus-5-5', access: 'write', executor: 'thread' },",
  "    codexRev: { runtime: 'codex', model: 'gpt-6.1-sol', effort: 'high', tier: 'ultrafast', access: 'read-only' },",
  "    kiroRev:  { taskClass: 'review', access: 'read-only' },",
  '    /* a comment } with a brace */',
  "    'quoted-role': {",
  '      runtime: "pi",',
  '      provider: "google",',
  '      model: "gemini-3.1-pro",',
  '    },',
  '  },',
  "  phases: [{ title: 'Draft', agents: ['author'] }],",
  '}',
  "const plan = { agents: { author: { runtime: 'not-meta' } } };",
].join('\n');

const lineOf = (script: string, role: string) => script.split('\n').find((line) => line.trimStart().startsWith(`${role}:`));

test('a model swap rewrites only that role\'s entries, in place', () => {
  const out = replaceWorkflowRole(SCRIPT, 'author', { runtimeId: 'claude', providerId: null, modelId: 'claude-sonnet-5' });
  assert.ok(out);
  assert.equal(lineOf(out, 'author'), "    author:   { runtime: 'claude', model: 'claude-sonnet-5', access: 'write', executor: 'thread' },");
  const changed = out.split('\n').filter((line, index) => line !== SCRIPT.split('\n')[index]);
  assert.equal(changed.length, 1, 'one line changed');
  assert.ok(out.endsWith("const plan = { agents: { author: { runtime: 'not-meta' } } };"), 'only meta is read');
});

test('another runtime drops the old one\'s effort and tier; a picked effort is written', () => {
  const out = replaceWorkflowRole(SCRIPT, 'codexRev', { runtimeId: 'kiro', modelId: 'claude-sonnet-5' });
  assert.equal(lineOf(out!, 'codexRev'), "    codexRev: { runtime: 'kiro', model: 'claude-sonnet-5', access: 'read-only' },");
  const kept = replaceWorkflowRole(SCRIPT, 'codexRev', { runtimeId: 'codex', modelId: 'gpt-6.1' });
  assert.equal(lineOf(kept!, 'codexRev'), "    codexRev: { runtime: 'codex', model: 'gpt-6.1', effort: 'high', tier: 'ultrafast', access: 'read-only' },");
  const effort = replaceWorkflowRole(SCRIPT, 'codexRev', { runtimeId: 'codex', modelId: 'gpt-6.1', reasoning: 'low' });
  assert.equal(lineOf(effort!, 'codexRev'), "    codexRev: { runtime: 'codex', model: 'gpt-6.1', effort: 'low', tier: 'ultrafast', access: 'read-only' },");
});

test('a role named by a policy rule is written out where the rule was', () => {
  const out = replaceWorkflowRole(SCRIPT, 'kiroRev', { runtimeId: 'pi', providerId: 'google', modelId: 'gemini-3.1-pro' });
  assert.equal(lineOf(out!, 'kiroRev'), "    kiroRev:  { runtime: 'pi', provider: 'google', model: 'gemini-3.1-pro', access: 'read-only' },");
});

test('a quoted, multi-line role keeps its quotes; entries the pick has none for go with their comma', () => {
  const out = replaceWorkflowRole(SCRIPT, 'quoted-role', { runtimeId: 'codex', providerId: null, modelId: null });
  assert.ok(out);
  assert.match(out, /'quoted-role': \{\n {6}runtime: "codex",\n {4}\},/);
  const trailing = replaceWorkflowRole("export const meta = { agents: { a: { access: 'read-only', runtime: 'x', model: 'm' } } }", 'a', { runtimeId: 'y' });
  assert.equal(trailing, "export const meta = { agents: { a: { access: 'read-only', runtime: 'y' } } }");
  const two = replaceWorkflowRole("export const meta = { agents: { a: { runtime: 'x', provider: 'p', model: 'm' } } }", 'a', { runtimeId: 'y' });
  assert.equal(two, "export const meta = { agents: { a: { runtime: 'y' } } }");
});

test('null for a script without a plain meta, or without the role', () => {
  assert.equal(replaceWorkflowRole('const meta = {}', 'a', { runtimeId: 'x' }), null);
  assert.equal(replaceWorkflowRole(SCRIPT, 'missing', { runtimeId: 'x' }), null);
  assert.equal(replaceWorkflowRole("export const meta = { agents: { a: { runtime: 'x'", 'a', { runtimeId: 'y' }), null);
});
