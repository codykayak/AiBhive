import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BUSINESS_TTL_MS,
  cacheGet,
  cacheSet,
  heartbeatWriteNeeded,
  invalidateBusiness,
  leadListLimit,
  leadListSince,
  shouldSkipPhoneOutreachTick,
} from './readCache.js';
import { resolveWorkspaceContext } from './workspaceAccess.js';

test('lead list defaults to a small page and caps large limits', () => {
  assert.equal(leadListLimit(undefined), 40);
  assert.equal(leadListLimit('500'), 80);
  assert.equal(leadListLimit('10'), 10);
  assert.equal(leadListLimit('0'), 40);
  assert.equal(leadListSince('not-a-date'), null);
  assert.ok(leadListSince('2026-12-08T17:00:00.000Z') instanceof Date);
});

test('phone outreach tick is a no-op and twilio is not', () => {
  assert.equal(shouldSkipPhoneOutreachTick({ smsProvider: 'phone' }), true);
  assert.equal(shouldSkipPhoneOutreachTick({}), true);
  assert.equal(shouldSkipPhoneOutreachTick({ smsProvider: 'twilio' }), false);
});

test('unchanged heartbeat skips writes for 10 minutes', () => {
  const stored = {
    sendWindowStart: 9,
    sendWindowEnd: 20,
    automationHeartbeat: {
      at: new Date(Date.now() - 60_000).toISOString(),
      running: true,
      sentToday: 2,
      appVersion: '1.6.0',
      lastSendAt: null,
      permissions: { SEND_SMS: 'granted' },
    },
  };
  const heartbeat = {
    running: true,
    sentToday: 2,
    appVersion: '1.6.0',
    lastSendAt: null,
    permissions: { SEND_SMS: 'granted' },
  };
  assert.equal(heartbeatWriteNeeded(stored, heartbeat), false);
  assert.equal(heartbeatWriteNeeded(stored, { ...heartbeat, sentToday: 3 }), true);
  assert.equal(heartbeatWriteNeeded(stored, heartbeat, { commandAck: true }), true);
  const stale = {
    ...stored,
    automationHeartbeat: { ...stored.automationHeartbeat, at: new Date(Date.now() - 11 * 60_000).toISOString() },
  };
  assert.equal(heartbeatWriteNeeded(stale, heartbeat), true);
});

test('business cache expires and invalidation drops lead pages', () => {
  cacheSet('biz:u:macrorei', { id: 'macrorei' }, BUSINESS_TTL_MS);
  cacheSet('leads:u:macrorei:40:', [{ id: 'a' }], 1000);
  assert.deepEqual(cacheGet('biz:u:macrorei'), { id: 'macrorei' });
  invalidateBusiness('u', 'macrorei');
  assert.equal(cacheGet('biz:u:macrorei'), null);
  assert.equal(cacheGet('leads:u:macrorei:40:'), null);
});

test('device auth does not read Firestore', async () => {
  const db = {
    collection() {
      throw new Error('firestore read');
    },
  };
  const ctx = await resolveWorkspaceContext(db, { device: true, uid: 'phone-uid', email: '' });
  assert.equal(ctx.workspaceUid, 'phone-uid');
  assert.equal(ctx.role, 'owner');
  assert.equal(ctx.isOwner, true);
});
