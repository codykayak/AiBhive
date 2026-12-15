import assert from 'node:assert/strict';
import test from 'node:test';
import { loadTracerfyApiKeyFromSecretManager } from './tracerfySecret.js';

function jsonRes(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() { return typeof body === 'string' ? body : JSON.stringify(body); },
    async json() { return typeof body === 'string' ? JSON.parse(body) : body; },
  };
}

test('does not call Secret Manager outside Cloud Run', async () => {
  let calls = 0;
  const env = {};
  const result = await loadTracerfyApiKeyFromSecretManager({
    env,
    fetchImpl: async () => { calls += 1; throw new Error('network'); },
  });
  assert.equal(result.reason, 'not-cloud-run');
  assert.equal(calls, 0);
  assert.equal(env.TRACERFY_API_KEY, undefined);
});

test('loads TRACERFY_API_KEY from Secret Manager and enables tracing', async () => {
  const env = { K_SERVICE: 'aibhive', GOOGLE_CLOUD_PROJECT: 'project-c223f844-6371-4c3f-a0c' };
  const payload = Buffer.from('tfy-test-key', 'utf8').toString('base64');
  const urls = [];
  const result = await loadTracerfyApiKeyFromSecretManager({
    env,
    fetchImpl: async (url) => {
      urls.push(String(url));
      if (String(url).includes('/token')) return jsonRes(200, { access_token: 'ya29-test' });
      return jsonRes(200, { payload: { data: payload } });
    },
  });
  assert.equal(result.loaded, true);
  assert.equal(env.TRACERFY_API_KEY, 'tfy-test-key');
  assert.equal(env.TRACERFY_ENABLED, 'true');
  assert.equal(urls.some((u) => u.includes('secrets/TRACERFY_API_KEY/versions/latest:access')), true);
  assert.equal(urls.some((u) => u.includes('api.tracerfy.com') || u.includes('tracerfy.com/v1')), false);
});

test('missing secret does not throw or set the key', async () => {
  const env = { K_SERVICE: 'aibhive', GOOGLE_CLOUD_PROJECT: 'project-c223f844-6371-4c3f-a0c' };
  const result = await loadTracerfyApiKeyFromSecretManager({
    env,
    fetchImpl: async (url) => {
      if (String(url).includes('/token')) return jsonRes(200, { access_token: 'ya29-test' });
      return jsonRes(404, { error: { status: 'NOT_FOUND' } });
    },
  });
  assert.equal(result.loaded, false);
  assert.equal(result.reason, 'http-404');
  assert.equal(env.TRACERFY_API_KEY, undefined);
  assert.equal(env.TRACERFY_ENABLED, undefined);
});

test('does not override an explicit TRACERFY_ENABLED=false', async () => {
  const env = {
    K_SERVICE: 'aibhive',
    GOOGLE_CLOUD_PROJECT: 'p',
    TRACERFY_ENABLED: 'false',
  };
  const payload = Buffer.from('tfy-test-key', 'utf8').toString('base64');
  await loadTracerfyApiKeyFromSecretManager({
    env,
    fetchImpl: async (url) => {
      if (String(url).includes('/token')) return jsonRes(200, { access_token: 't' });
      return jsonRes(200, { payload: { data: payload } });
    },
  });
  assert.equal(env.TRACERFY_API_KEY, 'tfy-test-key');
  assert.equal(env.TRACERFY_ENABLED, 'false');
});

test('leaves an existing env key in place and does not call the network', async () => {
  let calls = 0;
  const env = { K_SERVICE: 'aibhive', TRACERFY_API_KEY: 'already' };
  const result = await loadTracerfyApiKeyFromSecretManager({
    env,
    fetchImpl: async () => { calls += 1; throw new Error('network'); },
  });
  assert.equal(result.reason, 'already-set');
  assert.equal(calls, 0);
  assert.equal(env.TRACERFY_API_KEY, 'already');
});
