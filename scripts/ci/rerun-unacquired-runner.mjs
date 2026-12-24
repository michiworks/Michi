// CI-only: re-run a build that GitHub cancelled because no hosted runner was
// free. Such a job ran nothing, so the same commit can pass on the next try.
// Any other failure, and any run a person cancelled, is left alone.
import { appendFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

// Counts every attempt of the run, including re-runs started by hand.
export const MAX_ATTEMPTS = 4;
const NOT_ACQUIRED = 'The job was not acquired by Runner';

/** Minutes to wait after a failed attempt; a shortage often outlasts one queue. */
export const waitMinutes = (attempt) => attempt * 10;

/** Why the run must not be re-run, or null when only runners were missing. */
async function reasonToLeaveAlone(api, runId, attempt) {
  const run = await api(`actions/runs/${runId}`);
  if (run.run_attempt !== attempt) return `attempt ${run.run_attempt} has already started`;
  if (run.status !== 'completed') return `the run is ${run.status}`;
  if (run.conclusion !== 'failure') return `the run ended as ${run.conclusion}`;

  const { jobs } = await api(`actions/runs/${runId}/attempts/${attempt}/jobs?per_page=100`);
  const failed = jobs.filter((job) => !['success', 'skipped'].includes(job.conclusion));
  if (failed.length === 0) return 'no failed job was found';
  for (const job of failed) {
    if (job.conclusion !== 'cancelled' || job.steps.length > 0) return `job "${job.name}" ran and ended as ${job.conclusion}`;
    // Other cancellations (a retired runner image, say) also run no step; only
    // the annotation tells them apart.
    const annotations = await api(`check-runs/${job.id}/annotations?per_page=100`);
    if (!annotations.some((a) => a.message.startsWith(NOT_ACQUIRED))) return `job "${job.name}" was cancelled for another reason`;
  }
  return null;
}

export async function rerunIfUnacquired({ api, runId, attempt, wait, log }) {
  const reason = await reasonToLeaveAlone(api, runId, attempt);
  if (reason) {
    log(`Not re-running: ${reason}.`);
    return 'left-alone';
  }
  if (attempt >= MAX_ATTEMPTS) {
    log(`Giving up: no runner was free in ${attempt} attempts. Re-run the build by hand later.`);
    return 'gave-up';
  }
  log(`No runner was free (attempt ${attempt} of ${MAX_ATTEMPTS}). Re-running in ${waitMinutes(attempt)} minutes.`);
  await wait(waitMinutes(attempt) * 60_000);

  // Someone may have re-run it by hand during the wait.
  const changed = await reasonToLeaveAlone(api, runId, attempt);
  if (changed) {
    log(`Not re-running: ${changed}.`);
    return 'left-alone';
  }
  await api(`actions/runs/${runId}/rerun-failed-jobs`, 'POST');
  log(`Started attempt ${attempt + 1}.`);
  return 'rerun';
}

function githubApi(repository, token) {
  return async (path, method = 'GET') => {
    const response = await fetch(`https://api.github.com/repos/${repository}/${path}`, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
      },
    });
    if (!response.ok) throw new Error(`${method} ${path}: HTTP ${response.status} ${await response.text()}`);
    const body = await response.text();
    return body ? JSON.parse(body) : null;
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_REPOSITORY, GITHUB_STEP_SUMMARY, GH_TOKEN, RUN_ID, RUN_ATTEMPT } = process.env;
  await rerunIfUnacquired({
    api: githubApi(GITHUB_REPOSITORY, GH_TOKEN),
    runId: Number(RUN_ID),
    attempt: Number(RUN_ATTEMPT),
    wait: sleep,
    log: (line) => {
      console.log(line);
      if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, `${line}\n\n`);
    },
  });
}
