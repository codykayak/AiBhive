import { FieldValue } from 'firebase-admin/firestore';
import { invalidateBusiness } from './readCache.js';
import { generateSmsReply } from './grokAgent.js';
import { sendLeadSms, normalizePhone } from './smsProvider.js';
import { canSendReplySms, getSentTodayLocal, todayKey } from './automation.js';
import { applyEscalationToLead, notifyEscalationContacts } from './escalationOps.js';
import { createEscalationCalendarEvent } from '../employeePortal/googleCalendar.js';
import { findLeadDocByPhone } from './phoneQueue.js';

export async function processInboundSms(db, uid, businessId, business, { from, body: inbound, leadId: explicitLeadId }) {
  const phone = normalizePhone(from);
  if (!phone || !inbound) throw new Error('from and body required');

  let leadId = explicitLeadId;
  let lead = null;
  const leadsRef = (bid, lid) =>
    db.collection('lead_agent_workspaces').doc(uid).collection('businesses').doc(bid).collection('leads').doc(lid);
  const messagesRef = (bid, lid) => leadsRef(bid, lid).collection('messages');

  if (!leadId) {
    const found = await findLeadDocByPhone(
      db.collection('lead_agent_workspaces').doc(uid).collection('businesses').doc(businessId).collection('leads'),
      phone,
    );
    if (found) {
      leadId = found.id;
      lead = found.data();
    }
  } else {
    const snap = await leadsRef(businessId, leadId).get();
    lead = snap.exists ? snap.data() : null;
  }
  if (!leadId) {
    leadId = db.collection('_').doc().id;
    lead = { phone, name: '', status: 'replied', agentPaused: false, optedOut: false };
    await leadsRef(businessId, leadId).set({
      ...lead,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  }

  await messagesRef(businessId, leadId).add({
    direction: 'inbound',
    body: inbound,
    at: FieldValue.serverTimestamp(),
  });

  const historySnap = await messagesRef(businessId, leadId).orderBy('at', 'asc').limit(30).get();
  const history = historySnap.docs.map((d) => {
    const m = d.data();
    return { role: m.direction === 'outbound' ? 'assistant' : 'user', text: m.body };
  });

  const ai = await generateSmsReply({ business, lead, history, inbound });
  const updates = {
    status: 'replied',
    ownerReplied: true,
    // A reply from any of the property's numbers stops texting its other numbers.
    hasPendingPhones: false,
    repliedFromPhone: phone,
    outreachStage: 'replied',
    lastContactAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };
  if (ai.optedOut) updates.optedOut = true;
  if (ai.escalated) {
    updates.needsHuman = true;
    if (ai.scheduling?.scheduledCallbackAt) updates.scheduledCallbackAt = ai.scheduling.scheduledCallbackAt;
    if (ai.scheduling?.mode) updates.escalationState = ai.scheduling.mode;
  }
  await leadsRef(businessId, leadId).set(updates, { merge: true });

  if (ai.escalated) {
    await applyEscalationToLead(db, uid, businessId, leadId, {
      mode: ai.scheduling?.mode,
      scheduledCallbackAt: ai.scheduling?.scheduledCallbackAt,
      inbound,
    });
    try {
      await notifyEscalationContacts(db, uid, businessId, business, { ...lead, id: leadId }, {
        inbound,
        scheduledCallbackAt: ai.scheduling?.scheduledCallbackAt,
        leadId,
      });
    } catch (e) {
      console.warn('[inbound] escalation notify failed', e?.message || e);
    }
    try {
      await createEscalationCalendarEvent(db, businessId, business, { ...lead, id: leadId }, {
        inbound,
        scheduledCallbackAt: ai.scheduling?.scheduledCallbackAt,
        leadId,
      });
    } catch (e) {
      console.warn('[inbound] calendar event failed', e?.message || e);
    }
  }

  let outbound = null;
  if (ai.reply && !ai.paused) {
    const quota = canSendReplySms(business);
    if (quota.ok) {
      outbound = await sendLeadSms({ business, to: phone, body: ai.reply });
      await messagesRef(businessId, leadId).add({
        direction: 'outbound',
        body: ai.reply,
        provider: outbound.provider || business.smsProvider,
        at: FieldValue.serverTimestamp(),
        automated: true,
        escalated: ai.escalated,
      });
    }
  }

  return { leadId, reply: ai.reply, outbound, escalated: ai.escalated, optedOut: ai.optedOut };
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
