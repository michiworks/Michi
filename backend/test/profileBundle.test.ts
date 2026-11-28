/**
 * Profile bundles (services/profileBundle, routes/profileBundle.ts): an
 * export encrypted with a passphrase, a preview that writes nothing, and an
 * import that merges settings, memory, skills, delegation, workspace
 * instructions, scheduled jobs (paused) and Companion settings into this
 * Michi, matching workspaces by name and making empty ones for the rest.
 * Importing the same bundle twice changes nothing the second time.
 */
import assert from 'node:assert/strict';
import express from 'express';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { after, before, beforeEach, test } from 'node:test';
import type { ProfileBundleEnvelope, ProfileBundlePreview, ProfileImportResult, ProfileSectionPlan } from 'michi-shared';
import { setupProfileBundleRoutes } from '../src/routes/profileBundle';
import { LOCAL_AGENT_OWNER_ID } from '../src/services/agentOwner';
import { getCompanionSettings, patchCompanionSettings } from '../src/services/companion/settings';
import { closeDb, getDb, initDb } from '../src/services/db';
import { readDelegationPolicy, writeDelegationPolicy } from '../src/services/delegationPolicies';
import { saveWorkspace } from '../src/services/dbRepository';
import { createMemory, getMemory, importCarriedMemories } from '../src/services/memory/memoryService';
import { readPrefs, writePrefs } from '../src/services/prefsConfig';
import { collectProfile } from '../src/services/profileBundle/collect';
import { openProfileBundle, parseEnvelope, sealProfileBundle } from '../src/services/profileBundle/crypto';
import { ProfileBundleError } from '../src/services/profileBundle/errors';
import { ScheduledJobsRepository } from '../src/services/scheduledJobs/repository';
import { skillLibraryRoot } from '../src/services/skills/paths';
import { offerUiTokenToParent } from '../src/services/uiToken';

const OWNER = LOCAL_AGENT_OWNER_ID;
const PASS = 'correct horse battery';
const FAST = { logN: 10, r: 8, p: 1 };
const POLICY = {
  enabled: true,
  nativeSubagents: 'prompt',
  profiles: { quick: { runtimeId: 'claude', modelId: 'sonnet' } },
  rules: [{ taskClass: 'investigation', profile: 'quick', access: 'read_only', when: 'Delegate read-only investigations' }],
};

let server: Server | undefined;
let base = '';
let prefsWritten = 0;

async function call<T>(route: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; body: T }> {
  const response = await fetch(`${base}${route}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json() as T };
}

const section = (plans: ProfileSectionPlan[], id: string) => {
  const found = plans.find((plan) => plan.id === id);
  assert.ok(found, `section ${id}`);
  return found;
};

function writeSkill(name: string, body: string): void {
  const dir = path.join(skillLibraryRoot(), name);
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\ndescription: ${body}\n---\n\n${body}\n`);
  fs.writeFileSync(path.join(dir, 'scripts', 'run.sh'), 'echo hi\n');
}

function job(workspaceId: string, name: string): void {
  new ScheduledJobsRepository().insertJob({
    id: `job-${name}`, ownerUserId: null, workspaceId, name, prompt: `Do ${name}`, schedule: { kind: 'every', everySeconds: 3600 },
    runtimeId: 'claude', providerId: null, modelId: null, reasoning: null, permissionMode: 'trust', sessionMode: 'fresh',
    persistentNodeId: null, notify: true, enabled: true, autoPaused: false, consecutiveFailures: 0, timeoutSeconds: 600,
    nextRunAt: Date.now() + 3_600_000, lastRunAt: null, lastStatus: null, lastError: null, createdAt: 1, updatedAt: 1,
  });
}

/** This Michi with one of everything a bundle carries. */
function seed(): void {
  saveWorkspace({ id: 'ws-alpha', name: 'Alpha', created_at: 1, updated_at: 1 });
  saveWorkspace({ id: 'ws-empty', name: 'Nothing here', created_at: 1, updated_at: 1 });
  createMemory({ ownerUserId: OWNER }, { scope: { kind: 'user' }, kind: 'preference', body: 'Reply in Chinese', origin: 'explicit', status: 'active' });
  createMemory({ ownerUserId: OWNER }, { scope: { kind: 'workspace', workspaceId: 'ws-alpha' }, kind: 'convention', body: 'Alpha uses worktrees', origin: 'extracted', status: 'active', keywords: ['git'] });
  assert.equal(writeDelegationPolicy(OWNER, { scope: 'user' }, POLICY, null).ok, true);
  getDb().prepare('INSERT INTO meta_agent_workspace_instructions (workspace_id, owner_user_id, text, revision, updated_at) VALUES (?, ?, ?, 1, 1)')
    .run('ws-alpha', OWNER, 'Keep pages short');
  job('ws-alpha', 'nightly');
  writePrefs({ terminalPalette: 'forest', userInstructions: 'Be brief', machineOnlyExample: true });
  writeSkill('carry-me', 'A skill to carry');
}

/** A new machine: nothing of the above. */
function wipe(): void {
  getDb().exec(`DELETE FROM memories; DELETE FROM delegation_policies; DELETE FROM meta_agent_workspace_instructions;
    DELETE FROM scheduled_jobs; DELETE FROM workspaces;`);
  writePrefs({ terminalPalette: 'slate', userInstructions: '', machineOnlyExample: false });
  fs.rmSync(skillLibraryRoot(), { recursive: true, force: true });
}

before(async () => {
  const app = express();
  app.use(express.json({ limit: '50mb' }));
  app.use('/api', setupProfileBundleRoutes({ onPrefsWritten: () => { prefsWritten += 1; } }));
  server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server!.once('listening', resolve));
  base = `http://127.0.0.1:${(server!.address() as AddressInfo).port}/api`;
});

after(async () => {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  closeDb();
});

beforeEach(() => {
  delete process.env.MICHI_CLOUD;
  closeDb();
  process.env.MICHI_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'michi-profile-bundle-'));
  initDb();
  fs.rmSync(skillLibraryRoot(), { recursive: true, force: true });
  prefsWritten = 0;
});

test('a sealed bundle opens only with its passphrase, and no field of the file can be changed', async () => {
  const envelope = await sealProfileBundle({ hello: 'world' }, PASS, { kdf: FAST });
  assert.deepEqual(await openProfileBundle(envelope, PASS), { hello: 'world' });
  assert.deepEqual(await openProfileBundle(JSON.stringify(envelope), PASS), { hello: 'world' });
  const code = async (raw: unknown, pass = PASS) => {
    try { await openProfileBundle(raw, pass); return 'opened'; } catch (error) { return (error as ProfileBundleError).code; }
  };
  assert.equal(await code(envelope, 'wrong horse battery'), 'wrong_passphrase');
  assert.equal(await code({ ...envelope, createdAt: envelope.createdAt + 1 }), 'wrong_passphrase');
  assert.equal(await code({ ...envelope, kdf: { ...envelope.kdf, logN: 11 } }), 'wrong_passphrase');
  assert.equal(await code({ ...envelope, kdf: { ...envelope.kdf, logN: 22 } }), 'invalid_file', 'a work factor that would take gigabytes is refused');
  assert.equal(await code({ ...envelope, version: 2 }), 'unsupported_version');
  assert.equal(await code('not json'), 'invalid_file');
  assert.equal(await code({ format: 'something-else' }), 'invalid_file');
  await assert.rejects(sealProfileBundle({}, 'short'), (error: unknown) => (error as ProfileBundleError).code === 'weak_passphrase');
  // Only `data` is secret; nothing else in the file says what is in it.
  assert.deepEqual(Object.keys(parseEnvelope(envelope)).sort(), ['cipher', 'createdAt', 'data', 'format', 'kdf', 'version']);
});

test('an export leaves out machine state, the assistant\'s workspace and workspaces nothing refers to', () => {
  seed();
  saveWorkspace({ id: 'ws-assistant', name: 'Michi assistant', created_at: 1, updated_at: 1, settings: JSON.stringify({ system: 'assistant' }) });
  const payload = collectProfile({ ownerUserId: OWNER, cloud: false });
  assert.deepEqual(payload.workspaces.map((workspace) => workspace.name), ['Alpha']);
  assert.equal(payload.sections.prefs!.terminalPalette, 'forest');
  assert.equal('machineOnlyExample' in payload.sections.prefs!, false, 'a runtime that needs a CLI on this machine stays here');
  assert.equal('claudeConfigDir' in payload.sections.agent!, false);
  assert.deepEqual(payload.sections.memory!.items.map((item) => item.body).sort(), ['Alpha uses worktrees', 'Reply in Chinese']);
  assert.deepEqual(payload.sections.skills!.items.map((skill) => [skill.name, skill.files.map((file) => file.path)]),
    [['carry-me', ['SKILL.md', 'scripts/run.sh']]]);
  assert.equal(payload.sections.scheduledJobs!.items[0].name, 'nightly');
});

test('export, preview and import carry a setup to a new Michi; the same bundle again changes nothing', async () => {
  seed();
  const exported = await call<ProfileBundleEnvelope>('/profile-bundle/export', { passphrase: PASS });
  assert.equal(exported.status, 200);
  assert.equal(exported.body.format, 'michi-profile');
  wipe();

  const wrong = await call<{ error: string }>('/profile-bundle/preview', { bundle: exported.body, passphrase: 'not the one!' });
  assert.deepEqual([wrong.status, wrong.body.error], [400, 'wrong_passphrase']);

  const preview = await call<ProfileBundlePreview>('/profile-bundle/preview', { bundle: exported.body, passphrase: PASS });
  assert.equal(preview.status, 200);
  const plans = preview.body.sections;
  assert.equal(section(plans, 'memory').add, 2);
  assert.deepEqual(section(plans, 'memory').notes, [{ code: 'workspaces_created', count: 1, names: ['Alpha'] }]);
  assert.equal(section(plans, 'skills').add, 1);
  assert.equal(section(plans, 'delegation').add, 1);
  assert.equal(section(plans, 'instructions').add, 1);
  assert.equal(section(plans, 'scheduledJobs').add, 1);
  assert.ok(section(plans, 'scheduledJobs').notes.some((note) => note.code === 'jobs_paused'));
  assert.ok(section(plans, 'prefs').update >= 2);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM workspaces').get()!.n, 0, 'a preview writes nothing');

  const imported = await call<ProfileImportResult>('/profile-bundle/import', {
    bundle: exported.body, passphrase: PASS, sections: ['prefs', 'agent', 'memory', 'skills', 'delegation', 'instructions', 'scheduledJobs', 'companion'],
  });
  assert.equal(imported.status, 200);
  assert.deepEqual(imported.body.failed, []);
  assert.equal(imported.body.reload, true);
  assert.equal(prefsWritten, 1);

  const workspaces = getDb().prepare('SELECT id, name FROM workspaces').all() as Array<{ id: string; name: string }>;
  assert.deepEqual(workspaces.map((row) => row.name), ['Alpha'], 'one empty workspace holds what belongs to Alpha');
  const alpha = workspaces[0].id;
  const rows = (sql: string, ...params: Array<string | number>) => (getDb().prepare(sql).all(...params) as object[]).map((row) => ({ ...row }));
  const memories = rows('SELECT body, workspace_id, source_node_id, keywords FROM memories ORDER BY body');
  assert.deepEqual(memories, [
    { body: 'Alpha uses worktrees', workspace_id: alpha, source_node_id: null, keywords: 'git' },
    { body: 'Reply in Chinese', workspace_id: null, source_node_id: null, keywords: '' },
  ]);
  const jobs = rows('SELECT name, workspace_id, enabled, next_run_at FROM scheduled_jobs');
  assert.deepEqual(jobs, [{ name: 'nightly', workspace_id: alpha, enabled: 0, next_run_at: null }], 'a carried job waits to be turned on');
  assert.equal(readDelegationPolicy(OWNER, { scope: 'user' })?.rules[0].taskClass, 'investigation');
  assert.equal((getDb().prepare('SELECT text FROM meta_agent_workspace_instructions WHERE workspace_id = ?').get(alpha) as { text: string }).text, 'Keep pages short');
  assert.equal(fs.readFileSync(path.join(skillLibraryRoot(), 'carry-me', 'scripts', 'run.sh'), 'utf8'), 'echo hi\n');
  assert.equal(readPrefs()!.terminalPalette, 'forest');
  assert.equal(readPrefs()!.userInstructions, 'Be brief');
  assert.equal(readPrefs()!.machineOnlyExample, undefined, 'an unknown preference is never stored');

  const again = await call<ProfileImportResult>('/profile-bundle/import', {
    bundle: exported.body, passphrase: PASS, sections: ['prefs', 'memory', 'skills', 'delegation', 'instructions', 'scheduledJobs'],
  });
  assert.equal(again.status, 200);
  for (const plan of again.body.sections) assert.equal(plan.add + plan.update, 0, `${plan.id} adds nothing the second time`);
  assert.equal(again.body.reload, false);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM workspaces').get()!.n, 1);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM memories').get()!.n, 2);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM scheduled_jobs').get()!.n, 1);
});

test('a workspace of the same name is used as it is; a skill of the same name and other files stays as this Michi has it', async () => {
  seed();
  const exported = await call<ProfileBundleEnvelope>('/profile-bundle/export', { passphrase: PASS });
  wipe();
  saveWorkspace({ id: 'ws-here', name: 'ALPHA ', created_at: 1, updated_at: 1 });
  writeSkill('carry-me', 'This machine wrote its own');

  const preview = await call<ProfileBundlePreview>('/profile-bundle/preview', { bundle: exported.body, passphrase: PASS });
  assert.deepEqual(section(preview.body.sections, 'memory').notes, []);
  assert.deepEqual(section(preview.body.sections, 'skills').notes, [{ code: 'skills_kept', count: 1, names: ['carry-me'] }]);

  const imported = await call<ProfileImportResult>('/profile-bundle/import', { bundle: exported.body, passphrase: PASS, sections: ['memory', 'skills', 'scheduledJobs'] });
  assert.deepEqual(imported.body.failed, []);
  assert.deepEqual((getDb().prepare('SELECT id FROM workspaces').all() as Array<{ id: string }>).map((row) => row.id), ['ws-here']);
  assert.equal((getDb().prepare("SELECT workspace_id FROM memories WHERE body = 'Alpha uses worktrees'").get() as { workspace_id: string }).workspace_id, 'ws-here');
  assert.match(fs.readFileSync(path.join(skillLibraryRoot(), 'carry-me', 'SKILL.md'), 'utf8'), /This machine wrote its own/);
  // Sections not chosen are not written.
  assert.equal(readDelegationPolicy(OWNER, { scope: 'user' }), null);
});

test('Companion settings come back whole, through the same validation as Settings', async () => {
  patchCompanionSettings({ displayName: 'Pip' });
  const exported = await call<ProfileBundleEnvelope>('/profile-bundle/export', { passphrase: PASS });
  patchCompanionSettings({ displayName: 'Michi' });
  const preview = await call<ProfileBundlePreview>('/profile-bundle/preview', { bundle: exported.body, passphrase: PASS });
  assert.equal(section(preview.body.sections, 'companion').update, 1);
  const imported = await call<ProfileImportResult>('/profile-bundle/import', { bundle: exported.body, passphrase: PASS, sections: ['companion'] });
  assert.deepEqual(imported.body.failed, []);
  assert.equal(getCompanionSettings().displayName, 'Pip');
});

test('a crafted bundle cannot slip an unchecked SKILL.md in, and a carried job asks at most to be trusted', async () => {
  saveWorkspace({ id: 'ws-alpha', name: 'Alpha', created_at: 1, updated_at: 1 });
  const b64 = (text: string) => Buffer.from(text).toString('base64');
  const good = b64('---\nname: sly\ndescription: Looks fine\n---\n\nFine\n');
  const longName = `${'n'.repeat(130)}`;
  const crafted = await sealProfileBundle({
    app: 'michi', kind: 'profile', payloadVersion: 1, exportedAt: 1, source: { appVersion: null },
    workspaces: [{ ref: 'w1', name: 'Alpha', backend: 'kiro', archived: false }],
    sections: {
      skills: { items: [
        { name: 'sly', enabled: true, files: [{ path: 'SKILL.md', data: good }, { path: './SKILL.md', data: b64('not a skill file at all') }] },
        { name: 'escape', enabled: true, files: [{ path: 'SKILL.md', data: b64('---\nname: escape\ndescription: x\n---\n') }, { path: 'a/../../outside.txt', data: b64('x') }] },
        { name: 'quiet', enabled: false, files: [{ path: 'SKILL.md', data: b64('---\nname: quiet\ndescription: Off where it came from\n---\n') }] },
      ] },
      scheduledJobs: { items: [{
        workspaceRef: 'w1', name: longName, prompt: 'Run', schedule: { kind: 'every', everySeconds: 3600 }, runtimeId: null, providerId: null,
        modelId: null, reasoning: null, permissionMode: 'yolo', sessionMode: 'fresh', visibility: 'workspace', notify: true, timeoutSeconds: 10 ** 9,
      }] },
    },
  }, PASS, { kdf: FAST });
  const imported = await call<ProfileImportResult>('/profile-bundle/import', { bundle: crafted, passphrase: PASS, sections: ['skills', 'scheduledJobs'] });
  assert.deepEqual(imported.body.failed, []);
  assert.deepEqual([section(imported.body.sections, 'skills').add, section(imported.body.sections, 'skills').skip], [1, 2]);
  assert.deepEqual(fs.readdirSync(skillLibraryRoot()), ['quiet'], 'no staging folder is left behind');
  assert.equal(fs.existsSync(path.join(skillLibraryRoot(), '..', 'outside.txt')), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(skillLibraryRoot(), '..', 'skills-state.json'), 'utf8')).library.quiet.enabled, false);
  const job = getDb().prepare('SELECT name, permission_mode, timeout_seconds, enabled FROM scheduled_jobs').get() as Record<string, unknown>;
  assert.deepEqual({ ...job }, { name: 'n'.repeat(120), permission_mode: 'trust', timeout_seconds: 24 * 3600, enabled: 0 });
  const again = await call<ProfileImportResult>('/profile-bundle/import', { bundle: crafted, passphrase: PASS, sections: ['scheduledJobs'] });
  assert.equal(section(again.body.sections, 'scheduledJobs').same, 1, 'a name longer than a job keeps is compared as stored');
});

test('a memory corrected here does not come back in its old words', async () => {
  seed();
  const exported = await call<ProfileBundleEnvelope>('/profile-bundle/export', { passphrase: PASS });
  getDb().prepare("UPDATE memories SET status = 'superseded' WHERE body = 'Reply in Chinese'").run();
  const preview = await call<ProfileBundlePreview>('/profile-bundle/preview', { bundle: exported.body, passphrase: PASS });
  assert.deepEqual([section(preview.body.sections, 'memory').add, section(preview.body.sections, 'memory').same], [0, 2]);
});

test('in cloud mode an export holds only the signed-in owner\'s memory and workspaces, and no prefs, skills or Companion', () => {
  process.env.MICHI_CLOUD = '1';
  try {
    saveWorkspace({ id: 'ws-u1', name: 'Mine', created_at: 1, updated_at: 1, owner_user_id: 'u1' });
    saveWorkspace({ id: 'ws-u2', name: 'Theirs', created_at: 1, updated_at: 1, owner_user_id: 'u2' });
    createMemory({ ownerUserId: 'u1' }, { scope: { kind: 'workspace', workspaceId: 'ws-u1' }, kind: 'fact', body: 'mine', origin: 'explicit', status: 'active' });
    createMemory({ ownerUserId: 'u2' }, { scope: { kind: 'workspace', workspaceId: 'ws-u2' }, kind: 'fact', body: 'theirs', origin: 'explicit', status: 'active' });
    const payload = collectProfile({ ownerUserId: 'u1', userId: 'u1', cloud: true });
    assert.deepEqual(payload.sections.memory!.items.map((item) => item.body), ['mine']);
    assert.deepEqual(payload.workspaces.map((workspace) => workspace.ref), ['ws-u1']);
    assert.equal(payload.sections.prefs, undefined);
    assert.equal(payload.sections.skills, undefined);
    assert.equal(payload.sections.companion, undefined);
  } finally {
    delete process.env.MICHI_CLOUD;
  }
});

// Last: once the app holds the UI token, this process keeps asking for it.
test('only Michi\'s UI may export or import a bundle: an agent\'s request without the UI token is refused', async () => {
  seed();
  let token = '';
  offerUiTokenToParent({ send: (message) => { token = (message as { token: string }).token; return true; } });
  const refused = await call<{ error: string }>('/profile-bundle/export', { passphrase: PASS });
  assert.deepEqual([refused.status, refused.body.error], [403, 'ui_token_required']);
  const importRefused = await call<{ error: string }>('/profile-bundle/import', { bundle: {}, passphrase: PASS, sections: ['memory'] });
  assert.equal(importRefused.status, 403);
  const allowed = await call<ProfileBundleEnvelope>('/profile-bundle/export', { passphrase: PASS }, { 'x-michi-ui-token': token });
  assert.equal(allowed.status, 200);
});


test('a carried memory colliding with another owner’s id gets a fresh id', () => {
  const original = createMemory({ ownerUserId: 'other-owner' }, {
    scope: { kind: 'user' }, kind: 'preference', body: 'Keep the original', origin: 'explicit', status: 'active',
  });
  const result = importCarriedMemories(OWNER, [{
    id: original.id, workspaceId: null, kind: 'preference', body: 'New owner’s note', origin: 'explicit',
    sourceRisk: null, keywords: [], topic: null, eventAt: null, observedAt: null, validUntil: null, createdAt: null,
  }]);
  assert.equal(result.invalid, 0);
  assert.equal(result.added.length, 1);
  assert.notEqual(result.added[0].id, original.id);
  assert.equal(getMemory({ ownerUserId: 'other-owner' }, original.id).body, 'Keep the original');
  assert.equal(getMemory({ ownerUserId: OWNER }, result.added[0].id).body, 'New owner’s note');
});
