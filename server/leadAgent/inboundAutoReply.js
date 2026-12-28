import { randomUUID } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { classifyInboundText } from './inboundClassify.js';
import { invalidateBusiness } from './readCache.js';
import { findLeadDocByPhone, hasPendingPhones, leadPhoneEntries, phoneKey as queuePhoneKey } from './phoneQueue.js';
import { todayKey } from './automation.js';
import { recordAbEvent, logOutreach } from '../unified/abStore.js';
import { inferMarket, zip5 } from '../unified/schema.js';
import {
  LAUREN_BUYER_ID,
  autoReplySettings,
  extractEmail,
  firstName,
  laurenBuyerSeed,
  matchJobApplication,
  normalizeE164,
  phoneKey,
  getAutoRepliesSentToday,
  planInboundReply,
  scheduleAutoReply,
} from './inboundPolicy.js';

const COL = 'lead_agent_workspaces';
const GATE_REASONS = new Set([
  'media_only',
  'group_or_mms',
  'short_code',
  'personal_contact',
  'do_not_contact',
  'contacts_not_checked',
  'carrier_bounce',
]);

function businessRef(db, uid, businessId) {
  return db.collection(COL).doc(uid).collection('businesses').doc(businessId);
}

function leadsRef(db, uid, businessId) {
  return businessRef(db, uid, businessId).collection('leads');
}

function buyersRef(db, uid, businessId) {
  return businessRef(db, uid, businessId).collection('buyers');
}

function applicantsRef(db, uid, businessId) {
  return businessRef(db, uid, businessId).collection('applicants');
}

function clip(value, max) {
  return String(value || '').trim().slice(0, max);
}

export function buyerFromBody(body = {}, existing = {}) {
  const phone = body.phone == null ? existing.phone || '' : normalizeE164(body.phone) || clip(body.phone, 20);
  return {
    name: clip(body.name ?? existing.name, 120),
    company: clip(body.company ?? existing.company, 160),
    phone: phone === '+' ? '' : phone,
    email: clip(body.email ?? existing.email, 200).toLowerCase(),
    areas: Array.isArray(body.areas) ? body.areas.map((a) => clip(a, 80)).slice(0, 20) : existing.areas || [],
    priceRange: clip(body.priceRange ?? existing.priceRange, 80),
    propertyTypes: Array.isArray(body.propertyTypes)
      ? body.propertyTypes.map((a) => clip(a, 80)).slice(0, 20)
      : existing.propertyTypes || [],
    financing: clip(body.financing ?? body.cashOrFinancing ?? existing.financing, 80),
    source: clip(body.source ?? existing.source, 160),
    notes: clip(body.notes ?? existing.notes, 2000),
    doNotContact: body.doNotContact == null ? Boolean(existing.doNotContact) : Boolean(body.doNotContact),
  };
}

export function applicantFromBody(body = {}, existing = {}) {
  const phone = body.phone == null ? existing.phone || '' : normalizeE164(body.phone) || '';
  return {
    name: clip(body.name ?? existing.name, 120),
    phone,
    email: clip(body.email ?? existing.email, 200).toLowerCase(),
    experience: clip(body.experience ?? existing.experience, 2000),
    hours: clip(body.hours ?? existing.hours, 200),
    source: clip(body.source ?? existing.source, 160),
    notes: clip(body.notes ?? existing.notes, 2000),
    applied: body.applied == null ? Boolean(existing.applied) : Boolean(body.applied),
    jobApplicationId: clip(body.jobApplicationId ?? existing.jobApplicationId, 80),
    interviewTime: clip(body.interviewTime ?? existing.interviewTime, 200),
    doNotContact: body.doNotContact == null ? Boolean(existing.doNotContact) : Boolean(body.doNotContact),
    status: clip(body.status ?? existing.status ?? 'new', 40),
  };
}

export async function ensureLaurenBuyer(db, uid, businessId) {
  if (businessId !== 'macrorei') return null;
  const ref = buyersRef(db, uid, businessId).doc(LAUREN_BUYER_ID);
  const snap = await ref.get();
  if (snap.exists) return { id: snap.id, ...snap.data() };
  const seed = laurenBuyerSeed();
  await ref.set({
    ...seed,
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
  return seed;
}

async function findByPhone(col, phone) {
  const e164 = normalizeE164(phone);
  if (!e164) return null;
  const snap = await col.where('phone', '==', e164).limit(1).get();
  if (!snap.empty) return snap.docs[0];
  return null;
}

export function leadWasTexted(lead, outboundExists) {
  if (!lead) return false;
  if (Number(lead.textCount) > 0) return true;
  if (String(lead.status || '') === 'texted') return true;
  const info = lead.phoneInfo && typeof lead.phoneInfo === 'object' ? lead.phoneInfo : {};
  if (Object.values(info).some((meta) => meta && meta.textedAt)) return true;
  return Boolean(outboundExists);
}

function dncPhoneInfo(lead) {
  const info = { ...(lead?.phoneInfo || {}) };
  for (const entry of leadPhoneEntries(lead || {})) {
    info[entry.key] = { ...(info[entry.key] || {}), dnc: true, blocked: true, blockReason: 'opt_out' };
  }
  const key = queuePhoneKey(lead?.phone);
  if (key) info[key] = { ...(info[key] || {}), dnc: true, blocked: true, blockReason: 'opt_out' };
  return info;
}

function bouncePhoneInfo(lead, phone) {
  const info = { ...(lead?.phoneInfo || {}) };
  const key = queuePhoneKey(phone);
  if (key) {
    info[key] = { ...(info[key] || {}), blocked: true, failed: true, blockReason: 'carrier_block' };
  }
  return info;
}

function inboundFingerprint(from, body) {
  return `${queuePhoneKey(from) || String(from || '').trim()}|${String(body || '').trim().toLowerCase().slice(0, 160)}`;
}

async function recentDuplicateInbound(db, uid, businessId, from, body, now) {
  const fingerprint = inboundFingerprint(from, body);
  try {
    const snap = await businessRef(db, uid, businessId).collection('inboundLog').orderBy('at', 'desc').limit(25).get();
    const cutoff = now.getTime() - 3 * 60 * 1000;
    for (const doc of snap.docs) {
      const row = doc.data() || {};
      const at = row.at?.toDate ? row.at.toDate().getTime() : Date.parse(row.at || '') || 0;
      if (at && at < cutoff) continue;
      if (inboundFingerprint(row.from, row.body) === fingerprint) return true;
    }
  } catch (err) {
    console.warn('[inbound] duplicate check failed', err?.message || err);
  }
  return false;
}

async function lastOutboundBody(leadDoc) {
  if (!leadDoc) return '';
  try {
    const snap = await leadDoc.ref.collection('messages').limit(40).get();
    let latest = '';
    let latestAt = 0;
    for (const doc of snap.docs) {
      const row = doc.data() || {};
      if (row.direction !== 'outbound') continue;
      const at = row.at?.toDate ? row.at.toDate().getTime() : Date.parse(row.at || '') || 0;
      if (at >= latestAt) {
        latestAt = at;
        latest = String(row.body || '');
      }
    }
    return latest;
  } catch {
    return '';
  }
}

async function sentToContact24h(db, uid, businessId, phone, now) {
  const key = phoneKey(phone);
  if (!key) return 0;
  const snap = await businessRef(db, uid, businessId).collection('autoReplyContacts').doc(key).get();
  if (!snap.exists) return 0;
  const cutoff = now.getTime() - 24 * 60 * 60 * 1000;
  return (snap.data()?.sentAt || []).filter((iso) => Date.parse(iso) >= cutoff).length;
}

async function loadJobApplications(db) {
  const col = db.collection('jobApplications');
  try {
    const snap = await col.orderBy('createdAt', 'desc').limit(200).get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (err) {
    console.warn('[inbound] job application query failed', err?.message || err);
    const snap = await col.limit(200).get();
    return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  }
}

async function upsertPerson(col, phone, email, fields) {
  let doc = phone ? await findByPhone(col, phone) : null;
  if (!doc && email) {
    const snap = await col.where('email', '==', email).limit(1).get();
    if (!snap.empty) doc = snap.docs[0];
  }
  const id = doc?.id || phoneKey(phone) || randomUUID();
  const ref = col.doc(id);
  const existing = doc?.exists || doc?.data ? doc.data() : {};
  await ref.set(
    {
      ...fields,
      updatedAt: FieldValue.serverTimestamp(),
      createdAt: existing?.createdAt || FieldValue.serverTimestamp(),
    },
    { merge: true },
  );
  return id;
}

export async function handleCategorizedInbound(db, uid, businessId, business, payload = {}) {
  const from = payload.from;
  const body = String(payload.body || '');
  const phone = normalizeE164(from);
  const settings = autoReplySettings(business || {});
  const now = new Date();
  const historical = Boolean(payload.historical);

  if (phone && body.trim() && (await recentDuplicateInbound(db, uid, businessId, phone, body, now))) {
    return {
      ok: true,
      duplicate: true,
      decision: 'skipped',
      reason: 'duplicate',
      reply: null,
      scheduled: null,
      draft: null,
      notify: null,
    };
  }

  let leadDoc = null;
  let lead = null;
  if (phone) {
    leadDoc = await findLeadDocByPhone(leadsRef(db, uid, businessId), phone);
    lead = leadDoc ? { id: leadDoc.id, ...leadDoc.data() } : null;
  }
  let outboundExists = false;
  if (leadDoc && !leadWasTexted(lead, false)) {
    const out = await leadDoc.ref.collection('messages').where('direction', '==', 'outbound').limit(1).get();
    outboundExists = !out.empty;
  }
  const lastOutbound = leadDoc ? await lastOutboundBody(leadDoc) : '';
  const buyerDoc = phone ? await findByPhone(buyersRef(db, uid, businessId), phone) : null;
  const applicantDoc = phone ? await findByPhone(applicantsRef(db, uid, businessId), phone) : null;
  const buyer = buyerDoc ? buyerDoc.data() : null;
  const applicant = applicantDoc ? applicantDoc.data() : null;
  const knownOutreach = leadWasTexted(lead, outboundExists);
  const doNotContact = Boolean(lead?.optedOut || buyer?.doNotContact || applicant?.doNotContact);

  const ctx = {
    from,
    body,
    mediaOnly: Boolean(payload.mediaOnly),
    isGroup: Boolean(payload.isGroup),
    inContacts: Boolean(payload.inContacts),
    contactName: String(payload.contactName || ''),
    contactsChecked: Boolean(payload.contactsChecked),
    knownOutreach,
    knownBuyer: Boolean(buyerDoc),
    knownApplicant: Boolean(applicantDoc),
    doNotContact,
    lastOutbound,
    historical,
    settings,
    sentToday: getAutoRepliesSentToday(business, now),
    sentToContact24h: phone ? await sentToContact24h(db, uid, businessId, phone, now) : 0,
    now,
  };

  const preliminary = planInboundReply(ctx);
  let plan = preliminary;
  if (!GATE_REASONS.has(preliminary.reason) && preliminary.reason !== 'opt_out' && preliminary.reason !== 'not_interested') {
    const classification = await classifyInboundText(body, { knownOutreach, lastOutbound });
    let jobMatch = { matched: false, via: null, application: null };
    const maybeJob = classification?.category === 'job_applicant' || Boolean(applicantDoc);
    if (maybeJob) {
      const apps = await loadJobApplications(db);
      jobMatch = matchJobApplication(apps, {
        phone,
        email: classification?.email || extractEmail(body),
        name: payload.contactName || classification?.name || applicant?.name || '',
        text: body,
      });
    }
    plan = planInboundReply({ ...ctx, classification, jobMatch });
  }

  const logRef = businessRef(db, uid, businessId).collection('inboundLog').doc();
  const log = {
    from: phone || clip(from, 40),
    body: body.slice(0, 1000),
    category: plan.category,
    confidence: plan.confidence,
    decision: plan.decision,
    reason: plan.reason,
    reply: plan.reply || '',
    sendState: plan.send ? 'pending' : plan.decision === 'drafted' ? 'draft' : 'none',
    notBefore: plan.notBefore,
    contactName: clip(payload.contactName, 120),
    hot: Boolean(plan.hot),
    applied: Boolean(plan.applied),
    historical,
    channel: String(payload.channel || ''),
    at: FieldValue.serverTimestamp(),
  };
  await logRef.set(log);

  let leadId = lead?.id || null;
  if (plan.carrierBounce && leadId && phone) {
    const nextInfo = bouncePhoneInfo(lead || { phone }, phone);
    const pending = hasPendingPhones({ ...(lead || {}), phoneInfo: nextInfo, status: lead?.status || 'texted' });
    await leadsRef(db, uid, businessId).doc(leadId).set(
      {
        phoneInfo: nextInfo,
        hasPendingPhones: pending,
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
    await leadsRef(db, uid, businessId).doc(leadId).collection('messages').add({
      direction: 'inbound',
      body: body.slice(0, 1000),
      at: FieldValue.serverTimestamp(),
      category: 'carrier_bounce',
      decision: 'skipped',
    });
  } else if (plan.dnc || plan.hot || plan.closeLead || plan.stopOutreach || (plan.send && knownOutreach) || (knownOutreach && plan.reason !== 'personal_contact')) {
    const patch = {
      updatedAt: FieldValue.serverTimestamp(),
      lastContactAt: FieldValue.serverTimestamp(),
      ownerReplied: true,
      hasPendingPhones: false,
    };
    if (plan.dnc) {
      Object.assign(patch, {
        optedOut: true,
        doNotContact: true,
        status: 'dead',
        agentPaused: true,
        phoneInfo: dncPhoneInfo(lead || { phone }),
      });
    } else if (plan.hot) {
      Object.assign(patch, { status: 'replied', hot: true, needsHuman: true, agentPaused: true });
    } else if (plan.closeLead) {
      Object.assign(patch, {
        status: 'dead',
        agentPaused: true,
        closedReason: plan.closedReason || 'not_interested',
      });
    } else {
      patch.status = 'replied';
      patch.agentPaused = true;
    }
    if (lead?.abVariant) {
      if (plan.dnc) await recordAbEvent(db, lead.abVariant, 'opt_out');
      else if (plan.hot) await recordAbEvent(db, lead.abVariant, 'hot');
      else await recordAbEvent(db, lead.abVariant, 'reply');
    }
    await logOutreach(db, {
      leadId,
      market: inferMarket(lead || {}),
      zip: zip5(lead?.zip),
      abVariant: lead?.abVariant || null,
      direction: 'inbound',
      channel: 'sms',
      body,
      phone,
    });
    if (!leadId && (plan.dnc || plan.hot || plan.closeLead) && phone) {
      leadId = randomUUID();
      patch.phone = phone;
      patch.phones = [phone];
      patch.name = firstName(plan.displayName);
      patch.createdAt = FieldValue.serverTimestamp();
    }
    if (leadId) {
      await leadsRef(db, uid, businessId).doc(leadId).set(patch, { merge: true });
      await leadsRef(db, uid, businessId).doc(leadId).collection('messages').add({
        direction: 'inbound',
        body: body.slice(0, 1000),
        at: FieldValue.serverTimestamp(),
        category: plan.category,
      });
    }
  } else if (leadId) {
    await leadsRef(db, uid, businessId).doc(leadId).collection('messages').add({
      direction: 'inbound',
      body: body.slice(0, 1000),
      at: FieldValue.serverTimestamp(),
      category: plan.category,
      decision: plan.decision,
    });
  }

  if (plan.dnc && phone) {
    if (buyerDoc) await buyerDoc.ref.set({ doNotContact: true, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    if (applicantDoc) {
      await applicantDoc.ref.set({ doNotContact: true, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    }
  }

  let buyerId = buyerDoc?.id || null;
  if (plan.saveBuyer && phone) {
    buyerId = await upsertPerson(buyersRef(db, uid, businessId), phone, extractEmail(body), buyerFromBody({
      name: plan.displayName || buyer?.name || '',
      phone,
      email: extractEmail(body) || buyer?.email || '',
      source: buyer?.source || 'inbound text',
      notes: buyer?.notes || body.slice(0, 500),
      doNotContact: false,
    }, buyer || {}));
  }

  let applicantId = applicantDoc?.id || null;
  if (plan.saveApplicant && phone) {
    applicantId = await upsertPerson(applicantsRef(db, uid, businessId), phone, extractEmail(body) || applicant?.email, applicantFromBody({
      name: plan.displayName || applicant?.name || '',
      phone,
      email: extractEmail(body) || applicant?.email || '',
      source: applicant?.source || 'inbound text',
      notes: applicant?.notes || 'commission-only remote cold caller, 50% — no other promises',
      applied: plan.applied,
      jobApplicationId: plan.jobApplicationId,
      interviewTime: plan.gaveTime ? body.slice(0, 200) : applicant?.interviewTime || '',
      doNotContact: false,
      status: plan.applied ? 'applied' : 'needs_application',
    }, applicant || {}));
  }

  let queueId = null;
  if (plan.send && plan.reply && phone) {
    queueId = randomUUID();
    await businessRef(db, uid, businessId).collection('autoReplyQueue').doc(queueId).set({
      to: phone,
      body: plan.reply,
      notBefore: plan.notBefore,
      status: 'pending',
      logId: logRef.id,
      kind: 'auto_reply',
      createdAt: FieldValue.serverTimestamp(),
    });
  }

  let draftId = null;
  if (plan.decision === 'drafted' && plan.draft?.body && phone) {
    draftId = randomUUID();
    await businessRef(db, uid, businessId).collection('inboundDrafts').doc(draftId).set({
      to: phone,
      body: plan.draft.body,
      original: plan.draft.body,
      category: plan.category,
      inbound: body.slice(0, 1000),
      status: 'pending',
      logId: logRef.id,
      createdAt: FieldValue.serverTimestamp(),
    });
  }

  return {
    ok: true,
    leadId,
    reply: null,
    outbound: null,
    decision: plan.decision,
    reason: plan.reason,
    category: plan.category,
    confidence: plan.confidence,
    replyText: plan.reply || '',
    scheduled: queueId ? { id: queueId, to: phone, body: plan.reply, notBefore: plan.notBefore } : null,
    draft: draftId ? { id: draftId, to: phone, body: plan.draft.body } : null,
    notify: plan.notify,
    logId: logRef.id,
    buyerId,
    applicantId,
    escalated: Boolean(plan.hot),
    optedOut: Boolean(plan.dnc),
  };
}

export async function pullDueAutoReplies(db, uid, businessId, now = new Date()) {
  const snap = await businessRef(db, uid, businessId)
    .collection('autoReplyQueue')
    .where('status', '==', 'pending')
    .limit(30)
    .get();
  const due = [];
  let nextAt = null;
  for (const doc of snap.docs) {
    const data = doc.data();
    const at = Date.parse(data.notBefore || '') || 0;
    if (at <= now.getTime()) {
      due.push({ id: doc.id, to: data.to, body: data.body, notBefore: data.notBefore, logId: data.logId || null });
    } else if (nextAt == null || at < nextAt) {
      nextAt = at;
    }
  }
  return { due, nextNotBefore: nextAt ? new Date(nextAt).toISOString() : null };
}

export async function ackAutoReplySent(db, uid, businessId, queueId, business) {
  const ref = businessRef(db, uid, businessId).collection('autoReplyQueue').doc(String(queueId || ''));
  const snap = await ref.get();
  if (!snap.exists) return { ok: false, reason: 'missing' };
  const data = snap.data();
  if (data.status === 'sent') return { ok: true, duplicate: true };
  const sentAt = new Date().toISOString();
  await ref.set({ status: 'sent', sentAt }, { merge: true });
  const day = todayKey(business || {});
  await businessRef(db, uid, businessId).set(
    { autoRepliesSentByDay: { [day]: FieldValue.increment(1) }, updatedAt: FieldValue.serverTimestamp() },
    { merge: true },
  );
  invalidateBusiness(uid, businessId);
  const key = phoneKey(data.to);
  if (key) {
    const contactRef = businessRef(db, uid, businessId).collection('autoReplyContacts').doc(key);
    const prev = await contactRef.get();
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    const prior = (prev.exists ? prev.data().sentAt : []) || [];
    const sentAtList = [...prior.filter((iso) => Date.parse(iso) >= cutoff), sentAt].slice(-10);
    await contactRef.set({ phone: data.to, sentAt: sentAtList, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  }
  if (data.logId) {
    await businessRef(db, uid, businessId).collection('inboundLog').doc(data.logId).set(
      { decision: 'replied', sendState: 'sent', sentAt },
      { merge: true },
    );
  }
  return { ok: true, to: data.to };
}

export async function approveInboundDraft(db, uid, businessId, draftId, business, editedBody) {
  const ref = businessRef(db, uid, businessId).collection('inboundDrafts').doc(String(draftId || ''));
  const snap = await ref.get();
  if (!snap.exists) {
    const err = new Error('Draft not found');
    err.status = 404;
    throw err;
  }
  const draft = snap.data();
  if (draft.status === 'approved') return { ok: true, duplicate: true, id: draft.queueId || null };
  const settings = autoReplySettings(business || {});
  const sentToday = getAutoRepliesSentToday(business);
  const sentContact = await sentToContact24h(db, uid, businessId, draft.to, new Date());
  if (!settings.enabled) {
    const err = new Error('Auto-replies are off');
    err.status = 409;
    throw err;
  }
  if (sentToday >= settings.dailyCap || sentContact >= settings.maxPerContact) {
    const err = new Error(sentToday >= settings.dailyCap ? 'auto_reply_daily_cap' : 'per_contact_cap');
    err.status = 429;
    throw err;
  }
  const body = clip(editedBody || draft.body, 320);
  const when = scheduleAutoReply(new Date(), () => 0);
  const queueId = randomUUID();
  const notBefore = when.waitedForMorning ? when.notBefore : new Date(Date.now() + 15_000).toISOString();
  await businessRef(db, uid, businessId).collection('autoReplyQueue').doc(queueId).set({
    to: draft.to,
    body,
    notBefore,
    status: 'pending',
    logId: draft.logId || null,
    kind: 'approved_draft',
    createdAt: FieldValue.serverTimestamp(),
  });
  await ref.set({ status: 'approved', body, queueId, approvedAt: new Date().toISOString() }, { merge: true });
  if (draft.logId) {
    await businessRef(db, uid, businessId).collection('inboundLog').doc(draft.logId).set(
      { decision: 'replied', reason: 'approved', reply: body, sendState: 'pending', notBefore },
      { merge: true },
    );
  }
  return { ok: true, id: queueId, to: draft.to, body, notBefore };
}

function publicDoc(doc) {
  const data = doc.data() || {};
  const at = data.at || data.createdAt;
  let iso = null;
  if (at && typeof at.toDate === 'function') iso = at.toDate().toISOString();
  else if (typeof at === 'string') iso = at;
  return { id: doc.id, ...data, at: iso, createdAt: iso };
}

export async function listInboundLog(db, uid, businessId, limit = 50) {
  const snap = await businessRef(db, uid, businessId).collection('inboundLog').orderBy('at', 'desc').limit(limit).get();
  return snap.docs.map(publicDoc);
}

export async function listDrafts(db, uid, businessId) {
  const snap = await businessRef(db, uid, businessId)
    .collection('inboundDrafts')
    .where('status', '==', 'pending')
    .limit(20)
    .get();
  return snap.docs.map(publicDoc);
}

export async function listPeople(col, limit = 100) {
  const snap = await col.limit(limit).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export function registerAutoReplyRoutes(app, { db, auth, wsUid, getBusinessDoc, defaultWorkspaceUid }) {
  const people = (kind) => {
    const colOf = (uid, businessId) =>
      businessRef(db, uid, businessId).collection(kind === 'buyers' ? 'buyers' : 'applicants');
    const fromBody = kind === 'buyers' ? buyerFromBody : applicantFromBody;

    app.get(`/api/lead-agent/businesses/:businessId/${kind}`, async (req, res) => {
      const user = await auth(req, res);
      if (!user) return;
      const { businessId } = req.params;
      if (kind === 'buyers') {
        try {
          await ensureLaurenBuyer(db, wsUid(user), businessId);
        } catch (err) {
          console.warn('[buyers] seed failed', err?.message || err);
        }
      }
      const peopleRows = await listPeople(colOf(wsUid(user), businessId));
      return res.json({ [kind]: peopleRows });
    });

    app.post(`/api/lead-agent/businesses/:businessId/${kind}`, async (req, res) => {
      const user = await auth(req, res, { minRole: 'editor' });
      if (!user) return;
      const { businessId } = req.params;
      const fields = fromBody(req.body || {});
      if (kind === 'buyers' && !fields.name && !fields.phone && !fields.email) {
        return res.status(400).json({ error: 'name, phone, or email required' });
      }
      if (kind === 'applicants' && !fields.name && !fields.phone) {
        return res.status(400).json({ error: 'name or phone required' });
      }
      const id = await upsertPerson(colOf(wsUid(user), businessId), fields.phone, fields.email, fields);
      const snap = await colOf(wsUid(user), businessId).doc(id).get();
      return res.json({ [kind === 'buyers' ? 'buyer' : 'applicant']: { id: snap.id, ...snap.data() } });
    });

    app.put(`/api/lead-agent/businesses/:businessId/${kind}/:personId`, async (req, res) => {
      const user = await auth(req, res, { minRole: 'editor' });
      if (!user) return;
      const { businessId, personId } = req.params;
      const ref = colOf(wsUid(user), businessId).doc(personId);
      const existingSnap = await ref.get();
      const fields = fromBody(req.body || {}, existingSnap.exists ? existingSnap.data() : {});
      await ref.set(
        {
          ...fields,
          updatedAt: FieldValue.serverTimestamp(),
          createdAt: existingSnap.exists ? existingSnap.data().createdAt || FieldValue.serverTimestamp() : FieldValue.serverTimestamp(),
        },
        { merge: true },
      );
      const snap = await ref.get();
      return res.json({ [kind === 'buyers' ? 'buyer' : 'applicant']: { id: snap.id, ...snap.data() } });
    });
  };

  people('buyers');
  people('applicants');

  app.get('/api/lead-agent/businesses/:businessId/inbound-log', async (req, res) => {
    const user = await auth(req, res);
    if (!user) return;
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 100);
    const entries = await listInboundLog(db, wsUid(user), req.params.businessId, limit);
    return res.json({ entries });
  });

  app.get('/api/lead-agent/businesses/:businessId/inbound-drafts', async (req, res) => {
    const user = await auth(req, res);
    if (!user) return;
    const drafts = await listDrafts(db, wsUid(user), req.params.businessId);
    return res.json({ drafts });
  });

  app.post('/api/lead-agent/businesses/:businessId/inbound-drafts/:draftId/approve', async (req, res) => {
    const user = await auth(req, res, { minRole: 'editor' });
    if (!user) return;
    const { businessId, draftId } = req.params;
    const business = await getBusinessDoc(db, wsUid(user), businessId);
    try {
      const result = await approveInboundDraft(db, wsUid(user), businessId, draftId, business, req.body?.body);
      return res.json(result);
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message || 'approve failed' });
    }
  });

  app.post('/api/lead-agent/businesses/:businessId/auto-replies/pull', async (req, res) => {
    const user = await auth(req, res, { minRole: 'editor' });
    if (!user) return;
    const result = await pullDueAutoReplies(db, wsUid(user), req.params.businessId);
    return res.json(result);
  });

  app.post('/api/lead-agent/businesses/:businessId/auto-replies/:queueId/sent', async (req, res) => {
    const user = await auth(req, res, { minRole: 'editor' });
    if (!user) return;
    const { businessId, queueId } = req.params;
    const business = await getBusinessDoc(db, wsUid(user), businessId);
    const result = await ackAutoReplySent(db, wsUid(user), businessId, queueId, business);
    if (!result.ok) return res.status(404).json(result);
    return res.json(result);
  });

  if (typeof defaultWorkspaceUid === 'function') {
    ensureLaurenBuyer(db, defaultWorkspaceUid(), 'macrorei').catch((err) => {
      console.warn('[buyers] startup seed failed', err?.message || err);
    });
  }
}
