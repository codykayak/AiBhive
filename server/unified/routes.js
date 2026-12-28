import { resolveLeadAgentUser } from '../leadAgent/deviceAuth.js';
import { readDailyTokenLog } from '../grok/dailyTokenLog.js';
import { readAbResults } from './abStore.js';
import { generateBothOpeners } from './generateOpener.js';
import { applyDistressScore, sortByDistress } from './distressScore.js';
import { filterUnifiedLeads } from './filters.js';
import { bulkImportUnified, migrateUnifiedFirestore } from './migrate.js';
import { COLLECTIONS, inferMarket, matchBuyersForLead } from './schema.js';
import { openerMode } from './abOpener.js';

async function requireLeadOrEmployee(req, res, db, requireEmployee) {
  const device = await resolveLeadAgentUser(req, db).catch(() => null);
  if (device) return device;
  if (requireEmployee) return requireEmployee(req, res, db);
  res.status(401).json({ error: 'Auth required' });
  return null;
}

async function loadUnifiedLeads(db) {
  if (!db) return [];
  const snap = await db.collection(COLLECTIONS.leads).limit(2000).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

async function loadBuyers(db) {
  if (!db) return [];
  const snap = await db.collection(COLLECTIONS.buyers).limit(2000).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export function registerUnifiedRoutes(app, db, { requireEmployee } = {}) {
  app.get('/api/unified/ab-status', async (req, res) => {
    const user = await requireLeadOrEmployee(req, res, db, requireEmployee);
    if (!user) return;
    const status = await readAbResults(db);
    return res.json({ ok: true, ...status });
  });

  app.get('/api/unified/token-usage', async (req, res) => {
    const user = await requireLeadOrEmployee(req, res, db, requireEmployee);
    if (!user) return;
    const date = String(req.query.date || '').slice(0, 10) || undefined;
    const log = await readDailyTokenLog(db, date);
    return res.json({ ok: true, ...log });
  });

  app.get('/api/unified/leads', async (req, res) => {
    const user = await requireLeadOrEmployee(req, res, db, requireEmployee);
    if (!user) return;
    const leads = sortByDistress((await loadUnifiedLeads(db)).map((row) => ({ ...row, ...applyDistressScore(row) })));
    const filtered = filterUnifiedLeads(leads, {
      market: req.query.market,
      zip: req.query.zip,
      responseStatus: req.query.responseStatus || req.query.status,
    });
    const buyers = await loadBuyers(db);
    const withBuyers = filtered.map((lead) => ({
      ...lead,
      matchedBuyers: matchBuyersForLead(lead, buyers).map((b) => ({
        id: b.id,
        entityName: b.entityName,
        zip: b.zip,
        market: inferMarket(b),
        strategyType: b.strategyType,
        lastPurchaseDate: b.lastPurchaseDate,
      })),
    }));
    return res.json({ ok: true, count: withBuyers.length, leads: withBuyers });
  });

  app.get('/api/unified/leads.csv', async (req, res) => {
    const user = await requireLeadOrEmployee(req, res, db, requireEmployee);
    if (!user) return;
    const leads = sortByDistress((await loadUnifiedLeads(db)).map((row) => ({ ...row, ...applyDistressScore(row) })));
    const filtered = filterUnifiedLeads(leads, {
      market: req.query.market,
      zip: req.query.zip,
      responseStatus: req.query.responseStatus || req.query.status,
    });
    const header = [
      'distress_score',
      'distress_reason',
      'distress_band',
      'market',
      'zip',
      'county',
      'propertyAddress',
      'ownerName',
      'responseStatus',
      'abVariant',
    ];
    const lines = [header.join(',')];
    for (const lead of filtered) {
      lines.push(
        header
          .map((key) => `"${String(lead[key] ?? '').replace(/"/g, '""')}"`)
          .join(','),
      );
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="distress-leads.csv"');
    return res.send(lines.join('\n'));
  });

  app.get('/api/unified/buyers', async (req, res) => {
    const user = await requireLeadOrEmployee(req, res, db, requireEmployee);
    if (!user) return;
    const market = String(req.query.market || 'all');
    const zip = String(req.query.zip || '');
    let buyers = await loadBuyers(db);
    if (market !== 'all') buyers = buyers.filter((b) => inferMarket(b) === market);
    if (zip) buyers = buyers.filter((b) => String(b.zip || '').startsWith(zip.slice(0, 5)));
    return res.json({ ok: true, buyers });
  });

  app.get('/api/unified/outreach', async (req, res) => {
    const user = await requireLeadOrEmployee(req, res, db, requireEmployee);
    if (!user) return;
    const leadId = String(req.query.leadId || '');
    let query = db.collection(COLLECTIONS.outreachLog).limit(200);
    const snap = await query.get();
    let rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    if (leadId) rows = rows.filter((r) => r.leadId === leadId);
    if (req.query.market && req.query.market !== 'all') {
      rows = rows.filter((r) => r.market === req.query.market);
    }
    return res.json({ ok: true, entries: rows });
  });

  app.post('/api/unified/migrate', async (req, res) => {
    const user = requireEmployee ? await requireEmployee(req, res, db) : null;
    if (!user) return;
    try {
      const result = await migrateUnifiedFirestore(db, {
        extraLeads: req.body?.leads || [],
        buyers: req.body?.buyers || [],
        businessId: req.body?.businessId || 'macrorei',
      });
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: err.message || 'migrate failed' });
    }
  });

  app.post('/api/unified/import', async (req, res) => {
    const user = requireEmployee ? await requireEmployee(req, res, db) : null;
    if (!user) return;
    try {
      const result = await bulkImportUnified(db, req.body || {});
      return res.json(result);
    } catch (err) {
      return res.status(500).json({ error: err.message || 'import failed' });
    }
  });

  app.post('/api/unified/score', async (req, res) => {
    const user = await requireLeadOrEmployee(req, res, db, requireEmployee);
    if (!user) return;
    const leads = Array.isArray(req.body?.leads) ? req.body.leads : await loadUnifiedLeads(db);
    const scored = sortByDistress(leads.map((row) => ({ ...row, ...applyDistressScore(row) })));
    return res.json({ ok: true, leads: scored });
  });

  app.post('/api/lead-agent/businesses/:businessId/opener-preview', async (req, res) => {
    const user = await resolveLeadAgentUser(req, db).catch(() => null);
    if (!user) return res.status(401).json({ error: 'Auth required' });
    const lead = req.body?.lead || {};
    const both = await generateBothOpeners(lead);
    return res.json({
      ok: true,
      mode: openerMode(req.body?.business || {}),
      property_fact: both.property_fact.body,
      curiosity_gap: both.curiosity_gap.body,
      lengths: {
        property_fact: both.property_fact.body.length,
        curiosity_gap: both.curiosity_gap.body.length,
      },
    });
  });
}
