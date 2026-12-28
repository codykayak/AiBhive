import assert from 'node:assert/strict';
import test from 'node:test';
import { applyDistressScore, distressBand, scoreDistress, sortByDistress } from './distressScore.js';
import { filterUnifiedLeads } from './filters.js';

const NOW = new Date('2026-12-28T12:00:00.000Z');

test('lis pendens + absentee + high LTV scores at the top of the 0-100 range', () => {
  const scored = scoreDistress(
    {
      foreclosureStage: 'lis pendens',
      lastFilingAt: '2026-05-01',
      ltv: 95,
      codeViolations: ['roof', 'trash'],
      absenteeOwner: true,
      mailState: 'GA',
      state: 'SC',
      market: 'south_carolina',
    },
    NOW,
  );
  assert.ok(scored.distressScore >= 80, `score ${scored.distressScore}`);
  assert.equal(scored.distressBand, 'red');
  assert.match(scored.distressReason, /lis pendens/);
});

test('tax delinquency alone stays below a pre-foreclosure notice', () => {
  const tax = scoreDistress({ taxDelinquent: true, foreclosureStage: 'tax delinquency' }, NOW);
  const pre = scoreDistress({ foreclosureStage: 'pre-foreclosure' }, NOW);
  assert.ok(pre.distressScore > tax.distressScore);
  assert.match(tax.distressReason, /tax delinquency/);
});

test('same scoring function applies to Oregon and Columbia SC', () => {
  const base = {
    foreclosureStage: 'pre-foreclosure',
    lastFilingAt: '2026-09-01',
    ltv: 88,
    absenteeOwner: true,
  };
  const oregon = scoreDistress({ ...base, market: 'oregon', state: 'OR', mailState: 'WA' }, NOW);
  const sc = scoreDistress({ ...base, market: 'south_carolina', state: 'SC', mailState: 'GA' }, NOW);
  assert.equal(oregon.distressScore, sc.distressScore);
});

test('sortByDistress puts highest score first and bands color-code', () => {
  const rows = sortByDistress([
    applyDistressScore({ id: 'a', taxDelinquent: true }),
    applyDistressScore({
      id: 'b',
      foreclosureStage: 'lis pendens',
      lastFilingAt: '2026-01-01',
      ltv: 110,
      absenteeOwner: true,
      mailState: 'NY',
      state: 'SC',
    }),
  ]);
  assert.equal(rows[0].id, 'b');
  assert.equal(distressBand(80), 'red');
  assert.equal(distressBand(60), 'orange');
  assert.equal(distressBand(59), 'gray');
});

test('filterUnifiedLeads filters by market, ZIP, and response status', () => {
  const leads = [
    { id: '1', market: 'oregon', zip: '97401', responseStatus: 'new' },
    { id: '2', market: 'south_carolina', zip: '29201', responseStatus: 'replied' },
    { id: '3', market: 'south_carolina', zip: '29205', responseStatus: 'new' },
  ];
  assert.equal(filterUnifiedLeads(leads, { market: 'south_carolina' }).length, 2);
  assert.equal(filterUnifiedLeads(leads, { zip: '29201' }).length, 1);
  assert.equal(filterUnifiedLeads(leads, { responseStatus: 'new' }).length, 2);
  assert.equal(filterUnifiedLeads(leads, { market: 'all', zip: '', responseStatus: 'all' }).length, 3);
});
