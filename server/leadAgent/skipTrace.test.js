import assert from 'node:assert/strict';
import test from 'node:test';
import { pendingEntries } from './phoneQueue.js';
import { executeSkipTrace, splitPersonName, traceAddressFromLead } from './skipTrace.js';
import { traceLookup, tracerfyUrl } from './tracerfyClient.js';

const KEY = 'tfy_test_key_do_not_leak';

function hitBody(over = {}) {
  return {
    address: '1 Main St',
    city: 'Eugene',
    state: 'OR',
    zip: '97401',
    find_owner: true,
    hit: true,
    credits_deducted: 5,
    persons: [
      {
        first_name: 'Jane',
        last_name: 'Doe',
        full_name: 'Jane Doe',
        deceased: false,
        litigator: false,
        phones: [
          { number: '5415550100', type: 'Mobile', dnc: false, tcpa: false, carrier: 'T-MOBILE USA INC.', rank: 1 },
          { number: '5415550101', type: 'Landline', dnc: true, tcpa: false, carrier: 'US CELLULAR', rank: 2 },
          { number: '5415550102', type: 'VoIP', dnc: false, tcpa: true, carrier: 'VONAGE', rank: 3 },
        ],
        emails: [{ email: 'jane.doe@example.com', rank: 1 }],
      },
    ],
    meta: { request_id: 'req_test' },
    ...over,
  };
}

function mockFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    const host = new URL(url).hostname;
    if (host === 'api.tracerfy.com' || host.endsWith('tracerfy.com') === false) {
      throw new Error(`unexpected host ${host}`);
    }
    calls.push({ url, init, body: JSON.parse(init.body) });
    const payload = await handler({ url, body: JSON.parse(init.body), calls });
    return {
      ok: payload.status ? payload.status < 400 : true,
      status: payload.status || 200,
      async text() {
        return JSON.stringify(payload.json ?? payload);
      },
    };
  };
  fn.calls = calls;
  return fn;
}

test('address and name parsing', () => {
  assert.deepEqual(traceAddressFromLead({ propertyAddress: '1 Main St, Eugene, OR 97401' }), {
    address: '1 Main St', city: 'Eugene', state: 'OR', zip: '97401',
  });
  assert.deepEqual(splitPersonName('SMITH, JANE & 1'), { first: 'JANE', last: 'SMITH' });
  assert.equal(tracerfyUrl('instant'), 'https://tracerfy.com/v1/api/trace/lookup/');
  assert.equal(tracerfyUrl('enhanced'), 'https://tracerfy.com/v1/api/trace/enhanced/lookup/');
});

test('traceLookup does not call the network unless a fetch implementation is passed', async () => {
  const original = globalThis.fetch;
  let live = 0;
  globalThis.fetch = async (url) => {
    live += 1;
    throw new Error(`live fetch ${url}`);
  };
  try {
    await assert.rejects(
      () => traceLookup([{ address: '1 Main St', city: 'Eugene', state: 'OR' }], { apiKey: KEY }),
      /skip tracing not configured/,
    );
    assert.equal(live, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test('disabled or missing key never calls Tracerfy', async () => {
  const fetchImpl = mockFetch(async () => hitBody());
  const lead = { id: 'a', address: '1 Main St', city: 'Eugene', state: 'OR', zip: '97401' };
  const missing = await executeSkipTrace([lead], { env: { TRACERFY_ENABLED: 'true' }, fetchImpl, dayKey: '2026-12-14' });
  assert.equal(missing.status, 503);
  assert.equal(missing.error, 'skip tracing not configured');
  assert.equal(missing.called, false);
  assert.equal(fetchImpl.calls.length, 0);

  const off = await executeSkipTrace([lead], {
    env: { TRACERFY_API_KEY: KEY, TRACERFY_ENABLED: 'false' },
    fetchImpl,
    dayKey: '2026-12-14',
  });
  assert.equal(off.status, 403);
  assert.equal(off.called, false);
  assert.equal(fetchImpl.calls.length, 0);
});

test('instant trace stores phones, blocks dnc and litigator, and keeps relatives off the queue', async () => {
  const fetchImpl = mockFetch(async () => ({ json: hitBody() }));
  const lead = { id: 'a', name: 'Jane Doe', address: '1 Main St', city: 'Eugene', state: 'OR', zip: '97401', status: 'new' };
  const out = await executeSkipTrace([lead], {
    env: { TRACERFY_API_KEY: KEY, TRACERFY_ENABLED: 'true', TRACERFY_DAILY_SPEND_CAP_USD: '25' },
    fetchImpl,
    dayKey: '2026-12-14',
    mode: 'instant',
    findOwner: true,
  });
  assert.equal(out.called, true);
  assert.equal(fetchImpl.calls.length, 1);
  assert.equal(fetchImpl.calls[0].url, 'https://tracerfy.com/v1/api/trace/lookup/');
  assert.equal(fetchImpl.calls[0].init.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(fetchImpl.calls[0].body.find_owner, true);
  assert.equal(out.creditsDeducted, 5);
  const row = out.results[0];
  assert.equal(row.phones.length, 3);
  assert.equal(row.phones[1].blocked, true);
  assert.equal(row.phones[1].dnc, true);
  assert.equal(row.phones[2].blocked, true);
  assert.equal(row.phones[2].litigator, true);
  const queued = pendingEntries({ id: 'a', status: 'new', ...row.patch }).map((e) => e.phone);
  assert.deepEqual(queued, ['+15415550100']);
  assert.equal(JSON.stringify(out).includes(KEY), false);
});

test('already traced leads are not sent again unless forced', async () => {
  const fetchImpl = mockFetch(async () => ({ json: hitBody() }));
  const lead = {
    id: 'a',
    address: '1 Main St',
    city: 'Eugene',
    state: 'OR',
    skipTrace: { tracedAt: '2026-12-01T00:00:00.000Z', hit: true, phones: [] },
  };
  const env = { TRACERFY_API_KEY: KEY, TRACERFY_ENABLED: 'true' };
  const first = await executeSkipTrace([lead], { env, fetchImpl, dayKey: '2026-12-14' });
  assert.equal(first.called, false);
  assert.equal(first.results[0].skipped, 'already_traced');
  const forced = await executeSkipTrace([lead], { env, fetchImpl, dayKey: '2026-12-14', force: true });
  assert.equal(forced.called, true);
  assert.equal(fetchImpl.calls.length, 1);
});

test('enhanced mode uses the relatives endpoint and does not queue relative phones', async () => {
  const fetchImpl = mockFetch(async () => ({
    json: hitBody({
      credits_deducted: 15,
      persons: [{
        ...hitBody().persons[0],
        deceased: true,
        relatives: [{
          first_name: 'John',
          last_name: 'Doe',
          full_name: 'John Doe',
          deceased: false,
          phones: [{ number: '5415550200', type: 'Mobile', dnc: true, tcpa: false, carrier: 'VERIZON', rank: 1 }],
          emails: [{ email: 'john.doe@example.com', rank: 1 }],
          rank: 1,
        }],
      }],
    }),
  }));
  const lead = { id: 'estate', address: '9 Oak', city: 'Springfield', state: 'Oregon', zip: '97477', status: 'new' };
  const out = await executeSkipTrace([lead], {
    env: { TRACERFY_API_KEY: KEY, TRACERFY_ENABLED: 'true' },
    fetchImpl,
    mode: 'enhanced',
    dayKey: '2026-12-14',
  });
  assert.equal(fetchImpl.calls[0].url, 'https://tracerfy.com/v1/api/trace/enhanced/lookup/');
  assert.equal(out.results[0].deceased, true);
  assert.equal(out.results[0].relatives.length, 1);
  assert.equal(out.results[0].relatives[0].phones[0].blocked, true);
  const queued = pendingEntries({ id: 'estate', status: 'new', ...out.results[0].patch }).map((e) => e.key);
  assert.equal(queued.includes('5415550200'), false);
  assert.equal(out.creditsDeducted, 15);
  assert.equal(out.actualUsd, 0.3);
});

test('spend cap blocks the call before Tracerfy is contacted', async () => {
  const fetchImpl = mockFetch(async () => ({ json: hitBody() }));
  const lead = { id: 'a', address: '1 Main St', city: 'Eugene', state: 'OR' };
  const out = await executeSkipTrace([lead], {
    env: { TRACERFY_API_KEY: KEY, TRACERFY_ENABLED: 'true', TRACERFY_DAILY_SPEND_CAP_USD: '0.05' },
    fetchImpl,
    spend: { spendByDay: { '2026-12-14': { usd: 0, credits: 0 } }, creditsTotal: 0 },
    dayKey: '2026-12-14',
  });
  assert.equal(out.status, 402);
  assert.equal(out.called, false);
  assert.equal(fetchImpl.calls.length, 0);
});

test('named lookup sends first and last name', async () => {
  const fetchImpl = mockFetch(async () => ({ json: hitBody({ find_owner: false, credits_deducted: 0, hit: false, persons: [] }) }));
  const lead = { id: 'n', name: 'Jane Doe', address: '1 Main St', city: 'Eugene', state: 'OR' };
  await executeSkipTrace([lead], {
    env: { TRACERFY_API_KEY: KEY, TRACERFY_ENABLED: 'true' },
    fetchImpl,
    findOwner: false,
    dayKey: '2026-12-14',
  });
  assert.equal(fetchImpl.calls[0].body.find_owner, false);
  assert.equal(fetchImpl.calls[0].body.first_name, 'Jane');
  assert.equal(fetchImpl.calls[0].body.last_name, 'Doe');
});

test('batch lookup sends at most 15 records per Tracerfy call', async () => {
  const fetchImpl = mockFetch(async ({ body }) => ({
    json: {
      credits_deducted: (Array.isArray(body) ? body.length : 1) * 5,
      results: (Array.isArray(body) ? body : [body]).map(() => hitBody()),
    },
  }));
  const leads = Array.from({ length: 16 }, (_, i) => ({
    id: `l${i}`,
    address: `${i} Main St`,
    city: 'Eugene',
    state: 'OR',
    zip: '97401',
    status: 'new',
  }));
  const out = await executeSkipTrace(leads, {
    env: { TRACERFY_API_KEY: KEY, TRACERFY_ENABLED: 'true', TRACERFY_DAILY_SPEND_CAP_USD: '100' },
    fetchImpl,
    dayKey: '2026-12-14',
  });
  assert.equal(fetchImpl.calls.length, 2);
  assert.equal(Array.isArray(fetchImpl.calls[0].body), true);
  assert.equal(fetchImpl.calls[0].body.length, 15);
  assert.equal(fetchImpl.calls[1].body.address, '15 Main St');
  assert.equal(out.results.filter((r) => r.ok).length, 16);
  assert.equal(out.results.every((r) => !String(JSON.stringify(r)).includes('api.tracerfy.com')), true);
});
