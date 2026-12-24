import assert from 'node:assert/strict';
import test from 'node:test';
import { executeFamilyTrace, familyCostPreview, planFamilyTrace } from './familyTrace.js';
import { ENHANCED_PATH, INSTANT_PATH } from './tracerfyClient.js';

const KEY = 'tfy_test_key_do_not_leak';
const ENV = { TRACERFY_API_KEY: KEY, TRACERFY_ENABLED: 'true', TRACERFY_DAILY_SPEND_CAP_USD: '10' };

function jsonResponse(json, status = 200) {
  return {
    ok: status < 400,
    status,
    async text() { return JSON.stringify(json); },
  };
}

function enhancedHit() {
  return {
    hit: true,
    credits_deducted: 15,
    persons: [{
      first_name: 'Jane',
      last_name: 'Doe',
      full_name: 'Jane Doe',
      age: '81',
      deceased: true,
      property_owner: true,
      phones: [{ number: '5415550100', type: 'Mobile', dnc: false, tcpa: false, carrier: 'T-MOBILE', rank: 1 }],
      emails: [{ email: 'jane.doe@example.com', rank: 1 }],
      address_history: [{ street: '9 Prior Rd', city: 'Eugene', state: 'OR', zip: '97401', rank: 1 }],
      relatives: [{
        first_name: 'John',
        last_name: 'Doe',
        full_name: 'John Doe',
        age: 54,
        phones: [{ number: '5415550200', type: 'Mobile', dnc: true, tcpa: false, carrier: 'VERIZON', rank: 1 }],
        emails: [{ email: 'john.doe@example.com', rank: 1 }],
      }],
    }],
    meta: { request_id: 'req_family' },
  };
}

test('family cost preview is $0.30 and free on miss', () => {
  const cost = familyCostPreview();
  assert.equal(cost.usdPerHit, 0.3);
  assert.equal(cost.credits, 15);
  assert.equal(cost.missesFree, true);
  assert.match(cost.label, /\$0\.30/);
});

test('named leads use specific-person enhanced lookup', () => {
  const planned = planFamilyTrace({ name: 'Jane Doe', address: '1 Main St', city: 'Eugene', state: 'OR', zip: '97401' });
  assert.equal(planned.record.find_owner, false);
  assert.equal(planned.record.first_name, 'Jane');
  assert.equal(planned.record.last_name, 'Doe');
});

test('address-only leads use find_owner enhanced lookup', () => {
  const planned = planFamilyTrace({ address: '1 Main St', city: 'Eugene', state: 'OR' });
  assert.equal(planned.record.find_owner, true);
  assert.equal(planned.record.first_name, undefined);
});

test('family trace calls enhanced lookup, parses relatives, and never hits instant', async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, init });
    if (String(url).includes(INSTANT_PATH) && !String(url).includes('/enhanced/')) {
      throw new Error(`instant lookup must not be called: ${url}`);
    }
    assert.equal(String(url), `https://tracerfy.com${ENHANCED_PATH}`);
    assert.equal(init.headers.Authorization, `Bearer ${KEY}`);
    return jsonResponse(enhancedHit());
  };
  const lead = { id: 'lead-1', name: 'Jane Doe', address: '1 Main St', city: 'Eugene', state: 'OR', zip: '97401' };
  const outcome = await executeFamilyTrace(lead, { env: ENV, fetchImpl, spend: {}, dayKey: '2026-12-24' });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.hit, true);
  assert.equal(outcome.creditsDeducted, 15);
  assert.equal(outcome.usd, 0.3);
  assert.equal(outcome.relatives.length, 1);
  assert.equal(outcome.relatives[0].name, 'John Doe');
  assert.equal(outcome.relatives[0].phones[0].dnc, true);
  assert.equal(outcome.deceased, true);
  assert.equal(outcome.ownerAge, '81');
  assert.equal(outcome.linkedAddresses[0].street, '9 Prior Rd');
  assert.equal(JSON.stringify(outcome).includes(KEY), false);
  assert.equal(calls.length, 1);
});

test('family miss deducts zero credits', async () => {
  const fetchImpl = async () => jsonResponse({ hit: false, credits_deducted: 0, persons: [] });
  const lead = { id: 'lead-2', address: '2 Main St', city: 'Eugene', state: 'OR' };
  const outcome = await executeFamilyTrace(lead, { env: ENV, fetchImpl, spend: {}, dayKey: '2026-12-24' });
  assert.equal(outcome.ok, true);
  assert.equal(outcome.hit, false);
  assert.equal(outcome.creditsDeducted, 0);
  assert.equal(outcome.usd, 0);
});

test('daily $10 cap blocks family trace before Tracerfy is contacted', async () => {
  let called = 0;
  const fetchImpl = async () => {
    called += 1;
    return jsonResponse(enhancedHit());
  };
  const lead = { id: 'lead-3', name: 'Jane Doe', address: '1 Main St', city: 'Eugene', state: 'OR' };
  const outcome = await executeFamilyTrace(lead, {
    env: ENV,
    fetchImpl,
    spend: { spendByDay: { '2026-12-24': { usd: 9.8, credits: 490 } } },
    dayKey: '2026-12-24',
  });
  assert.equal(outcome.status, 402);
  assert.equal(outcome.skipped, 'spend_cap');
  assert.equal(called, 0);
});

test('disabled tracerfy never calls enhanced lookup', async () => {
  let called = 0;
  const outcome = await executeFamilyTrace(
    { address: '1 Main St', city: 'Eugene', state: 'OR' },
    {
      env: { TRACERFY_API_KEY: KEY, TRACERFY_ENABLED: 'false' },
      fetchImpl: async () => {
        called += 1;
        return jsonResponse(enhancedHit());
      },
    },
  );
  assert.equal(outcome.status, 403);
  assert.equal(called, 0);
});
