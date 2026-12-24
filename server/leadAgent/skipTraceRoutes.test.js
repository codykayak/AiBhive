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
    address: '1 Main St',
    city: 'Eugene',
    state: 'OR',
    first_name: 'Jane',
    last_name: 'Doe',
    email_1: 'jane.doe@example.com',
    full_dataset: {
      phones: [
        { number: '5415550100', type: 'Mobile', dnc: false, tcpa: false, carrier: 'T-MOBILE', rank: 1 },
        { number: '5415550101', type: 'Landline', dnc: true, tcpa: false, carrier: 'US CELLULAR', rank: 2 },
        { number: '5415550102', type: 'VoIP', dnc: false, tcpa: true, carrier: 'VONAGE', rank: 3 },
      ],
    },
  };
}

function mockFetch() {
  const calls = [];
  const fn = async (url, init = {}) => {
    if (String(url).includes('api.tracerfy.com') || String(url).includes('/trace/lookup')) {
      throw new Error(`instant lookup must not be called: ${url}`);
    }
    const fields = {};
    if (init.body && typeof init.body.entries === 'function') {
      for (const [key, value] of init.body.entries()) fields[key] = String(value);
    }
    calls.push({ url, init, fields });
    if (String(url).endsWith('/v1/api/trace/')) {
      return { ok: true, status: 200, async text() { return JSON.stringify({ queue_id: 7, credits_per_lead: 1, trace_type: 'normal', status: 'pending' }); } };
    }
    if (String(url).endsWith('/v1/api/queues/')) {
      return { ok: true, status: 200, async text() { return JSON.stringify([{ id: 7, pending: false }]); } };
    }
    if (String(url).includes('/v1/api/queue/')) {
      return { ok: true, status: 200, async text() { return JSON.stringify([hitBody()]); } };
    }
    throw new Error(`unexpected ${url}`);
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
      assert.equal(traced.json.creditsDeducted, 1);
      assert.equal(traced.json.creditsTotal, 1);
      assert.equal(traced.json.spentTodayUsd, 0.02);
      assert.equal(traced.json.result.phones.filter((p) => p.blocked).length, 2);
      assert.equal(JSON.stringify(traced.json).includes(KEY), false);
      assert.equal(fetchImpl.calls[0].url, 'https://tracerfy.com/v1/api/trace/');
      assert.equal(fetchImpl.calls[0].fields.trace_type, 'normal');
      assert.equal(fetchImpl.calls[0].init.headers.Authorization, `Bearer ${KEY}`);

      const again = await app.request('POST', '/api/lead-agent/businesses/macrorei/leads/skip-trace', {
        headers: auth,
        body: { leadIds: ['lead-1'] },
      });
      assert.equal(again.status, 200);
      assert.equal(again.json.results[0].skipped, 'already_traced');
      assert.equal(fetchImpl.calls.length, 3);
      assert.equal(traced.json.product, 'normal');

      delete process.env.TRACERFY_API_KEY;
      const gone = await app.request('POST', '/api/lead-agent/businesses/macrorei/leads/lead-2/skip-trace', {
        headers: auth,
        body: { lead: { address: '2 Main', city: 'Eugene', state: 'OR' } },
      });
      assert.equal(gone.status, 503);
      assert.equal(gone.json.error, 'skip tracing not configured');
      assert.equal(fetchImpl.calls.length, 3);
    } finally {
      globalThis.fetch = original;
    }
  });
});

test('family skip-trace route uses enhanced lookup, respects cap, and stores relatives', async () => {
  await withEnv({ TRACERFY_API_KEY: KEY, TRACERFY_ENABLED: 'true', TRACERFY_DAILY_SPEND_CAP_USD: '10' }, async () => {
    const calls = [];
    const fetchImpl = async (url, init = {}) => {
      calls.push({ url, init });
      if (String(url).includes('/v1/api/trace/lookup/') && !String(url).includes('/enhanced/')) {
        throw new Error(`instant lookup must not be called: ${url}`);
      }
      if (String(url).endsWith('/v1/api/trace/enhanced/lookup/')) {
        return {
          ok: true,
          status: 200,
          async text() {
            return JSON.stringify({
              hit: true,
              credits_deducted: 15,
              persons: [{
                first_name: 'Jane',
                last_name: 'Doe',
                full_name: 'Jane Doe',
                age: '81',
                deceased: true,
                property_owner: true,
                phones: [{ number: '5415550100', type: 'Mobile', dnc: false, tcpa: false }],
                relatives: [{
                  first_name: 'John',
                  last_name: 'Doe',
                  full_name: 'John Doe',
                  age: 54,
                  phones: [{ number: '5415550200', type: 'Mobile', dnc: false, tcpa: false }],
                }],
              }],
            });
          },
        };
      }
      throw new Error(`unexpected ${url}`);
    };
    const app = fakeApp();
    registerSkipTraceRoutes(app, memoryDb(), { fetchImpl });
    const auth = { 'x-lead-agent-secret': SECRET };
    const traced = await app.request('POST', '/api/lead-agent/businesses/macrorei/leads/fam-1/skip-trace-family', {
      headers: auth,
      body: { lead: { name: 'Jane Doe', address: '1 Main St', city: 'Eugene', state: 'OR', zip: '97401' } },
    });
    assert.equal(traced.status, 200, JSON.stringify(traced.json));
    assert.equal(traced.json.product, 'enhanced');
    assert.equal(traced.json.creditsDeducted, 15);
    assert.equal(traced.json.relatives[0].name, 'John Doe');
    assert.equal(traced.json.cost.usdPerHit, 0.3);
    assert.equal(JSON.stringify(traced.json).includes(KEY), false);
    assert.equal(calls[0].url, 'https://tracerfy.com/v1/api/trace/enhanced/lookup/');
  });
});
