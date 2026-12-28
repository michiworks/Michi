import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { MAX_ATTEMPTS, rerunIfUnacquired, waitMinutes } from './ci/rerun-unacquired-runner.mjs';

// Messages copied from real runs of Build Signed DMG.
const NO_RUNNER = 'The job was not acquired by Runner of type hosted even after multiple attempts';
const QUEUE_NOTICE = 'Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.';
const BROWNOUT = '"This job failed because of a scheduled macOS 14 runner image brownout."';

const unacquired = { name: 'build', conclusion: 'cancelled', steps: [], messages: [NO_RUNNER, QUEUE_NOTICE] };

async function decide({ attempt = 1, jobs = [unacquired], run = {}, afterWait = {} } = {}) {
  const state = { run_attempt: attempt, status: 'completed', conclusion: 'failure', ...run };
  const calls = [];
  const waits = [];
  const api = async (path, method = 'GET') => {
    if (method === 'POST') return void calls.push(path);
    if (path === 'actions/runs/7') return state;
    if (path.startsWith(`actions/runs/7/attempts/${attempt}/jobs`)) return { jobs: jobs.map((job, id) => ({ id, ...job })) };
    const check = path.match(/^check-runs\/(\d+)\/annotations/);
    if (check) return jobs[check[1]].messages.map((message) => ({ message }));
    throw new Error(`unexpected request: ${path}`);
  };
  const wait = async (ms) => {
    waits.push(ms / 60_000);
    Object.assign(state, afterWait);
  };
  const result = await rerunIfUnacquired({ api, runId: 7, attempt, wait, log: () => {} });
  return { result, calls, waits };
}

test('re-runs a build that never got a runner, waiting longer each time', async () => {
  for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt += 1) {
    const r = await decide({ attempt });
    assert.equal(r.result, 'rerun');
    assert.deepEqual(r.calls, ['actions/runs/7/rerun-failed-jobs']);
    assert.deepEqual(r.waits, [attempt * 10]);
  }
});

test('gives up at the attempt limit', async () => {
  const r = await decide({ attempt: MAX_ATTEMPTS });
  assert.equal(r.result, 'gave-up');
  assert.deepEqual(r.calls, []);
});

for (const [name, input] of [
  ['a real build, signing or notarization failure', { jobs: [{ name: 'build', conclusion: 'failure', steps: [{}], messages: ['Process completed with exit code 134.', QUEUE_NOTICE] }] }],
  ['a run cancelled by hand', { run: { conclusion: 'cancelled' } }],
  ['a job cancelled partway', { jobs: [{ ...unacquired, steps: [{}] }] }],
  ['a job cancelled in the queue for another reason', { jobs: [{ ...unacquired, messages: [BROWNOUT] }] }],
  ['a real failure beside a job without a runner', { jobs: [unacquired, { name: 'other', conclusion: 'failure', steps: [{}], messages: [] }] }],
]) {
  test(`leaves ${name} alone`, async () => {
    const r = await decide(input);
    assert.equal(r.result, 'left-alone');
    assert.deepEqual(r.calls, []);
    assert.deepEqual(r.waits, []);
  });
}

test('does not start another attempt when someone re-ran it during the wait', async () => {
  const r = await decide({ afterWait: { run_attempt: 2, status: 'queued', conclusion: null } });
  assert.equal(r.result, 'left-alone');
  assert.deepEqual(r.calls, []);
});

test('workflow follows the DMG build off macOS and outlasts the longest wait; test is registered', () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const buildName = read('../.github/workflows/build-dmg.yml').match(/^name: (.+)$/m)[1];
  const workflow = read('../.github/workflows/rerun-unacquired-build.yml');
  assert.ok(workflow.includes(`workflows: [${buildName}]`));
  assert.match(workflow, /runs-on: ubuntu-latest/);
  assert.ok(Number(workflow.match(/timeout-minutes: (\d+)/)[1]) > waitMinutes(MAX_ATTEMPTS - 1));
  const pkg = JSON.parse(read('../package.json'));
  assert.ok(pkg.scripts['test:contracts'].split(' ').includes('scripts/ci-rerun-unacquired-runner.test.mjs'));
});
