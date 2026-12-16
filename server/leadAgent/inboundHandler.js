import { FieldValue } from 'firebase-admin/firestore';
import { invalidateBusiness } from './readCache.js';
import { todayKey } from './automation.js';
import { handleCategorizedInbound } from './inboundAutoReply.js';

export async function processInboundSms(db, uid, businessId, business, payload = {}) {
  const from = payload.from;
  const inbound = payload.body;
  if (!from || (inbound == null && !payload.mediaOnly)) throw new Error('from and body required');
  return handleCategorizedInbound(db, uid, businessId, business, payload);
}

export async function incrementDailySms(db, uid, businessId, business) {
  let source = business;
  const hasTz = source && (source.sendWindowTimezone || source.sendTimezone);
  if (!hasTz) {
    try {
      const snap = await db
        .collection('lead_agent_workspaces')
        .doc(uid)
        .collection('businesses')
        .doc(businessId)
        .get();
      source = { ...(snap.exists ? snap.data() : {}), ...(source || {}) };
    } catch {
      source = source || {};
    }
  }
  const day = todayKey(source);
  // Nested map, NOT a dotted key: set() with { merge: true } treats 'a.b' as a literal
  // field name (only update() expands dots), which is why the counter used to stay at 0.
  await db
    .collection('lead_agent_workspaces')
    .doc(uid)
    .collection('businesses')
    .doc(businessId)
    .set({ smsSentByDay: { [day]: FieldValue.increment(1) }, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  invalidateBusiness(uid, businessId);
}

export { canSendReplySms, canSendOutbound, getSentTodayLocal, todayKey } from './automation.js';
