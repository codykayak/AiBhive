import { randomUUID } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { verifyHiveAuth } from '../hiveAuth.js';
import { DEFAULT_BUSINESSES, getDefaultBusiness } from './businessDefaults.js';
import { generateFirstOutbound, generateSmsReply, resolveFirstOutbound } from './grokAgent.js';
import { recordAbEvent, logOutreach } from '../unified/abStore.js';
import { inferMarket, zip5 } from '../unified/schema.js';
import { isOptOutMessage, normalizePhone, sendLeadSms } from './smsProvider.js';
import { buildWorkModeGuide } from '../macroreiVoiceInstructions.js';
import { resolveLeadAgentUser } from './deviceAuth.js';
import { renderLeadAgentMobileAuthPage } from './mobileAuthHtml.js';
import { clearRagCache, getWebsiteRagContext } from './ragKnowledge.js';
import {
  defaultWorkspaceUid,
  inviteTeamMember,
  listTeamMembers,
  removeTeamMember,
  resolveWorkspaceContext,
  roleMeets,
} from './workspaceAccess.js';
import {
  canSendOutbound,
  getSentTodayLocal,
  personalizeOutbound,
  randomDelayMs,
  todayKey,
} from './automation.js';
import {
  createAutomationCommand,
  readAutomationStatus,
  recordAutomationHeartbeat,
} from './automationControl.js';
import {
  cacheGet,
  cacheSet,
  invalidateBusiness,
  LEADS_TTL_MS,
  leadListLimit,
  leadListSince,
  loadCachedBusiness,
  loadFreshBusiness,
  shouldSkipPhoneOutreachTick,
} from './readCache.js';
import { processInboundSms, incrementDailySms as incrementDailySmsShared } from './inboundHandler.js';
import { registerAutoReplyRoutes } from './inboundAutoReply.js';
import { registerOwnerOutboundTouch, runOutreachTick } from './outreachSequence.js';
import {
  buildPhoneFields,
  findLeadDocByPhone,
  normalizeNumberInputs,
  phoneKey,
  pickNextPhoneTarget,
  sentPatch,
} from './phoneQueue.js';
import {
  assertLeadAgentTwilioWebhook,
  buildInboundReturnCallTwiml,
  leadAgentVoiceWebhookPath,
  recordInboundReturnCall,
  resolveGrokVoiceLine,
} from './inboundVoice.js';
import { registerSkipTraceRoutes } from './skipTraceRoutes.js';
import { registerListRoutes } from './listRoutes.js';
import { registerBuyerEmailRoutes } from './buyerEmailRoutes.js';

const COL = 'lead_agent_workspaces';

function businessRef(db, uid, businessId) {
  return db.collection(COL).doc(uid).collection('businesses').doc(businessId);
}

function leadsRef(db, uid, businessId) {
  return businessRef(db, uid, businessId).collection('leads');
}

function messagesRef(db, uid, businessId, leadId) {
  return leadsRef(db, uid, businessId).doc(leadId).collection('messages');
}

function wsUid(user) {
  return user.workspaceUid || user.uid;
}

async function requireAuth(req, res, db, { minRole = 'viewer' } = {}) {
  const raw = await resolveLeadAgentUser(req, verifyHiveAuth);
  if (!raw) {
    res.status(401).json({ error: 'Sign in required or set X-Lead-Agent-Secret on the phone app' });
    return null;
  }
  const ctx = await resolveWorkspaceContext(db, raw);
  if (!ctx?.workspaceUid) {
    res.status(403).json({ error: 'No workspace access' });
    return null;
  }
  if (!roleMeets(ctx.role, minRole)) {
    res.status(403).json({ error: 'Insufficient permissions for this action', role: ctx.role, need: minRole });
    return null;
  }
  return { ...raw, workspaceUid: ctx.workspaceUid, role: ctx.role, isOwner: ctx.isOwner };
}

function mergeBusiness(defaults, stored) {
  return { ...defaults, ...stored, id: stored?.id || defaults?.id };
}

async function getBusinessDoc(db, uid, businessId) {
  return loadCachedBusiness(db, uid, businessId);
}

async function getFreshBusinessDoc(db, uid, businessId) {
  return loadFreshBusiness(db, uid, businessId);
}

async function incrementDailySms(db, uid, businessId) {
  return incrementDailySmsShared(db, uid, businessId);
}

async function canSendSms(business) {
  const limit = Number(business.dailySmsLimit || 50);
  const sentToday = getSentTodayLocal(business);
  return {
    allowed: sentToday < limit,
    sentToday,
    limit,
    dayKey: todayKey(business),
    suggested: business.dailySmsSuggested || Math.min(25, limit),
  };
}

export function registerLeadAgentRoutes(app, db) {
  const auth = (req, res, opts) => requireAuth(req, res, db, opts);
  registerSkipTraceRoutes(app, db);
  registerListRoutes(app, db, { auth, wsUid });
  registerBuyerEmailRoutes(app, db, { auth });
  registerAutoReplyRoutes(app, {
    db,
    auth,
    wsUid,
    getBusinessDoc,
    defaultWorkspaceUid,
  });

  /** Google sign-in for mobile app (redirects back with ?idToken=) */
  app.get('/api/lead-agent/auth/mobile', (req, res) => {
    const redirect = String(req.query.redirect || 'leadagent://auth').slice(0, 500);
    res.type('html').send(renderLeadAgentMobileAuthPage(redirect));
  });

  app.get('/api/lead-agent/workspace/me', async (req, res) => {
    const user = await auth(req, res);
    if (!user) return;
    const members = await listTeamMembers(db, wsUid(user));
    const joinUrl = `${req.protocol}://${req.get('host')}/api/lead-agent/auth/mobile`;
    return res.json({
      workspaceUid: wsUid(user),
      role: user.role,
      email: user.email,
      device: Boolean(user.device),
      defaultWorkspaceUid: defaultWorkspaceUid(),
      joinUrl,
      inviteMessage: `Join our MacroREI marketing list on Lead Agent — sign in with Google: ${joinUrl}`,
      ...members,
    });
  });

  app.post('/api/lead-agent/workspace/invite', async (req, res) => {
    const user = await auth(req, res, { minRole: 'owner' });
    if (!user) return;
    try {
      const invited = await inviteTeamMember(
        db,
        wsUid(user),
        user.role,
        req.body?.email,
        req.body?.role || 'viewer',
      );
      const joinUrl = `${req.protocol}://${req.get('host')}/api/lead-agent/auth/mobile`;
      return res.json({
        ok: true,
        ...invited,
        joinUrl,
        message: `Ask them to install Lead Agent, sign in with Google (${invited.email}), then open MacroREI leads.`,
      });
    } catch (e) {
      return res.status(400).json({ error: e.message || 'invite failed' });
    }
  });

  app.delete('/api/lead-agent/workspace/members/:email', async (req, res) => {
    const user = await auth(req, res, { minRole: 'owner' });
    if (!user) return;
    try {
      const result = await removeTeamMember(db, wsUid(user), user.role, req.params.email);
      return res.json(result);
    } catch (e) {
      return res.status(400).json({ error: e.message || 'remove failed' });
    }
  });

  /** Public health for mobile app connectivity check */
  app.get('/api/lead-agent/health', (_req, res) => {
    const grok = Boolean(process.env.XAI_API_KEY || process.env.GROK_API_KEY);
    res.json({
      ok: true,
      grok,
      grokHint: grok
        ? null
        : 'Set XAI_API_KEY or GROK_API_KEY on Cloud Run service aibhive (us-west1), then deploy a new revision.',
      defaults: DEFAULT_BUSINESSES.map((b) => ({ id: b.id, name: b.name })),
    });
  });

  app.get('/api/lead-agent/defaults', (_req, res) => {
    res.json({ businesses: DEFAULT_BUSINESSES });
  });

  /** Call forwarding + Grok voice setup (MacroREI test run) */
  app.get('/api/lead-agent/work-mode/:businessId', (req, res) => {
    const { businessId } = req.params;
    if (businessId === 'macrorei') {
      const guide = buildWorkModeGuide();
      const uid = defaultWorkspaceUid();
      return res.json({
        ...guide,
        twilioVoiceWebhook: leadAgentVoiceWebhookPath('macrorei', uid),
        twilioVoiceWebhookNote:
          'In Twilio Console → your Lead Agent number → Voice → A call comes in → Webhook POST to this URL (return calls hit Grok voice).',
      });
    }
    return res.status(404).json({
      error: 'Work mode guide not configured for this business yet.',
      businessId,
    });
  });

  app.get('/api/lead-agent/twilio/voice/setup', (req, res) => {
    const businessId = String(req.query.businessId || 'macrorei');
    const uid = String(req.query.uid || defaultWorkspaceUid());
    const grok = resolveGrokVoiceLine(businessId);
    res.json({
      businessId,
      uid,
      grokVoiceLine: grok,
      voiceWebhookPath: leadAgentVoiceWebhookPath(businessId, uid),
      smsWebhookPath: `/api/lead-agent/twilio/inbound?businessId=${encodeURIComponent(businessId)}&uid=${encodeURIComponent(uid)}`,
      steps: [
        'Twilio Console → Phone Numbers → your outbound/SMS number.',
        'Voice → A call comes in → Webhook → POST → paste voiceWebhookPath on your public base URL (e.g. https://aibhive.com).',
        'Save. When a lead calls back that number, AiBhive bridges the call to your xAI Grok voice line.',
        'Set MACROREI_GROK_VOICE_PHONE_E164 to the number attached in xAI Voice Agent Builder (must differ from TWILIO_FROM_NUMBER).',
      ],
    });
  });

  app.get('/api/lead-agent/businesses', async (req, res) => {
    const user = await auth(req, res);
    if (!user) return;
    const snap = await db.collection(COL).doc(wsUid(user)).collection('businesses').get();
    const stored = snap.docs.map((d) => d.data());
    const byId = new Map(stored.map((b) => [b.id, b]));
    const merged = DEFAULT_BUSINESSES.map((d) => mergeBusiness(d, byId.get(d.id) || {}));
    for (const b of stored) {
      if (!DEFAULT_BUSINESSES.some((d) => d.id === b.id)) merged.push(b);
    }
    return res.json({ businesses: merged });
  });

  app.put('/api/lead-agent/businesses/:businessId', async (req, res) => {
    const user = await auth(req, res, { minRole: 'owner' });
    if (!user) return;
    const { businessId } = req.params;
    const body = req.body || {};
    const defaults = getDefaultBusiness(businessId) || {};
    const payload = {
      ...defaults,
      ...body,
      id: businessId,
      updatedAt: FieldValue.serverTimestamp(),
    };
    delete payload.twilioToken;
    // The daily send counter is server-owned; a settings save must never overwrite it.
    for (const k of Object.keys(payload)) if (k === 'smsSentByDay' || k.startsWith('smsSentByDay.')) delete payload[k];
    if (body.twilioToken) payload.twilioTokenSet = true;
    await businessRef(db, wsUid(user), businessId).set(payload, { merge: true });
    invalidateBusiness(wsUid(user), businessId);
    if (body.twilioToken) {
      await businessRef(db, wsUid(user), businessId).collection('secrets').doc('twilio').set(
        { token: body.twilioToken, updatedAt: FieldValue.serverTimestamp() },
        { merge: true },
      );
    }
    const merged = await getBusinessDoc(db, wsUid(user), businessId);
    return res.json({ business: { ...merged, twilioToken: undefined } });
  });

  app.get('/api/lead-agent/businesses/:businessId/leads/summary', async (req, res) => {
    const user = await auth(req, res);
    if (!user) return;
    const { businessId } = req.params;
    const uid = wsUid(user);
    const cacheKey = `summary:${uid}:${businessId}`;
    const hit = cacheGet(cacheKey);
    if (hit) return res.json(hit);
    const business = await getBusinessDoc(db, uid, businessId);
    const [textedSnap, repliedSnap] = await Promise.all([
      leadsRef(db, uid, businessId).where('status', '==', 'texted').limit(15).get(),
      leadsRef(db, uid, businessId).where('status', '==', 'replied').limit(15).get(),
    ]);
    const mapLead = (d) => ({ id: d.id, name: d.data().name || '', phone: d.data().phone || '', status: d.data().status || '' });
    const body = {
      ok: true,
      businessId,
      dayKey: todayKey(business),
      sentToday: getSentTodayLocal(business),
      dailySmsLimit: Number(business.dailySmsLimit || 25),
      counts: { texted: textedSnap.size, replied: repliedSnap.size },
      texted: textedSnap.docs.map(mapLead),
      replied: repliedSnap.docs.map(mapLead),
    };
    cacheSet(cacheKey, body, LEADS_TTL_MS);
    return res.json(body);
  });

  app.get('/api/lead-agent/businesses/:businessId/leads', async (req, res) => {
    const user = await auth(req, res);
    if (!user) return;
    const { businessId } = req.params;
    const uid = wsUid(user);
    const limit = leadListLimit(req.query.limit);
    const since = leadListSince(req.query.since);
    const cacheKey = `leads:${uid}:${businessId}:${limit}:${since ? since.toISOString() : ''}`;
    const hit = cacheGet(cacheKey);
    if (hit) return res.json(hit);
    let query = leadsRef(db, uid, businessId);
    if (since) query = query.where('updatedAt', '>', since);
    const snap = await query.orderBy('updatedAt', 'desc').limit(limit).get();
    const body = {
      leads: snap.docs.map((d) => ({ id: d.id, ...d.data() })),
      limit,
      since: since ? since.toISOString() : null,
    };
    cacheSet(cacheKey, body, LEADS_TTL_MS);
    return res.json(body);
  });

  app.put('/api/lead-agent/businesses/:businessId/leads/:leadId', async (req, res) => {
    const user = await auth(req, res, { minRole: 'editor' });
    if (!user) return;
    const { businessId, leadId } = req.params;
    const { phoneNumbers, phones: phonesIn, phoneInfo: _ignoredInfo, hasPendingPhones: _ignoredPending, ...body } = req.body || {};
    const ref = leadsRef(db, wsUid(user), businessId).doc(leadId);
    const existingSnap = await ref.get();
    const existing = existingSnap.exists ? existingSnap.data() : {};
    // Only touch phone fields when the caller sent a phone or a phoneNumbers list.
    // (Omitting both must not blank the primary number.)
    const touchPhones = body.phone != null || Array.isArray(phoneNumbers) || Array.isArray(phonesIn);
    const phoneFields = touchPhones
      ? buildPhoneFields(existing, {
          phone: body.phone != null ? normalizePhone(body.phone) : undefined,
          numbers: [...(Array.isArray(phoneNumbers) ? phoneNumbers : []), ...(Array.isArray(phonesIn) ? phonesIn : [])],
        })
      : {};
    await ref.set(
      {
        ...body,
        ...phoneFields,
        updatedAt: FieldValue.serverTimestamp(),
        createdAt: body.createdAt || existing.createdAt || FieldValue.serverTimestamp(),
      },
      { merge: true },
    );
    invalidateBusiness(wsUid(user), businessId);
    const snap = await leadsRef(db, wsUid(user), businessId).doc(leadId).get();
    return res.json({ lead: { id: snap.id, ...snap.data() } });
  });

  app.post('/api/lead-agent/businesses/:businessId/leads/import', async (req, res) => {
    const user = await auth(req, res, { minRole: 'editor' });
    if (!user) return;
    const { businessId } = req.params;
    const items = Array.isArray(req.body?.leads) ? req.body.leads : [];
    let imported = 0;
    // Numbers already on any lead are not attached to a second lead (one text per number, ever).
    const takenBy = new Map();
    if (items.some((it) => Array.isArray(it.phones) || Array.isArray(it.phoneNumbers))) {
      const all = await leadsRef(db, wsUid(user), businessId).select('phone', 'phones').get();
      for (const d of all.docs) {
        const data = d.data();
        for (const n of [data.phone, ...(Array.isArray(data.phones) ? data.phones : [])]) {
          const k = phoneKey(n);
          if (k) takenBy.set(k, d.id);
        }
      }
    }
    for (const item of items.slice(0, 500)) {
      const listed = normalizeNumberInputs([
        ...(Array.isArray(item.phoneNumbers) ? item.phoneNumbers : []),
        ...(Array.isArray(item.phones) ? item.phones : []),
        ...(item.phone ? [item.phone] : []),
      ]);
      const id = String(item.id || randomUUID());
      const usable = listed.filter((n) => !takenBy.has(n.key) || takenBy.get(n.key) === id);
      const primaryKey = phoneKey(item.phone);
      const primary = usable.find((n) => n.key === primaryKey) || usable[0];
      if (listed.length && !usable.length) continue; // every number already belongs to another lead
      const phone = primary ? primary.phone : normalizePhone(item.phone);
      if (phone.replace(/\D/g, '').length < 10) continue;
      for (const n of usable) takenBy.set(n.key, id);
      const existingSnap = await leadsRef(db, wsUid(user), businessId).doc(id).get();
      const phoneFields = buildPhoneFields(existingSnap.exists ? existingSnap.data() : {}, {
        phone,
        numbers: usable,
      });
      await leadsRef(db, wsUid(user), businessId).doc(id).set(
        {
          name: String(item.name || '').slice(0, 200),
          ...phoneFields,
          propertyAddress: String(item.propertyAddress || item.notes || '').slice(0, 500),
          notes: String(item.notes || item.propertyAddress || '').slice(0, 2000),
          status: item.status || 'new',
          talkedTo: Boolean(item.talkedTo),
          agentPaused: Boolean(item.agentPaused),
          updatedAt: FieldValue.serverTimestamp(),
          createdAt: item.createdAt || FieldValue.serverTimestamp(),
        },
        { merge: true },
      );
      imported++;
    }
    invalidateBusiness(wsUid(user), businessId);
    return res.json({ imported, total: items.length });
  });

  app.get('/api/lead-agent/businesses/:businessId/leads/:leadId/messages', async (req, res) => {
    const user = await auth(req, res);
    if (!user) return;
    const { businessId, leadId } = req.params;
    const snap = await messagesRef(db, wsUid(user), businessId, leadId).orderBy('at', 'asc').limit(200).get();
    return res.json({ messages: snap.docs.map((d) => ({ id: d.id, ...d.data() })) });
  });

  app.post('/api/lead-agent/businesses/:businessId/leads/:leadId/send', async (req, res) => {
    const user = await auth(req, res, { minRole: 'editor' });
    if (!user) return;
    const { businessId, leadId } = req.params;
    const business = await getBusinessDoc(db, wsUid(user), businessId);
    const quota = await canSendSms(business);
    if (!quota.allowed) {
      return res.status(429).json({ error: 'Daily SMS limit reached', ...quota });
    }
    const leadSnap = await leadsRef(db, wsUid(user), businessId).doc(leadId).get();
    if (!leadSnap.exists) return res.status(404).json({ error: 'Lead not found' });
    const lead = leadSnap.data();
    if (lead.agentPaused || lead.optedOut) {
      return res.status(400).json({ error: lead.optedOut ? 'Lead opted out' : 'Agent paused for lead' });
    }
    const body = req.body?.body || (await generateFirstOutbound({ business, lead: { id: leadId, ...lead }, db }));
    const result = await sendLeadSms({ business, to: lead.phone, body });
    await messagesRef(db, wsUid(user), businessId, leadId).add({
      direction: 'outbound',
      body,
      provider: result.provider || business.smsProvider,
      at: FieldValue.serverTimestamp(),
      automated: Boolean(req.body?.automated),
    });
    await leadsRef(db, wsUid(user), businessId).doc(leadId).set(
      { status: 'texted', lastContactAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp() },
      { merge: true },
    );
    if (result.sent) await incrementDailySms(db, wsUid(user), businessId);
    if (result.sent && (lead.leadRole || 'owner') === 'owner') {
      await registerOwnerOutboundTouch(db, wsUid(user), businessId, leadId, { via: 'lead-agent-send' }, business);
    }
    return res.json({ ...result, body, quota: { ...quota, sentToday: quota.sentToday + (result.sent ? 1 : 0) } });
  });

  app.post('/api/lead-agent/businesses/:businessId/inbound', async (req, res) => {
    const user = await auth(req, res, { minRole: 'editor' });
    if (!user) return;
    const { businessId } = req.params;
    const business = await getBusinessDoc(db, wsUid(user), businessId);
    try {
      const result = await processInboundSms(db, wsUid(user), businessId, business, req.body || {});
      // Phone-mode Grok replies are sent on-device; only count toward the daily cap when the server actually sent SMS (Twilio).
      if (result.outbound?.sent) await incrementDailySms(db, wsUid(user), businessId);
      return res.json(result);
    } catch (e) {
      return res.status(400).json({ error: e.message || 'inbound failed' });
    }
  });

  /** Phone app: plan next outbound (server-side lead list) */
  app.post('/api/lead-agent/businesses/:businessId/outbound-next', async (req, res) => {
    const user = await auth(req, res, { minRole: 'editor' });
    if (!user) return;
    const { businessId } = req.params;
    const business = await getFreshBusinessDoc(db, wsUid(user), businessId);
    const quota = canSendOutbound(business);
    if (!quota.ok) return res.status(429).json({ error: quota.reason, ...quota });

    const exclude = new Set(
      (Array.isArray(req.body?.excludePhones) ? req.body.excludePhones : [])
        .map((p) => normalizePhone(p))
        .filter(Boolean),
    );
    // Server-side queue: one entry per phone number, not per lead. The phone's own lead
    // cache (req.body.leads) is ignored because it only knows each lead's primary number.
    const pendingSnap = await leadsRef(db, wsUid(user), businessId).where('hasPendingPhones', '==', true).limit(120).get();
    let pool = pendingSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    let target = pickNextPhoneTarget(pool, { exclude, preferAddress: business?.id === 'macrorei' });
    if (!target) {
      // Leads imported before multi-number support have no hasPendingPhones flag.
      const legacySnap = await leadsRef(db, wsUid(user), businessId).where('status', '==', 'new').limit(25).get();
      pool = legacySnap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((l) => l.hasPendingPhones === undefined);
      target = pickNextPhoneTarget(pool, { exclude, preferAddress: business?.id === 'macrorei' });
    }
    if (!target) return res.json({ done: true, reason: 'no_leads', quota });

    const { lead, entry } = target;
    const resolved = await resolveFirstOutbound({ business, lead, db });
    const body = req.body?.body || resolved.body;
    if (resolved.variant) {
      await leadsRef(db, wsUid(user), businessId).doc(lead.id).set(
        { abVariant: resolved.variant, updatedAt: FieldValue.serverTimestamp() },
        { merge: true },
      );
    }
    return res.json({
      done: false,
      leadId: lead.id,
      phone: entry.phone,
      phoneType: entry.type || null,
      numbersTextedForLead: target.textedCount,
      numbersRemainingForLead: target.remaining,
      body,
      waitMs: randomDelayMs(business),
      quota,
    });
  });

  app.post('/api/lead-agent/device/refresh-rag/:businessId', async (req, res) => {
    const user = await auth(req, res, { minRole: 'owner' });
    if (!user) return;
    clearRagCache(req.params.businessId);
    const text = await getWebsiteRagContext(req.params.businessId);
    return res.json({ ok: true, chars: text.length });
  });

  /** Operator: ask the phone to start, restart, or stop unattended outreach. */
  app.post('/api/lead-agent/businesses/:businessId/automation/command', async (req, res) => {
    const user = await auth(req, res, { minRole: 'owner' });
    if (!user) return;
    const { businessId } = req.params;
    const business = await getBusinessDoc(db, wsUid(user), businessId);
    try {
      const result = await createAutomationCommand(db, {
        uid: wsUid(user),
        businessId,
        action: req.body?.action,
        commandId: req.body?.commandId,
        requestedBy: user.email || user.uid,
        to: req.body?.to,
        text: req.body?.body,
        business,
      });
      return res.json({ ok: true, ...result });
    } catch (e) {
      return res.status(e.status || 500).json({ error: e.message || 'command failed' });
    }
  });

  /** Phone: alive/running heartbeat. Response includes any pending command. */
  app.post('/api/lead-agent/businesses/:businessId/automation/heartbeat', async (req, res) => {
    const user = await auth(req, res, { minRole: 'editor' });
    if (!user) return;
    const { businessId } = req.params;
    const business = await getBusinessDoc(db, wsUid(user), businessId);
    try {
      const result = await recordAutomationHeartbeat(db, {
        uid: wsUid(user),
        businessId,
        body: req.body || {},
        business,
      });
      return res.json(result);
    } catch (e) {
      return res.status(500).json({ error: e.message || 'heartbeat failed' });
    }
  });

  /** Operator: last heartbeat, running flag, pending command, today's sends. */
  app.get('/api/lead-agent/businesses/:businessId/automation/status', async (req, res) => {
    const user = await auth(req, res);
    if (!user) return;
    const { businessId } = req.params;
    const status = await readAutomationStatus(db, { uid: wsUid(user), businessId });
    return res.json(status);
  });

  /** Device reports outbound SMS sent via cell (increments quota) */
  app.post('/api/lead-agent/businesses/:businessId/device-sent', async (req, res) => {
    const user = await auth(req, res, { minRole: 'editor' });
    if (!user) return;
    const { businessId } = req.params;
    const { leadId, body, to } = req.body || {};
    await incrementDailySms(db, wsUid(user), businessId);
    await businessRef(db, wsUid(user), businessId).set(
      { automationLastSendAt: new Date().toISOString(), updatedAt: FieldValue.serverTimestamp() },
      { merge: true },
    );
    invalidateBusiness(wsUid(user), businessId);
    if (leadId) {
      await messagesRef(db, wsUid(user), businessId, leadId).add({
        direction: 'outbound',
        body,
        to: normalizePhone(to) || null,
        provider: 'phone',
        at: FieldValue.serverTimestamp(),
        automated: Boolean(req.body?.automated),
      });
      const leadRef = leadsRef(db, wsUid(user), businessId).doc(leadId);
      const leadSnap = await leadRef.get();
      // Record which number got the text so the others can still be queued (and this one never repeats).
      const numberPatch = leadSnap.exists && to ? sentPatch(leadSnap.data(), to) : {};
      const leadData = leadSnap.exists ? leadSnap.data() || {} : {};
      await leadRef.set(
        {
          status: 'texted',
          textCount: FieldValue.increment(1),
          ...numberPatch,
          lastContactAt: FieldValue.serverTimestamp(),
          lastOutreachAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true },
      );
      if (leadData.abVariant) {
        await recordAbEvent(db, leadData.abVariant, 'send');
      }
      await logOutreach(db, {
        leadId,
        market: inferMarket(leadData),
        zip: zip5(leadData.zip),
        abVariant: leadData.abVariant || null,
        direction: 'outbound',
        channel: 'sms',
        body,
        phone: to,
      });
    }
    const business = await getFreshBusinessDoc(db, wsUid(user), businessId);
    const quota = await canSendSms(business);
    return res.json({ ok: true, to: normalizePhone(to), quota });
  });

  /** Twilio inbound SMS webhook (optional) */
  app.post('/api/lead-agent/twilio/inbound', async (req, res) => {
    if (!assertLeadAgentTwilioWebhook(req)) {
      return res.status(403).send('Forbidden');
    }
    const from = normalizePhone(req.body?.From);
    const body = req.body?.Body || '';
    const businessId = req.query.businessId || 'macrorei';
    const uid = req.query.uid;
    if (!uid) return res.status(400).send('uid required');
    req.headers.authorization = req.headers.authorization || '';
    // Internal forward — reuse inbound handler logic inline
    const business = await getBusinessDoc(db, uid, businessId);
    let leadId;
    const found = await findLeadDocByPhone(leadsRef(db, uid, businessId), from);
    let lead = null;
    if (found) {
      leadId = found.id;
      lead = found.data();
    } else {
      leadId = db.collection('_').doc().id;
      lead = { phone: from, status: 'replied' };
      await leadsRef(db, uid, businessId).doc(leadId).set({ ...lead, createdAt: FieldValue.serverTimestamp() });
    }
    await messagesRef(db, uid, businessId, leadId).add({ direction: 'inbound', body, at: FieldValue.serverTimestamp() });
    const historySnap = await messagesRef(db, uid, businessId, leadId).orderBy('at', 'asc').limit(30).get();
    const history = historySnap.docs.map((d) => {
      const m = d.data();
      return { role: m.direction === 'outbound' ? 'assistant' : 'user', text: m.body };
    });
    const ai = await generateSmsReply({ business, lead, history, inbound: body });
    if (ai.reply && !isOptOutMessage(body)) {
      res.set('Content-Type', 'text/xml');
      return res.send(`<?xml version="1.0" encoding="UTF-8"?><Response><Message>${escapeXml(ai.reply)}</Message></Response>`);
    }
    res.set('Content-Type', 'text/xml');
    return res.send('<?xml version="1.0" encoding="UTF-8"?><Response></Response>');
  });

  /** Twilio inbound VOICE — return calls bridged to Grok voice (xAI PSTN line) */
  app.post('/api/lead-agent/twilio/voice/inbound', async (req, res) => {
    if (!assertLeadAgentTwilioWebhook(req)) {
      return res.status(403).type('text/plain').send('Forbidden');
    }
    const from = normalizePhone(req.body?.From);
    const callSid = String(req.body?.CallSid || '');
    const businessId = String(req.query.businessId || 'macrorei');
    const uid = String(req.query.uid || defaultWorkspaceUid());
    const grok = resolveGrokVoiceLine(businessId);
    const twilioFrom = process.env.TWILIO_FROM_NUMBER || '';

    let leadName = '';
    try {
      const recorded = await recordInboundReturnCall(db, uid, businessId, from, {
        callSid,
        summary: `Return call from ${from} → Grok ${grok.display}`,
      });
      leadName = recorded.lead?.name || '';
    } catch (e) {
      console.error('[lead-agent/twilio/voice/inbound] record', e);
    }

    const xml = buildInboundReturnCallTwiml({
      grokE164: grok.e164,
      leadName,
      twilioFromE164: twilioFrom,
    });
    res.type('text/xml');
    return res.send(xml);
  });

  /** Paced owner + relative outreach (Cloud Scheduler / manual). */
  app.post('/api/lead-agent/outreach/tick', async (req, res) => {
    const secret = process.env.CRON_SECRET || process.env.LEAD_AGENT_CRON_SECRET;
    if (secret) {
      const provided = req.get('X-Cron-Secret') || req.get('x-cron-secret') || '';
      if (provided !== secret) return res.status(401).json({ error: 'Unauthorized cron request' });
    }
    const businessId = String(req.body?.businessId || req.query?.businessId || 'macrorei');
    const uid = defaultWorkspaceUid();
    try {
      const business = await getBusinessDoc(db, uid, businessId);
      if (shouldSkipPhoneOutreachTick(business)) {
        return res.json({ ok: true, skipped: true, reason: 'phone_sms_provider', businessId, uid });
      }
      const result = await runOutreachTick(db, uid, businessId, business, {
        limit: Number(req.body?.limit || 8),
        reloadBusiness: async () => getBusinessDoc(db, uid, businessId),
      });
      return res.json({ businessId, uid, ...result });
    } catch (e) {
      console.error('[lead-agent/outreach/tick]', e);
      return res.status(500).json({ error: e.message || 'outreach tick failed' });
    }
  });
}

function escapeXml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
