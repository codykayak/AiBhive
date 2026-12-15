import assert from 'node:assert/strict';
import test from 'node:test';
import { pendingEntries } from './phoneQueue.js';
import { executeSkipTrace, planTrace, splitPersonName, traceAddressFromLead } from './skipTrace.js';
import { BATCH_TRACE_PATH, traceLookup } from './tracerfyClient.js';

const KEY = 'tfy_test_key_do_not_leak';
const ENV = { TRACERFY_API_KEY: KEY, TRACERFY_ENABLED: 'true', TRACERFY_DAILY_SPEND_CAP_USD: '25' };

function normalHit(over = {}) {
  return {
    address: '1 Main St',
    city: 'Eugene',
    state: 'OR',
    first_name: 'Jane',
    last_name: 'Doe',
    primary_phone: '5415550100',
    primary_phone_type: 'Mobile',
    landline_1: '5415550199',
    email_1: 'jane.doe@example.com',
    relatives: [{
      first_name: 'John',
      last_name: 'Doe',
      phones: [{ number: '5415550200', type: 'Mobile', dnc: true, tcpa: false, carrier: 'VERIZON' }],
      emails: [{ email: 'john.doe@example.com' }],
    }],
    full_dataset: {
      phones: [
        { number: '5415550100', type: 'Mobile', dnc: false, tcpa: false, carrier: 'T-MOBILE USA INC.', rank: 1 },
        { number: '5415550101', type: 'Landline', dnc: true, tcpa: false, carrier: 'US CELLULAR', rank: 2 },
        { number: '5415550102', type: 'VoIP', dnc: false, tcpa: true, carrier: 'VONAGE', rank: 3 },
      ],
    },
    ...over,
  };
}

async function formFields(body) {
  const out = {};
  if (body && typeof body.entries === 'function') {
    for (const [key, value] of body.entries()) out[key] = String(value);
  }
  return out;
}

function jsonResponse(json, status = 200) {
  return {
    ok: status < 400,
    status,
    async text() { return JSON.stringify(json); },
  };
}

function mockFetch(hits = [normalHit()]) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const host = new URL(url).hostname;
    if (!host.endsWith('tracerfy.com') || host === 'api.tracerfy.com') throw new Error(`unexpected host ${host}`);
    const fields = init.body ? await formFields(init.body) : null;
    calls.push({ url, init, fields });
    if (url.endsWith(BATCH_TRACE_PATH)) {
      const type = fields?.trace_type;
      if (fields?.full_dataset) throw new Error('full_dataset must not be sent');
      return jsonResponse({
        queue_id: type === 'advanced' ? 2 : 1,
        status: 'pending',
        trace_type: type,
        credits_per_lead: type === 'advanced' ? 2 : 1,
      });
    }
    if (url.endsWith('/v1/api/queues/')) return jsonResponse([{ id: 1, pending: false }, { id: 2, pending: false }]);
    if (url.includes('/v1/api/queue/')) return jsonResponse(hits);
    throw new Error(`unexpected ${url}`);
  };
  fn.calls = calls;
  return fn;
}

const lead = { id: 'a', name: 'Jane Doe', address: '1 Main St', city: 'Eugene', state: 'OR', zip: '97401', status: 'new' };

test('address and name parsing choose normal or advanced', () => {
  assert.deepEqual(traceAddressFromLead({ propertyAddress: '1 Main St, Eugene, OR 97401' }), {
    address: '1 Main St', city: 'Eugene', state: 'OR', zip: '97401',
  });
  assert.deepEqual(splitPersonName('SMITH, JANE & 1'), { first: 'JANE', last: 'SMITH' });
  assert.equal(planTrace(lead).traceType, 'normal');
  assert.equal(planTrace({ id: 'b', address: '1 Main St', city: 'Eugene', state: 'OR' }).traceType, 'advanced');
  assert.equal(planTrace({ id: 'c', name: 'Jane Doe' }).skipped, 'invalid');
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
      () => traceLookup([{ address: '1 Main St', city: 'Eugene', state: 'OR' }], { apiKey: KEY, fetchImpl: async () => { throw new Error('must not fetch'); } }),
      /Instant lookup is disabled/,
    );
    assert.equal(live, 0);
  } finally {
    globalThis.fetch = original;
  }
});

test('disabled or missing key never calls Tracerfy', async () => {
  const fetchImpl = mockFetch();
  const missing = await executeSkipTrace([lead], { env: { TRACERFY_ENABLED: 'true' }, fetchImpl, dayKey: '2026-12-14' });
  assert.equal(missing.status, 503);
  assert.equal(missing.called, false);
  assert.equal(fetchImpl.calls.length, 0);
  const off = await executeSkipTrace([lead], {
    env: { TRACERFY_API_KEY: KEY, TRACERFY_ENABLED: 'false' },
    fetchImpl,
    dayKey: '2026-12-14',
  });
  assert.equal(off.status, 403);
  assert.equal(off.called, false);
});

test('named lead uses normal skip trace and blocks dnc and litigator numbers', async () => {
  const fetchImpl = mockFetch();
  const out = await executeSkipTrace([lead], { env: ENV, fetchImpl, dayKey: '2026-12-14' });
  assert.equal(out.called, true);
  assert.equal(out.pending, false);
  const posted = fetchImpl.calls.filter((call) => call.url.endsWith(BATCH_TRACE_PATH));
  assert.equal(posted.length, 1);
  assert.equal(posted[0].url, 'https://tracerfy.com/v1/api/trace/');
  assert.equal(posted[0].fields.trace_type, 'normal');
  assert.equal(posted[0].fields.first_name_column, 'first_name');
  assert.equal(posted[0].init.headers.Authorization, `Bearer ${KEY}`);
  const rows = JSON.parse(posted[0].fields.json_data);
  assert.equal(rows[0].first_name, 'Jane');
  assert.equal(rows[0].last_name, 'Doe');
  assert.equal(rows[0].mail_address, '1 Main St');
  assert.equal(out.creditsDeducted, 1);
  assert.equal(out.actualUsd, 0.02);
  const row = out.results[0];
  assert.equal(row.traceType, 'normal');
  assert.equal(row.phones.some((phone) => phone.dnc && phone.blocked), true);
  assert.equal(row.phones.some((phone) => phone.litigator && phone.blocked), true);
  assert.equal(row.relatives.length, 1);
  const queued = pendingEntries({ id: 'a', status: 'new', ...row.patch }).map((entry) => entry.phone);
  assert.deepEqual(queued, ['+15415550100']);
  assert.equal(queued.includes('+15415550200'), false);
  assert.equal(JSON.stringify(out).includes(KEY), false);
  assert.equal(fetchImpl.calls.some((call) => call.url.includes('/trace/lookup')), false);
});

test('address-only lead uses advanced skip trace at two credits', async () => {
  const fetchImpl = mockFetch([normalHit({ address: '9 Oak', city: 'Springfield', state: 'OR' })]);
  const unnamed = { id: 'estate', address: '9 Oak', city: 'Springfield', state: 'Oregon', zip: '97477', status: 'new' };
  const out = await executeSkipTrace([unnamed], { env: ENV, fetchImpl, dayKey: '2026-12-14' });
  const posted = fetchImpl.calls.find((call) => call.url.endsWith(BATCH_TRACE_PATH));
  assert.equal(posted.fields.trace_type, 'advanced');
  assert.equal(posted.fields.first_name_column, undefined);
  assert.equal(out.results[0].traceType, 'advanced');
  assert.equal(out.creditsDeducted, 2);
  assert.equal(out.actualUsd, 0.04);
  assert.equal(out.results[0].relatives[0].phones[0].blocked, true);
});

test('a still-pending queue is returned without billing', async () => {
  const fetchImpl = mockFetch();
  fetchImpl.calls;
  const original = fetchImpl;
  const pendingFetch = async (url, init) => {
    if (String(url).endsWith('/v1/api/queues/')) return jsonResponse([{ id: 1, pending: true }]);
    return original(url, init);
  };
  pendingFetch.calls = original.calls;
  const out = await executeSkipTrace([lead], {
    env: ENV,
    fetchImpl: pendingFetch,
    dayKey: '2026-12-14',
    timeoutMs: 0,
    intervalMs: 0,
    sleep: async () => {},
  });
  assert.equal(out.pending, true);
  assert.equal(out.results[0].pending, true);
  assert.equal(out.creditsDeducted, 0);
  assert.equal(out.results[0].patch, undefined);
});

test('already traced leads are not sent again unless forced', async () => {
  const fetchImpl = mockFetch();
  const traced = { ...lead, skipTrace: { tracedAt: '2026-12-01T00:00:00.000Z', hit: true, phones: [] } };
  const first = await executeSkipTrace([traced], { env: ENV, fetchImpl, dayKey: '2026-12-14' });
  assert.equal(first.called, false);
  assert.equal(first.results[0].skipped, 'already_traced');
  const forced = await executeSkipTrace([traced], { env: ENV, fetchImpl, dayKey: '2026-12-14', force: true });
  assert.equal(forced.called, true);
});

test('spend cap blocks advanced before Tracerfy is contacted', async () => {
  const fetchImpl = mockFetch();
  const unnamed = { id: 'a', address: '1 Main St', city: 'Eugene', state: 'OR' };
  const out = await executeSkipTrace([unnamed], {
    env: { ...ENV, TRACERFY_DAILY_SPEND_CAP_USD: '0.03' },
    fetchImpl,
    spend: { spendByDay: { '2026-12-14': { usd: 0, credits: 0 } }, creditsTotal: 0 },
    dayKey: '2026-12-14',
  });
  assert.equal(out.status, 402);
  assert.equal(out.called, false);
  assert.equal(fetchImpl.calls.length, 0);
});

test('a miss is not billed', async () => {
  const fetchImpl = mockFetch([]);
  const out = await executeSkipTrace([lead], { env: ENV, fetchImpl, dayKey: '2026-12-14' });
  assert.equal(out.results[0].hit, false);
  assert.equal(out.creditsDeducted, 0);
  assert.equal(out.actualUsd, 0);
});
