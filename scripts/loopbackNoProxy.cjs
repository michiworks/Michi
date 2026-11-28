'use strict';
// Codex runs an Agent Run's commands behind its network proxy on Linux (CODEX_NETWORK_PROXY_ACTIVE). It sets
// HTTP(S)_PROXY and NODE_USE_ENV_PROXY=1 and forces NO_PROXY empty, so a test's own request to a server it
// started on 127.0.0.1 goes to the proxy, which refuses local addresses and stops the command. In that sandbox
// loopback is the Run's own network namespace: sent directly, a request reaches only what the test started.
// Required for its effect by the test preloads and configs; outside Codex's proxy it changes nothing.
const LOOPBACK = ['127.0.0.1', 'localhost', '::1'];

function addLoopbackNoProxy(env = process.env) {
  if (!env.CODEX_NETWORK_PROXY_ACTIVE) return false;
  for (const key of ['NO_PROXY', 'no_proxy']) {
    const listed = (env[key] ?? '').split(',').map((entry) => entry.trim()).filter(Boolean);
    env[key] = [...new Set([...listed, ...LOOPBACK])].join(',');
  }
  return true;
}

addLoopbackNoProxy();
module.exports = { addLoopbackNoProxy };
