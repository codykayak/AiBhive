import { randomUUID } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { invalidateBusiness } from './readCache.js';
import { buildPhoneFields, phoneKey } from './phoneQueue.js';
import { normalizePhone } from './smsProvider.js';
import { ingestListRows, previewCsv } from './listIngest.js';

const ID_RE = /^[A-Za-z0-9_.:-]{1,80}$/;
const MAX_IMPORT = 2000;

const OUTCOMES = {
  hot: { pipelineStage: 'Negotiating', status: 'appointment', needsHuman: true, talkedTo: true },
  interested: { pipelineStage: 'Negotiating', status: 'appointment', needsHuman: true, talkedTo: true },
  callback: { pipelineStage: 'Contacted', status: 'replied', talkedTo: true },
  no_answer: { pipelineStage: 'Contacted', status: 'texted', talkedTo: false },
  voicemail: { pipelineStage: 'Contacted', status: 'texted', talkedTo: false },
  not_interested: { pipelineStage: 'Dead', status: 'dead', optedOut: false, talkedTo: true },
  dnc: { pipelineStage: 'Dead', status: 'dead', optedOut: true, dnc: true, talkedTo: true },
  wrong_number: { pipelineStage: 'Dead', status: 'dead', talkedTo: false },
};

function listsCol(db, uid, businessId) {
  return db.collection('lead_agent_workspaces').doc(uid).collection('businesses').doc(businessId).collection('lists');
}

function leadsCol(db, uid, businessId) {
  return db.collection('lead_agent_workspaces').doc(uid).collection('businesses').doc(businessId).collection('leads');
}

function publicList(id, data, stats) {
  return {
    id,
    name: data.name || 'Untitled list',
    createdAt: data.createdAt || null,
    updatedAt: data.updatedAt || null,
    leadCount: Number(data.leadCount || stats?.total || 0),
    stats: stats || data.stats || { total: 0, traced: 0, called: 0, hot: 0, dnc: 0 },
  };
}

function statsFor(leads) {
  const stats = { total: leads.length, traced: 0, called: 0, hot: 0, dnc: 0 };
  for (const lead of leads) {
    if (lead.skipTrace?.tracedAt || lead.familyTracedAt) stats.traced += 1;
    if (lead.lastCallAt || lead.talkedTo) stats.called += 1;
    if (lead.needsHuman || lead.pipelineStage === 'Negotiating' || lead.status === 'appointment') stats.hot += 1;
    if (lead.optedOut || lead.dnc) stats.dnc += 1;
  }
  return stats;
}

function csvEscape(value) {
  const s = String(value ?? '');
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

export function registerListRoutes(app, db, { auth, wsUid }) {
  app.get('/api/lead-agent/businesses/:businessId/lists', async (req, res) => {
    const user = await auth(req, res);
    if (!user) return;
    const uid = wsUid(user);
    const { businessId } = req.params;
    const snap = await listsCol(db, uid, businessId).limit(100).get();
    const lists = [];
    for (const doc of snap.docs) {
      const data = doc.data() || {};
      lists.push(publicList(doc.id, data));
    }
    lists.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return res.json({ lists });
  });

  app.post('/api/lead-agent/businesses/:businessId/lists/preview', async (req, res) => {
    const user = await auth(req, res, { minRole: 'editor' });
    if (!user) return;
    const csv = String(req.body?.csv || '');
    const mapping = req.body?.mapping && typeof req.body.mapping === 'object' ? req.body.mapping : null;
    if (csv) return res.json({ ok: true, ...previewCsv(csv, mapping) });
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    const ingested = ingestListRows(rows, { mapping: mapping || {} });
    return res.json({ ok: true, headers: Object.keys(rows[0] || {}), ...ingested, sample: ingested.leads.slice(0, 5) });
  });

  app.post('/api/lead-agent/businesses/:businessId/lists/import', async (req, res) => {
    const user = await auth(req, res, { minRole: 'editor' });
    if (!user) return;
    const uid = wsUid(user);
    const { businessId } = req.params;
    const name = String(req.body?.name || 'Untitled list').slice(0, 120);
    const csv = String(req.body?.csv || '');
    const mapping = req.body?.mapping && typeof req.body.mapping === 'object' ? req.body.mapping : null;
    let rows = Array.isArray(req.body?.rows) ? req.body.rows : [];
    if (csv) {
      const preview = previewCsv(csv, mapping);
      rows = preview.leads;
    }
    const existingSnap = await leadsCol(db, uid, businessId).limit(5000).get();
    const existing = existingSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const ingested = csv
      ? { leads: rows, skipped: 0, duplicates: 0, mapping: mapping || {}, total: rows.length }
      : ingestListRows(rows, { mapping: mapping || {}, existingLeads: existing });
    if (csv) {
      const again = ingestListRows(rows, { mapping: {}, existingLeads: existing });
      ingested.leads = again.leads.length ? again.leads : rows.filter((lead) => lead.address || lead.propertyAddress);
      ingested.duplicates = again.duplicates;
      ingested.skipped = again.skipped;
    }

    const listId = String(req.body?.listId || `lst-${randomUUID().slice(0, 12)}`);
    if (!ID_RE.test(listId)) return res.status(400).json({ error: 'Invalid list id' });

    let imported = 0;
    const leadIds = [];
    for (const item of ingested.leads.slice(0, MAX_IMPORT)) {
      const id = String(item.id || '').trim() || `list-${randomUUID().slice(0, 16)}`;
      if (!ID_RE.test(id)) continue;
      const phone = item.phone ? normalizePhone(item.phone) : '';
      const phoneFields = phone.replace(/\D/g, '').length >= 10
        ? buildPhoneFields({}, { phone, numbers: [phone] })
        : { phone: phone || '', phones: phone ? [phone] : [] };
      await leadsCol(db, uid, businessId).doc(id).set(
        {
          name: String(item.name || '').slice(0, 200),
          firstName: String(item.firstName || '').slice(0, 80),
          lastName: String(item.lastName || '').slice(0, 80),
          address: String(item.address || '').slice(0, 300),
          city: String(item.city || '').slice(0, 80),
          state: String(item.state || '').slice(0, 40),
          zip: String(item.zip || '').slice(0, 10),
          mailAddress: String(item.mailAddress || '').slice(0, 300),
          mailCity: String(item.mailCity || '').slice(0, 80),
          mailState: String(item.mailState || '').slice(0, 40),
          mailZip: String(item.mailZip || '').slice(0, 10),
          propertyAddress: String(item.propertyAddress || '').slice(0, 500),
          notes: String(item.notes || '').slice(0, 2000),
          email: String(item.email || '').slice(0, 200),
          ...phoneFields,
          listId,
          listName: name,
          status: item.status || 'new',
          pipelineStage: item.pipelineStage || 'New',
          source: 'list-import',
          updatedAt: FieldValue.serverTimestamp(),
          createdAt: FieldValue.serverTimestamp(),
        },
        { merge: true },
      );
      leadIds.push(id);
      imported += 1;
    }

    const now = new Date().toISOString();
    const stats = { total: imported, traced: 0, called: 0, hot: 0, dnc: 0 };
    await listsCol(db, uid, businessId).doc(listId).set({
      name,
      leadIds,
      leadCount: imported,
      stats,
      skipped: ingested.skipped,
      duplicates: ingested.duplicates,
      createdAt: now,
      updatedAt: now,
    });
    invalidateBusiness(uid, businessId);
    return res.json({
      ok: true,
      list: publicList(listId, { name, leadCount: imported, stats, createdAt: now, updatedAt: now }, stats),
      imported,
      skipped: ingested.skipped,
      duplicates: ingested.duplicates,
      mapping: ingested.mapping,
    });
  });

  app.get('/api/lead-agent/businesses/:businessId/lists/:listId', async (req, res) => {
    const user = await auth(req, res);
    if (!user) return;
    const uid = wsUid(user);
    const { businessId, listId } = req.params;
    if (!ID_RE.test(listId)) return res.status(400).json({ error: invalidList() });
    const snap = await listsCol(db, uid, businessId).doc(listId).get();
    if (!snap.exists) return res.status(404).json({ error: 'List not found' });
    const data = snap.data() || {};
    const leadSnap = await leadsCol(db, uid, businessId).where('listId', '==', listId).limit(2000).get();
    const leads = leadSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const stats = statsFor(leads);
    return res.json({ list: publicList(listId, data, stats), leads, stats });
  });

  app.get('/api/lead-agent/businesses/:businessId/lists/:listId/export', async (req, res) => {
    const user = await auth(req, res);
    if (!user) return;
    const uid = wsUid(user);
    const { businessId, listId } = req.params;
    const leadSnap = await leadsCol(db, uid, businessId).where('listId', '==', listId).limit(2000).get();
    const header = ['name', 'address', 'city', 'state', 'zip', 'phone', 'email', 'pipelineStage', 'notes'];
    const lines = [header.join(',')];
    for (const doc of leadSnap.docs) {
      const lead = doc.data() || {};
      lines.push(header.map((key) => csvEscape(lead[key])).join(','));
    }
    return res.json({ ok: true, csv: lines.join('\n'), count: leadSnap.docs.length });
  });

  app.post('/api/lead-agent/businesses/:businessId/leads/:leadId/disposition', async (req, res) => {
    const user = await auth(req, res, { minRole: 'editor' });
    if (!user) return;
    const uid = wsUid(user);
    const { businessId, leadId } = req.params;
    if (!ID_RE.test(leadId)) return res.status(400).json({ error: 'Invalid lead id' });
    const outcome = String(req.body?.outcome || '').trim();
    const rule = OUTCOMES[outcome];
    if (!rule) return res.status(400).json({ error: 'Unknown disposition' });
    const ref = leadsCol(db, uid, businessId).doc(leadId);
    const snap = await ref.get();
    if (!snap.exists) return res.status(404).json({ error: 'Lead not found' });
    const existing = snap.data() || {};
    const note = String(req.body?.note || '').slice(0, 2000);
    const callbackAt = req.body?.callbackAt ? String(req.body.callbackAt).slice(0, 40) : '';
    const phone = req.body?.phone ? normalizePhone(req.body.phone) : existing.phone;
    const timeline = Array.isArray(existing.timeline) ? existing.timeline.slice(-80) : [];
    timeline.push({
      at: new Date().toISOString(),
      type: 'call',
      outcome,
      note,
      phone: phone || '',
    });
    const patch = {
      ...rule,
      lastCallAt: new Date().toISOString(),
      lastContactAt: new Date().toISOString(),
      lastOutcome: outcome,
      timeline,
      updatedAt: FieldValue.serverTimestamp(),
    };
    if (note) patch.notes = [existing.notes, note].filter(Boolean).join('\n').slice(0, 4000);
    if (callbackAt) patch.callbackAt = callbackAt;
    if (req.body?.sellerDeal && typeof req.body.sellerDeal === 'object') {
      patch.sellerDeal = {
        askingPrice: String(req.body.sellerDeal.askingPrice || '').slice(0, 40),
        timeline: String(req.body.sellerDeal.timeline || '').slice(0, 200),
        condition: String(req.body.sellerDeal.condition || '').slice(0, 200),
        occupancy: String(req.body.sellerDeal.occupancy || '').slice(0, 80),
        notes: String(req.body.sellerDeal.notes || '').slice(0, 2000),
      };
    }
    if (outcome === 'dnc' || outcome === 'wrong_number') {
      const phones = [existing.phone, ...(Array.isArray(existing.phones) ? existing.phones : [])].filter(Boolean);
      const phoneInfo = { ...(existing.phoneInfo || {}) };
      for (const number of phones) {
        const key = phoneKey(number) || number;
        phoneInfo[key] = { ...(phoneInfo[key] || {}), dnc: outcome === 'dnc', blocked: true, blockReason: outcome };
      }
      patch.phoneInfo = phoneInfo;
      patch.agentPaused = true;
    }
    await ref.set(patch, { merge: true });
    invalidateBusiness(uid, businessId);
    const next = await ref.get();
    return res.json({ ok: true, lead: { id: next.id, ...next.data() } });
  });

  app.get('/api/lead-agent/businesses/:businessId/callbacks', async (req, res) => {
    const user = await auth(req, res);
    if (!user) return;
    const uid = wsUid(user);
    const { businessId } = req.params;
    const snap = await leadsCol(db, uid, businessId).limit(2000).get();
    const leads = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    const callbacks = leads
      .filter((lead) => lead.callbackAt)
      .sort((a, b) => String(a.callbackAt).localeCompare(String(b.callbackAt)));
    const hot = leads.filter((lead) => lead.needsHuman || lead.pipelineStage === 'Negotiating' || lead.status === 'appointment');
    return res.json({ callbacks, hot, pipeline: statsFor(leads) });
  });
}

function invalidList() {
  return 'Invalid list id';
}
