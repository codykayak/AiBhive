import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildPhoneFields,
  hasPendingPhones,
  isPropertyStopped,
  leadPhoneEntries,
  normalizeNumberInputs,
  pendingEntries,
  phoneKey,
  pickNextPhoneTarget,
  sentPatch,
} from './phoneQueue.js';

const H = 60 * 60 * 1000;
const lead = (over = {}) => ({
  id: 'a',
  name: 'SMITH,JANE & 1',
  propertyAddress: '1 MAIN ST',
  status: 'new',
  phone: '+15415550001',
  phones: ['+15415550001', '+15415550002', '+15415550003', '+15415550004'],
  phoneInfo: {
    5415550001: { type: 'wireless' },
    5415550002: { type: 'voip' },
    5415550003: { type: 'landline' },
    5415550004: { type: 'wireless' },
  },
  ...over,
});

test('phoneKey and input normalization dedupe and drop junk', () => {
  assert.equal(phoneKey('(541) 555-0001'), '5415550001');
  assert.equal(phoneKey('+1 541-555-0001'), '5415550001');
  assert.equal(phoneKey('462'), '');
  const out = normalizeNumberInputs([{ phone: '(541) 555-0001', type: 'Wireless 1' }, '5415550001', 'x', { phone: '541-555-0002', type: 'Voip 2' }]);
  assert.deepEqual(out.map((n) => [n.phone, n.type]), [['+15415550001', 'wireless'], ['+15415550002', 'voip']]);
});

test('landlines are stored but never queued; wireless before voip', () => {
  const l = lead({ status: 'texted', phoneInfo: { ...lead().phoneInfo, 5415550001: { type: 'wireless', textedAt: '2026-12-08T17:00:00Z' } } });
  const pending = pendingEntries(l).map((e) => e.phone);
  assert.deepEqual(pending, ['+15415550002', '+15415550004']);
  const pick = pickNextPhoneTarget([l], { now: Date.parse('2026-12-09T20:00:00Z') });
  assert.equal(pick.entry.phone, '+15415550004');
  assert.equal(pick.remaining, 1);
});

test('legacy lead without phoneInfo: texted primary stays texted, new primary is pending', () => {
  const legacyTexted = { id: 'b', phone: '+15415550009', status: 'texted' };
  assert.equal(leadPhoneEntries(legacyTexted)[0].texted, true);
  assert.equal(hasPendingPhones(legacyTexted), false);
  const legacyNew = { id: 'c', phone: '+15415550008', status: 'new' };
  assert.equal(pendingEntries(legacyNew).length, 1);
});

test('reply, opt-out, escalation or pause stops the remaining numbers', () => {
  for (const over of [{ status: 'replied' }, { optedOut: true }, { ownerReplied: true }, { needsHuman: true }, { agentPaused: true }, { talkedTo: true }, { leadRole: 'relative' }]) {
    assert.equal(isPropertyStopped(lead(over)), true, JSON.stringify(over));
    assert.equal(pickNextPhoneTarget([lead(over)]), null);
  }
});

test('fewest-texted property first, with a cooldown between texts to one property', () => {
  const now = Date.parse('2026-12-09T20:00:00Z');
  const fresh = lead({ id: 'fresh', phone: '+15415550101', phones: ['+15415550101'], phoneInfo: { 5415550101: { type: 'wireless' } } });
  const touched = lead({
    id: 'touched',
    status: 'texted',
    phoneInfo: { ...lead().phoneInfo, 5415550001: { type: 'wireless', textedAt: '2026-12-09T10:00:00Z' } },
    lastContactAt: { _seconds: (now - 5 * H) / 1000 },
  });
  assert.equal(pickNextPhoneTarget([touched, fresh], { now }).lead.id, 'fresh');
  assert.equal(pickNextPhoneTarget([touched], { now }).lead.id, 'touched');
  const recent = { ...touched, lastContactAt: { _seconds: (now - 30 * 60 * 1000) / 1000 } };
  assert.equal(pickNextPhoneTarget([recent], { now }), null);
  assert.equal(pickNextPhoneTarget([recent, fresh], { now }).lead.id, 'fresh');
});

test('numbers already sent, excluded, or texted on another lead are skipped', () => {
  const a = lead({ id: 'a', phones: ['+15415550001', '+15415550002'], phoneInfo: { 5415550001: { type: 'wireless', textedAt: 'x' }, 5415550002: { type: 'wireless' } }, status: 'texted', lastContactAt: null });
  const b = lead({ id: 'b', phone: '+15415550077', phones: ['+15415550077', '+15415550002'], phoneInfo: { 5415550077: { type: 'wireless', textedAt: 'x' }, 5415550002: { type: 'wireless' } }, status: 'texted', lastContactAt: null });
  assert.ok(pickNextPhoneTarget([a, b]));
  assert.equal(pickNextPhoneTarget([a, b], { exclude: new Set(['+15415550002']) }), null);
  const optedOut = lead({ id: 'o', optedOut: true });
  const dup = lead({ id: 'd', phone: '+15415550099', phones: ['+15415550099', '+15415550001'], phoneInfo: { 5415550099: { type: 'wireless', textedAt: 'x' }, 5415550001: { type: 'wireless' } }, status: 'texted' });
  assert.equal(pickNextPhoneTarget([optedOut, dup]), null);
});

test('buildPhoneFields keeps texted state, orders primary first, flags pending', () => {
  const existing = { phone: '+15415550001', status: 'texted', lastContactAt: { _seconds: 1796843015 } };
  const f = buildPhoneFields(existing, {
    phone: '+15415550001',
    numbers: [{ phone: '5415550002', type: 'Wireless 2' }, { phone: '5415550003', type: 'Landline 1' }, { phone: '5415550001', type: 'Wireless 1' }],
  });
  assert.deepEqual(f.phones, ['+15415550001', '+15415550002', '+15415550003']);
  assert.equal(f.phoneInfo[5415550001].type, 'wireless');
  assert.ok(f.phoneInfo[5415550001].textedAt);
  assert.equal(f.phoneInfo[5415550003].type, 'landline');
  assert.equal(f.hasPendingPhones, true);
  const landlineOnly = buildPhoneFields({ phone: '+15415550001', status: 'texted' }, { phone: '+15415550001', numbers: [{ phone: '5415550003', type: 'landline' }] });
  assert.equal(landlineOnly.hasPendingPhones, false);
});

test('dnc and litigator numbers are stored and never queued, including a blocked primary', () => {
  const f = buildPhoneFields({}, {
    numbers: [
      { phone: '5415550100', type: 'Mobile', dnc: false, litigator: false, carrier: 'T-MOBILE', rank: 1 },
      { phone: '5415550101', type: 'Landline', dnc: true, carrier: 'US CELLULAR', rank: 2 },
      { phone: '5415550102', type: 'voip', tcpa: true, carrier: 'VONAGE', rank: 3 },
    ],
  });
  assert.equal(f.phoneInfo['5415550101'].blocked, true);
  assert.equal(f.phoneInfo['5415550101'].dnc, true);
  assert.equal(f.phoneInfo['5415550102'].blocked, true);
  assert.equal(f.phoneInfo['5415550102'].litigator, true);
  assert.equal(f.hasPendingPhones, true);
  const pending = pendingEntries({ ...f, status: 'new', id: 't' }).map((e) => e.phone);
  assert.deepEqual(pending, ['+15415550100']);
  const blockedPrimary = buildPhoneFields({}, {
    phone: '5415550199',
    numbers: [{ phone: '5415550199', type: 'wireless', dnc: true }],
  });
  assert.equal(blockedPrimary.hasPendingPhones, false);
  assert.equal(pickNextPhoneTarget([{ id: 'p', status: 'new', ...blockedPrimary }]), null);
});

test('sentPatch marks the number and clears pending when none remain', () => {
  const l = lead({ phones: ['+15415550001', '+15415550002'], phoneInfo: { 5415550001: { type: 'wireless' }, 5415550002: { type: 'wireless' } } });
  const p1 = sentPatch(l, '+15415550001', '2026-12-09T18:00:00Z');
  assert.equal(p1.phoneInfo[5415550001].textedAt, '2026-12-09T18:00:00Z');
  assert.equal(p1.hasPendingPhones, true);
  const p2 = sentPatch({ ...l, status: 'texted', phoneInfo: p1.phoneInfo }, '+15415550002', '2026-12-09T21:00:00Z');
  assert.equal(p2.hasPendingPhones, false);
});

test('queue drains every textable number exactly once and honors a mid-way reply', () => {
  let now = Date.parse('2026-12-09T17:00:00Z');
  const mk = (id, nums) => ({
    id,
    name: id,
    propertyAddress: `${id} ST`,
    status: 'new',
    phone: nums[0][0],
    phones: nums.map((n) => n[0]),
    phoneInfo: Object.fromEntries(nums.map(([p, t]) => [phoneKey(p), { type: t }])),
  });
  const leads = [
    mk('A', [['+15410000001', 'wireless'], ['+15410000002', 'wireless'], ['+15410000003', 'landline'], ['+15410000004', 'voip']]),
    mk('B', [['+15410000011', 'wireless'], ['+15410000012', 'wireless']]),
    mk('C', [['+15410000021', 'wireless'], ['+15410000022', 'wireless'], ['+15410000023', 'wireless']]),
  ];
  const sent = [];
  for (let i = 0; i < 40; i++) {
    const t = pickNextPhoneTarget(leads, { now });
    if (!t) {
      now += 3 * H; // let cooldowns pass
      if (!pickNextPhoneTarget(leads, { now })) break;
      continue;
    }
    sent.push(t.entry.phone);
    Object.assign(t.lead, sentPatch(t.lead, t.entry.phone, new Date(now).toISOString()), { status: 'texted', lastContactAt: now });
    if (t.entry.phone === '+15410000022') t.lead.status = 'replied'; // C replies on number 2
    now += 10 * 60 * 1000;
  }
  assert.equal(new Set(sent).size, sent.length, 'no number texted twice');
  assert.deepEqual([...sent].sort(), ['+15410000001', '+15410000002', '+15410000004', '+15410000011', '+15410000012', '+15410000021', '+15410000022'].sort());
  assert.ok(!sent.includes('+15410000003'), 'landline skipped');
  assert.ok(!sent.includes('+15410000023'), 'property stopped after reply');
  // first touches for every property come before any second touch
  assert.deepEqual(sent.slice(0, 3).map((p) => p.slice(10, 11)).sort(), ['0', '1', '2']);
});
