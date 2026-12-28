import assert from 'node:assert/strict';
import test from 'node:test';
import {
  businessTimezone,
  DEFAULT_TEST_SMS,
  formatDayKey,
  getSentTodayLocal,
  isWithinSendWindow,
  pickNextLead,
  resolveTestSend,
  sendWindowBounds,
  sendWindowSettings,
  todayKey,
} from './automation.js';

const MONDAY_9AM = new Date('2026-12-07T17:00:00.000Z');
const MONDAY_859AM = new Date('2026-12-07T16:59:00.000Z');
const MONDAY_759PM = new Date('2026-12-08T03:59:00.000Z');
const MONDAY_8PM = new Date('2026-12-08T04:00:00.000Z');
const SATURDAY_930AM = new Date('2026-12-12T17:30:00.000Z');
const SATURDAY_11AM = new Date('2026-12-12T19:00:00.000Z');
const SUNDAY_9AM = new Date('2026-12-13T17:00:00.000Z');
const SUNDAY_11AM = new Date('2026-12-13T19:00:00.000Z');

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
  assert.deepEqual(sendWindowBounds({}, MONDAY_9AM), { start: 9, end: 20 });
  assert.deepEqual(sendWindowBounds({ sendWindowStart: 7, sendWindowEnd: 22 }, MONDAY_9AM), { start: 8, end: 20 });
  assert.deepEqual(sendWindowBounds({ sendWindowStart: 10, sendWindowEnd: 17 }, MONDAY_9AM), { start: 10, end: 17 });
});

test('MacroREI first text is 9 AM weekdays and 11 AM weekends, and stops by 8 PM Pacific', () => {
  const macrorei = { id: 'macrorei', sendTimezone: 'America/Los_Angeles' };
  const settings = sendWindowSettings(macrorei, SATURDAY_11AM);
  assert.equal(settings.weekdayStart, 9);
  assert.equal(settings.weekendStart, 11);
  assert.equal(settings.end, 20);
  assert.equal(isWithinSendWindow(macrorei, MONDAY_859AM), false);
  assert.equal(isWithinSendWindow(macrorei, MONDAY_9AM), true);
  assert.equal(isWithinSendWindow(macrorei, MONDAY_759PM), true);
  assert.equal(isWithinSendWindow(macrorei, MONDAY_8PM), false);
  assert.equal(isWithinSendWindow(macrorei, SATURDAY_930AM), false);
  assert.equal(isWithinSendWindow(macrorei, SATURDAY_11AM), true);
  assert.equal(isWithinSendWindow(macrorei, SUNDAY_9AM), false);
  assert.equal(isWithinSendWindow(macrorei, SUNDAY_11AM), true);
  assert.equal(sendWindowSettings({ id: 'macrorei', sendWindowStartWeekend: 12 }, SATURDAY_11AM).start, 12);
  assert.equal(isWithinSendWindow({ id: 'manydoors', sendWindowStart: 9, sendWindowEnd: 17 }, SATURDAY_930AM), true);
});

test('remote test texts can only go to the MacroREI owner number', () => {
  assert.deepEqual(resolveTestSend('macrorei', { id: 'macrorei' }, {}), {
    to: '+15413212630',
    body: DEFAULT_TEST_SMS,
  });
  assert.equal(
    resolveTestSend('macrorei', { id: 'macrorei', phoneE164: '+1 (541) 321-2630' }, { to: '5413212630', body: 'Hello' }).to,
    '+15413212630',
  );
  assert.equal(resolveTestSend('macrorei', { id: 'macrorei' }, { body: '  Hello  ' }).body, 'Hello');
  assert.throws(
    () => resolveTestSend('macrorei', { id: 'macrorei', phoneE164: '+15413212630' }, { to: '+15415550100' }),
    /owner number/,
  );
  assert.throws(() => resolveTestSend('manydoors', { id: 'manydoors' }, { to: '+15413212630' }), /no owner number/);
});

test('A/B opener mode uses Tuesday-Thursday 10:00-11:30 Pacific and standard mode keeps weekday defaults', () => {
  const ab = { id: 'macrorei', sendTimezone: 'America/Los_Angeles', smsOpenerMode: 'ab_test' };
  const standard = { id: 'macrorei', sendTimezone: 'America/Los_Angeles' };
  // Tuesday 10:00 AM PST = 18:00Z
  assert.equal(isWithinSendWindow(ab, new Date('2026-12-08T18:00:00.000Z')), true);
  assert.equal(isWithinSendWindow(ab, new Date('2026-12-08T19:29:00.000Z')), true);
  assert.equal(isWithinSendWindow(ab, new Date('2026-12-08T19:30:00.000Z')), false);
  assert.equal(isWithinSendWindow(ab, new Date('2026-12-07T18:00:00.000Z')), false);
  assert.equal(isWithinSendWindow(standard, MONDAY_9AM), true);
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
