import assert from 'node:assert/strict';
import test from 'node:test';
import { BUILTIN_DEVICE_SECRET } from './builtinAccess.js';
import { registerSkipTraceRoutes } from './skipTraceRoutes.js';

const KEY = 'tfy_test_key_do_not_leak';
const SECRET = BUILTIN_DEVICE_SECRET;

function memoryDb() {
  const docs = new Map();
  function ref(path) {
    return {
      id: path.split('/').pop(),
      async get() {
        if (!docs.has(path)) return { exists: false, id: path.split('/').pop(), data: () => undefined };
        return { exists: true, id: path.split('/').pop(), data: () => docs.get(path) };
      },
      async set(data, opts) {
        const prev = opts?.merge && docs.has(path) ? docs.get(path) : {};
        docs.set(path, { ...(prev || {}), ...data });
      },
      collection(name) {
        return collection(`${path}/${name}`);
      },
    };
  }
  function collection(path) {
    return { doc: (id) => ref(`${path}/${id}`) };
  }
  return { collection };
}

function fakeApp() {
  const routes = [];
  const add = (method, path, handler) => routes.push({ method, path, handler });
  return {
    get: (path, handler) => add('GET', path, handler),
    post: (path, handler) => add('POST', path, handler),
    async request(method, url, { headers = {}, body } = {}) {
      const path = url.split('?')[0];
      const hit = routes.find((r) => r.method === method && match(r.path, path));
      if (!hit) return { status: 404, json: { error: 'no route' } };
      const params = paramsOf(hit.path, path);
      let payload = body;
      if (typeof body === 'string') payload = body ? JSON.parse(body) : {};
      const req = { method, headers: lower(headers), body: payload || {}, params, query: {} };
      let status = 200;
      let json = null;
      const res = {
        status(code) { status = code; return this; },
        json(data) { json = data; return this; },
      };
      await hit.handler(req, res);
      return { status, json };
    },
  };
}

function lower(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers)) out[k.toLowerCase()] = v;
  return out;
}

function match(pattern, path) {
  const a = pattern.split('/');
  const b = path.split('/');
  if (a.length !== b.length) return false;
  return a.every((part, i) => part.startsWith(':') || part === b[i]);
}

function paramsOf(pattern, path) {
  const params = {};
  pattern.split('/').forEach((part, i) => {
    if (part.startsWith(':')) params[part.slice(1)] = path.split('/')[i];
  });
  return params;
}

function hitBody() {
  return {
    hit: true,
    credits_deducted: 5,
    persons: [{
      first_name: 'Jane',
      last_name: 'Doe',
      deceased: false,
      litigator: false,
      phones: [
        { number: '5415550100', type: 'Mobile', dnc: false, tcpa: false, carrier: 'T-MOBILE', rank: 1 },
        { number: '5415550101', type: 'Landline', dnc: true, tcpa: false, carrier: 'US CELLULAR', rank: 2 },
        { number: '5415550102', type: 'VoIP', dnc: false, tcpa: true, carrier: 'VONAGE', rank: 3 },
      ],
      emails: [{ email: 'jane.doe@example.com', rank: 1 }],
    }],
  };
}

function mockFetch() {
  const calls = [];
  const fn = async (url, init) => {
    if (String(url).includes('api.tracerfy.com')) throw new Error('live api.tracerfy.com call');
    calls.push({ url, init, body: JSON.parse(init.body) });
    return { ok: true, status: 200, async text() { return JSON.stringify(hitBody()); } };
  };
  fn.calls = calls;
  return fn;
}

async function withEnv(extra, fn) {
  const prev = {};
  for (const [k, v] of Object.entries(extra)) {
    prev[k] = process.env[k];
    if (v == null) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(prev)) {
      if (v == null) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

test('routes reject missing auth, stay off until enabled, and never echo the key', async () => {
  await withEnv({ TRACERFY_API_KEY: KEY, TRACERFY_ENABLED: 'false', TRACERFY_DAILY_SPEND_CAP_USD: '25' }, async () => {
    const fetchImpl = mockFetch();
    const original = globalThis.fetch;
    globalThis.fetch = async (url) => { throw new Error(`global fetch must not run: ${url}`); };
    const app = fakeApp();
    registerSkipTraceRoutes(app, memoryDb(), { fetchImpl });
    const auth = { 'x-lead-agent-secret': SECRET };
    try {
      const open = await app.request('POST', '/api/lead-agent/businesses/macrorei/leads/abc/skip-trace', { body: {} });
      assert.equal(open.status, 401);

      const status = await app.request('GET', '/api/lead-agent/businesses/macrorei/skip-trace/status', { headers: auth });
      assert.equal(status.status, 200);
      assert.equal(status.json.configured, true);
      assert.equal(status.json.enabled, false);
      assert.equal(status.json.estimates.missesFree, true);
      assert.equal(JSON.stringify(status.json).includes(KEY), false);

      const lead = { address: '1 Main St', city: 'Eugene', state: 'OR', zip: '97401', name: 'Jane Doe' };
      const blocked = await app.request('POST', '/api/lead-agent/businesses/macrorei/leads/lead-1/skip-trace', {
        headers: auth,
        body: { mode: 'instant', findOwner: true, lead },
      });
      assert.equal(blocked.status, 403);
      assert.match(blocked.json.error, /TRACERFY_ENABLED/);
      assert.equal(fetchImpl.calls.length, 0);

      process.env.TRACERFY_ENABLED = 'true';
      const traced = await app.request('POST', '/api/lead-agent/businesses/macrorei/leads/lead-1/skip-trace', {
        headers: auth,
        body: { mode: 'instant', findOwner: true, lead },
      });
      assert.equal(traced.status, 200, JSON.stringify(traced.json));
      assert.equal(traced.json.creditsDeducted, 5);
      assert.equal(traced.json.creditsTotal, 5);
      assert.equal(traced.json.spentTodayUsd, 0.1);
      assert.equal(traced.json.result.phones.filter((p) => p.blocked).length, 2);
      assert.equal(JSON.stringify(traced.json).includes(KEY), false);
      assert.equal(fetchImpl.calls[0].url, 'https://tracerfy.com/v1/api/trace/lookup/');
      assert.equal(fetchImpl.calls[0].init.headers.Authorization, `Bearer ${KEY}`);

      const again = await app.request('POST', '/api/lead-agent/businesses/macrorei/leads/skip-trace', {
        headers: auth,
        body: { leadIds: ['lead-1'] },
      });
      assert.equal(again.status, 200);
      assert.equal(again.json.results[0].skipped, 'already_traced');
      assert.equal(fetchImpl.calls.length, 1);

      delete process.env.TRACERFY_API_KEY;
      const gone = await app.request('POST', '/api/lead-agent/businesses/macrorei/leads/lead-2/skip-trace', {
        headers: auth,
        body: { lead: { address: '2 Main', city: 'Eugene', state: 'OR' } },
      });
      assert.equal(gone.status, 503);
      assert.equal(gone.json.error, 'skip tracing not configured');
      assert.equal(fetchImpl.calls.length, 1);
    } finally {
      globalThis.fetch = original;
    }
  });
});
