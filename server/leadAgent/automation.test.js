import assert from 'node:assert/strict';
import test from 'node:test';
import {
  businessTimezone,
  formatDayKey,
  getSentTodayLocal,
  pickNextLead,
  sendWindowBounds,
  todayKey,
} from './automation.js';

test('day key rolls at Pacific midnight, not UTC midnight', () => {
  // 2026-12-08 03:00Z is 7:00 PM Pacific on Dec 7 (PST, UTC-8).
  const sevenPmPt = new Date('2026-12-08T03:00:00.000Z');
  assert.equal(formatDayKey(sevenPmPt, 'America/Los_Angeles'), '2026-12-07');
  // 2026-12-08 08:00Z is midnight Pacific on Dec 8.
  const midnightPt = new Date('2026-12-08T08:00:00.000Z');
  assert.equal(formatDayKey(midnightPt, 'America/Los_Angeles'), '2026-12-08');
});

test('todayKey defaults to America/Los_Angeles and honors sendWindowTimezone', () => {
  assert.equal(businessTimezone(undefined), 'America/Los_Angeles');
  assert.equal(businessTimezone({ sendWindowTimezone: 'America/Chicago' }), 'America/Chicago');
  assert.equal(businessTimezone({ sendTimezone: 'America/Denver' }), 'America/Denver');
  assert.equal(businessTimezone({ sendTimezone: 'Not/AZone' }), 'America/Los_Angeles');
  const now = new Date('2026-12-08T03:00:00.000Z');
  assert.equal(todayKey(undefined, now), '2026-12-07');
  assert.equal(todayKey({ sendWindowTimezone: 'America/Chicago' }, now), '2026-12-07');
});

test('daily counter reads the Pacific date, not the UTC date', () => {
  const business = {
    sendTimezone: 'America/Los_Angeles',
    smsSentByDay: { '2026-12-07': 3, '2026-12-08': 9 },
  };
  assert.equal(getSentTodayLocal(business, new Date('2026-12-08T03:00:00.000Z')), 3);
  assert.equal(getSentTodayLocal(business, new Date('2026-12-08T08:00:00.000Z')), 9);
});

test('send window defaults to 9–20 and stays inside 8 AM–8 PM', () => {
  assert.deepEqual(sendWindowBounds({}), { start: 9, end: 20 });
  assert.deepEqual(sendWindowBounds({ sendWindowStart: 7, sendWindowEnd: 22 }), { start: 8, end: 20 });
  assert.deepEqual(sendWindowBounds({ sendWindowStart: 10, sendWindowEnd: 17 }), { start: 10, end: 17 });
});

test('pickNextLead resolves property addresses and prefers MacroREI rows that have one', () => {
  const business = { id: 'macrorei' };
  const leads = [
    { id: 'no-addr', phone: '+15415550100', status: 'new' },
    { id: 'with-addr', phone: '+15415550101', status: 'new', propertyAddress: '1 Oak St' },
  ];
  const lead = pickNextLead(leads, business);
  assert.equal(lead.id, 'with-addr');
  assert.equal(pickNextLead([{ id: 'x', phone: '+15415550102', status: 'texted', propertyAddress: '2 Oak' }], business), null);
});
