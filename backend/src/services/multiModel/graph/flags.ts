/**
 * Workflow plans (plan v2) are off unless MICHI_WORKFLOW_PLANS is on or 1;
 * off or 0 turns them off. They stay off by default until clients that
 * render a v2 run have shipped: an older client counts a proposed v2 run as
 * running. MICHI_DISABLE_MULTI_MODEL=1, the kill switch of every plan, wins.
 * Read at call time so tests can toggle it.
 */
export function workflowPlansEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.MICHI_DISABLE_MULTI_MODEL === '1') return false;
  const value = env.MICHI_WORKFLOW_PLANS?.trim().toLowerCase();
  return value === 'on' || value === '1';
}
