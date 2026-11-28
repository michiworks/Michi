import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const { addLoopbackNoProxy } = createRequire(import.meta.url)('./loopbackNoProxy.cjs');

test('outside Codex\'s network proxy the proxy settings are left alone', () => {
  const env = { HTTPS_PROXY: 'http://corp:3128', NO_PROXY: '.corp' };
  assert.equal(addLoopbackNoProxy(env), false);
  assert.deepEqual(env, { HTTPS_PROXY: 'http://corp:3128', NO_PROXY: '.corp' });
});

test('behind it, loopback joins NO_PROXY and no_proxy once, after what was listed', () => {
  const env = { CODEX_NETWORK_PROXY_ACTIVE: '1', NO_PROXY: '', no_proxy: 'internal, localhost' };
  assert.equal(addLoopbackNoProxy(env), true);
  assert.equal(env.NO_PROXY, '127.0.0.1,localhost,::1');
  assert.equal(env.no_proxy, 'internal,localhost,127.0.0.1,::1');
  addLoopbackNoProxy(env);
  assert.equal(env.no_proxy, 'internal,localhost,127.0.0.1,::1');
});
