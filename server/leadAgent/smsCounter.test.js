import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { canSendOutbound, canSendReplySms, getSentTodayLocal, todayKey } from './automation.js';
import { automationStatusPayload, readAutomationStatus } from './automationControl.js';
import { incrementDailySms } from './inboundHandler.js';
import { cacheDel, businessCacheKey, loadCachedBusiness, loadFreshBusiness } from './readCache.js';

/** Minimal Firestore double with real set({merge:true}) semantics for the bits we use:
 *  top-level dotted names are literal (only update() expands them), plain objects deep-merge,
 *  FieldValue.increment adds to the stored number. */
function fakeDb() {
  const docs = new Map();
  const apply = (target, patch) => {
    for (const [k, v] of Object.entries(patch)) {
      if (v && typeof v === 'object' && v.constructor?.name === 'NumericIncrementTransform') {
        target[k] = Number(target[k] || 0) + v.operand;
      } else if (v && typeof v === 'object' && v.constructor === Object) {
        target[k] = apply(target[k] && typeof target[k] === 'object' ? target[k] : {}, v);
      } else if (v && typeof v === 'object' && v.constructor?.name === 'ServerTimestampTransform') {
        target[k] = 'ts';
      } else {
        target[k] = v;
      }
    }
    return target;
  };
  const ref = (path) => ({
    get: async () => ({ exists: docs.has(path), data: () => structuredClone(docs.get(path) || {}) }),
    set: async (data) => {
      docs.set(path, apply(docs.get(path) || {}, data));
    },
    collection: (name) => ({ doc: (id) => ref(`${path}/${name}/${id}`) }),
  });
  return {
    docs,
    collection: (name) => ({ doc: (id) => ref(`${name}/${id}`) }),
  };
}

const UID = 'u1';
const BIZ = 'macrorei';
const PATH = `lead_agent_workspaces/${UID}/businesses/${BIZ}`;
const NOON_PT = Date.parse('2026-12-08T20:00:00Z'); // Tue Dec 8 12:00 PT, inside the send window

function setup(stored = {}) {
  cacheDel(businessCacheKey(UID, BIZ));
  const db = fakeDb();
  db.docs.set(PATH, {
    dailySmsLimit: 3,
    automationEnabled: true,
    sendWindowTimezone: 'America/Los_Angeles',
    ...stored,
  });
  return db;
}

test('device-sent increments are visible to the quota check and status on the same PT day', async () => {
  mock.timers.enable({ apis: ['Date'], now: NOON_PT });
  try {
    const db = setup();
    assert.equal(todayKey({ sendWindowTimezone: 'America/Los_Angeles' }), '2026-12-08');

    // Warm the 90 s business cache first, like a poll would, to prove sends invalidate it.
    assert.equal(canSendOutbound(await loadCachedBusiness(db, UID, BIZ)).sent, 0);

    await incrementDailySms(db, UID, BIZ);
    await incrementDailySms(db, UID, BIZ);

    const stored = db.docs.get(PATH);
    assert.deepEqual(stored.smsSentByDay, { '2026-12-08': 2 });
    assert.equal(stored['smsSentByDay.2026-12-08'], undefined, 'must not write a literal dotted field');

    const business = await loadCachedBusiness(db, UID, BIZ);
    assert.equal(getSentTodayLocal(business), 2);
    const q = canSendOutbound(business);
    assert.deepEqual([q.ok, q.sent, q.limit], [true, 2, 3]);

    const status = await readAutomationStatus(db, { uid: UID, businessId: BIZ });
    assert.equal(status.sentToday, 2);
    assert.equal(status.dayKey, '2026-12-08');

    await incrementDailySms(db, UID, BIZ);
    const capped = canSendOutbound(await loadCachedBusiness(db, UID, BIZ));
    assert.equal(capped.ok, false);
    assert.equal(capped.reason, 'daily_cap');
    assert.equal(capped.sent, 3);
  } finally {
    mock.timers.reset();
  }
});

test('a send recorded by another instance is seen by a fresh read despite a stale cache', async () => {
  mock.timers.enable({ apis: ['Date'], now: NOON_PT });
  try {
    const db = setup();
    assert.equal(getSentTodayLocal(await loadCachedBusiness(db, UID, BIZ)), 0); // cached at 0
    // Another Cloud Run instance counts a send; this instance's cache is not invalidated.
    await db.collection('lead_agent_workspaces').doc(UID).collection('businesses').doc(BIZ).set({
      smsSentByDay: { '2026-12-08': 3 },
    });
    assert.equal(getSentTodayLocal(await loadCachedBusiness(db, UID, BIZ)), 0, 'stale cache, as expected');
    const fresh = await loadFreshBusiness(db, UID, BIZ);
    assert.equal(canSendOutbound(fresh).reason, 'daily_cap');
    assert.equal((await readAutomationStatus(db, { uid: UID, businessId: BIZ })).sentToday, 3);
  } finally {
    mock.timers.reset();
  }
});

test('increments written by the old dotted-key bug still count toward today', async () => {
  mock.timers.enable({ apis: ['Date'], now: NOON_PT });
  try {
    const db = setup({ 'smsSentByDay.2026-12-08': 3, 'smsSentByDay.2026-12-07': 9 });
    let business = await loadFreshBusiness(db, UID, BIZ);
    assert.equal(getSentTodayLocal(business), 3, 'only today literal field counts');
    assert.equal(canSendOutbound(business).reason, 'daily_cap');

    cacheDel(businessCacheKey(UID, BIZ));
    db.docs.set(PATH, { ...db.docs.get(PATH), dailySmsLimit: 5 });
    await incrementDailySms(db, UID, BIZ);
    business = await loadFreshBusiness(db, UID, BIZ);
    assert.equal(getSentTodayLocal(business), 4, 'legacy 3 + new 1');
    assert.equal(canSendReplySms(business).ok, true);
    assert.equal(automationStatusPayload(business, BIZ).sentToday, 4);
  } finally {
    mock.timers.reset();
  }
});

test('the PT day rolls over at midnight Pacific, not UTC', async () => {
  const biz = { sendWindowTimezone: 'America/Los_Angeles', smsSentByDay: { '2026-12-08': 5 } };
  // 2026-12-09 03:00Z is still Dec 8 7 PM PT; 08:30Z is Dec 9 12:30 AM PT.
  assert.equal(getSentTodayLocal(biz, new Date('2026-12-09T03:00:00Z')), 5);
  assert.equal(getSentTodayLocal(biz, new Date('2026-12-09T08:30:00Z')), 0);
});
