import admin from 'firebase-admin';
import { FieldValue } from 'firebase-admin/firestore';
import { todayKey } from './automation.js';
import { resolveLeadAgentUser } from './deviceAuth.js';
import { verifyHiveAuth } from '../hiveAuth.js';
import { invalidateBusiness, loadCachedBusiness } from './readCache.js';
import { resolveWorkspaceContext, roleMeets } from './workspaceAccess.js';
import {
  applySpend,
  executeSkipTrace,
  publicSkipTraceStatus,
  roundUsd,
  tracerfyConfig,
  USD_PER_CREDIT,
} from './skipTrace.js';

const ID_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
const MAX_IDS = 50;

function leadsCol(db, uid, businessId) {
  return db.collection('lead_agent_workspaces').doc(uid).collection('businesses').doc(businessId).collection('leads');
}

function spendRef(db, uid, businessId) {
  return db.collection('lead_agent_workspaces').doc(uid).collection('businesses').doc(businessId).collection('skipTrace').doc('totals');
}

let mapApp;
async function resolveMapFirebaseUser(req) {
  const header = String(req.headers.authorization || '');
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token || token.split('.').length !== 3) return null;
  const projectId = process.env.MACROREI_MAP_FIREBASE_PROJECT || 'realestate-map-23692';
  try {
    if (!mapApp) {
      const name = 'macrorei-map';
      mapApp = admin.apps.find((a) => a && a.name === name) || admin.initializeApp({ projectId }, name);
    }
    const decoded = await mapApp.auth().verifyIdToken(token);
    if (!decoded?.uid) return null;
    return { uid: decoded.uid, email: decoded.email || '', map: true };
  } catch {
    return null;
  }
}

async function requireUser(req, res, db, minRole) {
  let raw = await resolveLeadAgentUser(req, verifyHiveAuth);
  if (!raw) raw = await resolveMapFirebaseUser(req);
  if (!raw) {
    const hadBearer = String(req.headers.authorization || '').startsWith('Bearer ');
    res.status(401).json({
      error: hadBearer
        ? 'That sign-in was not accepted for skip tracing.'
        : 'Sign in required or set X-Lead-Agent-Secret on the phone app',
    });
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
  return { ...raw, workspaceUid: ctx.workspaceUid, role: ctx.role };
}

function seedFrom(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const address = String(raw.address || '').slice(0, 300);
  const city = String(raw.city || '').slice(0, 80);
  const state = String(raw.state || '').slice(0, 40);
  const zip = String(raw.zip || '').slice(0, 10);
  const propertyAddress = String(raw.propertyAddress || [address, city, state, zip].filter(Boolean).join(', ')).slice(0, 500);
  return {
    name: String(raw.name || '').slice(0, 200),
    address,
    city,
    state,
    zip,
    propertyAddress,
    firstName: String(raw.firstName || raw.first_name || '').slice(0, 80),
    lastName: String(raw.lastName || raw.last_name || '').slice(0, 80),
  };
}

function publicResult(row) {
  return {
    id: row.id,
    ok: Boolean(row.ok),
    skipped: row.skipped || null,
    hit: Boolean(row.hit),
    creditsDeducted: Number(row.creditsDeducted || 0),
    deceased: Boolean(row.deceased),
    tracedAt: row.tracedAt || null,
    phones: row.phones || row.patch?.skipTrace?.phones || [],
    emails: row.emails || row.patch?.skipTrace?.emails || [],
    relatives: row.relatives || row.patch?.skipTrace?.relatives || [],
    error: row.error || null,
  };
}

async function readSpend(db, uid, businessId) {
  const snap = await spendRef(db, uid, businessId).get();
  return snap.exists ? snap.data() || {} : {};
}

async function loadOne(db, uid, businessId, id, seed) {
  if (!ID_RE.test(id)) return { error: 'Invalid lead id' };
  const ref = leadsCol(db, uid, businessId).doc(id);
  const snap = await ref.get();
  if (snap.exists) return { lead: { id: snap.id, ...snap.data() } };
  const seeded = seedFrom(seed);
  if (!seeded || (!seeded.address && !seeded.propertyAddress)) return { missing: true };
  const doc = {
    ...seeded,
    status: 'new',
    source: 'skip-trace',
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };
  await ref.set(doc);
  return { lead: { id, ...doc } };
}

export function registerSkipTraceRoutes(app, db, { fetchImpl } = {}) {
  const fetchFn = fetchImpl || ((...args) => globalThis.fetch(...args));

  app.get('/api/lead-agent/businesses/:businessId/skip-trace/status', async (req, res) => {
    const user = await requireUser(req, res, db, 'viewer');
    if (!user) return;
    const business = await loadCachedBusiness(db, user.workspaceUid, req.params.businessId);
    const spend = await readSpend(db, user.workspaceUid, req.params.businessId);
    const body = publicSkipTraceStatus(tracerfyConfig(), spend, todayKey(business));
    return res.json(body);
  });

  app.post('/api/lead-agent/businesses/:businessId/leads/skip-trace', async (req, res) => {
    const user = await requireUser(req, res, db, 'editor');
    if (!user) return;
    const ids = [...new Set((Array.isArray(req.body?.leadIds) ? req.body.leadIds : []).map((id) => String(id || '').trim()).filter(Boolean))].slice(0, MAX_IDS);
    if (!ids.length) return res.status(400).json({ error: 'leadIds is required' });
    return runForIds(req, res, db, user, ids, fetchFn);
  });

  app.post('/api/lead-agent/businesses/:businessId/leads/:leadId/skip-trace', async (req, res) => {
    const user = await requireUser(req, res, db, 'editor');
    if (!user) return;
    const id = String(req.params.leadId || '').trim();
    if (!ID_RE.test(id)) return res.status(400).json({ error: 'Invalid lead id' });
    return runForIds(req, res, db, user, [id], fetchFn);
  });
}

async function runForIds(req, res, db, user, ids, fetchFn) {
  const cfg = tracerfyConfig();
  if (!cfg.configured) return res.status(503).json({ error: 'skip tracing not configured' });
  if (!cfg.enabledFlag) {
    return res.status(403).json({
      error: 'Skip tracing is turned off until TRACERFY_ENABLED is set to true.',
      code: 'TRACERFY_DISABLED',
    });
  }
  const { businessId } = req.params;
  const uid = user.workspaceUid;
  const mode = req.body?.mode === 'enhanced' ? 'enhanced' : 'instant';
  const findOwner = req.body?.findOwner !== false && req.body?.find_owner !== false;
  const force = Boolean(req.body?.force);
  const seeds = req.body?.leads && typeof req.body.leads === 'object' ? req.body.leads : {};
  const singleSeed = ids.length === 1 ? req.body?.lead : null;

  const leads = [];
  const missing = [];
  for (const id of ids) {
    const seed = seeds[id] || (ids.length === 1 ? singleSeed : null);
    const loaded = await loadOne(db, uid, businessId, id, seed);
    if (loaded.error) return res.status(400).json({ error: loaded.error });
    if (loaded.missing) missing.push({ id, ok: false, skipped: 'missing', error: 'Lead not found', creditsDeducted: 0 });
    else leads.push(loaded.lead);
  }
  if (!leads.length) {
    return res.status(404).json({ error: 'Lead not found', results: missing.map(publicResult) });
  }

  const business = await loadCachedBusiness(db, uid, businessId);
  const day = todayKey(business);
  const spend = await readSpend(db, uid, businessId);
  const outcome = await executeSkipTrace(leads, {
    mode,
    findOwner,
    force,
    fetchImpl: fetchFn,
    spend,
    dayKey: day,
  });

  for (const row of outcome.results) {
    if (!row.patch) continue;
    await leadsCol(db, uid, businessId).doc(row.id).set(
      { ...row.patch, updatedAt: FieldValue.serverTimestamp() },
      { merge: true },
    );
  }
  const credits = Number(outcome.creditsDeducted || 0);
  const usd = roundUsd(outcome.actualUsd ?? credits * USD_PER_CREDIT);
  let totals = spend;
  if (credits > 0 || usd > 0) {
    totals = applySpend(spend, { dayKey: day, credits, usd });
    await spendRef(db, uid, businessId).set({ ...totals, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  }
  invalidateBusiness(uid, businessId);

  const results = [...missing.map(publicResult), ...outcome.results.map(publicResult)];
  const body = {
    ok: Boolean(outcome.ok),
    mode,
    findOwner,
    creditsDeducted: credits,
    creditsTotal: Number(totals.creditsTotal || 0),
    spentTodayUsd: roundUsd(Number(totals.spendByDay?.[day]?.usd || 0)),
    dailySpendCapUsd: tracerfyConfig().dailySpendCapUsd,
    results,
  };
  if (outcome.error) body.error = outcome.error;
  if (ids.length === 1) body.result = results[0] || null;
  return res.status(outcome.status || 200).json(body);
}
