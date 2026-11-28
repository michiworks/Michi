import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRunAwsProfileCheck } from '../src/services/runAwsProfiles';

test('a Run reads AWS with a profile of the AWS config whose role says ReadOnly, checked once until the config changes', async t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'run-aws-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const awsConfig = path.join(dir, 'config');
  writeFileSync(awsConfig, '[default]\n[profile audit]\n[profile admin]\n[profile offline]\n[sso-session private]\n');
  let clock = 0;
  let offline = true;
  let hosted = false;
  const lookup = t.mock.fn(async (name: string) => {
    if (name === 'offline' && offline) throw new Error('expired');
    const role = name === 'admin' ? 'Admin' : 'TeamReadOnly';
    return { Account: '123456789012', Arn: `arn:aws:sts::123456789012:assumed-role/${role}/session` };
  });
  const check = createRunAwsProfileCheck({ awsConfig, lookup, now: () => clock, hosted: () => hosted });
  assert.deepEqual(await Promise.all(['audit', 'audit', 'admin', 'offline', 'private', 'missing', '--bad'].map(check)),
    [true, true, false, false, false, false, false]);
  assert.deepEqual(lookup.mock.calls.map(call => call.arguments[0]).sort(), ['admin', 'audit', 'offline']);

  // A check that could not run is tried again after a minute; the others stand.
  offline = false;
  assert.equal(await check('offline'), false);
  clock = 60_000;
  assert.equal(await check('offline'), true);
  assert.equal(await check('audit'), true);
  assert.equal(lookup.mock.callCount(), 4);

  writeFileSync(awsConfig, '[profile audit]\n');
  assert.equal(await check('admin'), false);
  assert.equal(await check('audit'), true);
  assert.equal(lookup.mock.callCount(), 5);
  hosted = true;
  assert.equal(await check('audit'), false);
});
