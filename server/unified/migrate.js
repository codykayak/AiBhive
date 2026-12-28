/**
 * Idempotent migration into unified `leads` / `buyers` collections.
 * Safe to re-run: documents are keyed by market + source id / address.
 */
import { FieldValue } from 'firebase-admin/firestore';
import { applyDistressScore } from './distressScore.js';
import { COLLECTIONS, inferMarket, leadDocId, toUnifiedBuyer, toUnifiedLead } from './schema.js';
import { defaultWorkspaceUid } from '../leadAgent/workspaceAccess.js';

const WORKSPACE_COL = 'lead_agent_workspaces';

async function writeBatchDocs(db, col, docs) {
  let written = 0;
  for (let i = 0; i < docs.length; i += 400) {
    const chunk = docs.slice(i, i + 400);
    const batch = db.batch();
    for (const { id, data } of chunk) {
      batch.set(db.collection(col).doc(id), { ...data, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    }
    await batch.commit();
    written += chunk.length;
  }
  return written;
}

export async function loadWorkspaceLeads(db, { uid, businessId } = {}) {
  const workspaceUid = uid || defaultWorkspaceUid();
  const biz = businessId || 'macrorei';
  const snap = await db
    .collection(WORKSPACE_COL)
    .doc(workspaceUid)
    .collection('businesses')
    .doc(biz)
    .collection('leads')
    .get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export function unifyLeadRows(rows, extras = {}) {
  return (rows || []).map((row) => {
    const unified = toUnifiedLead(row, extras);
    const scored = applyDistressScore({ ...row, ...unified });
    const id = leadDocId(unified.market, row.id || unified.sourceLeadId, unified.propertyAddress);
    return {
      id,
      data: {
        ...unified,
        distressScore: scored.distressScore,
        distressReason: scored.distressReason,
        distressBand: scored.distressBand,
      },
    };
  });
}

export function unifyBuyerRows(rows) {
  return (rows || []).map((row, index) => {
    const data = toUnifiedBuyer(row);
    const id = String(row.id || `${data.market}_${data.zip || 'na'}_${(data.entityName || 'buyer').slice(0, 40)}_${index}`)
      .replace(/[^a-zA-Z0-9:_-]+/g, '_')
      .slice(0, 700);
    return { id, data };
  });
}

export async function migrateUnifiedFirestore(db, opts = {}) {
  if (!db) throw new Error('Firestore is required');
  const workspaceLeads = opts.leads || (await loadWorkspaceLeads(db, opts));
  const extraLeads = Array.isArray(opts.extraLeads) ? opts.extraLeads : [];
  const buyers = Array.isArray(opts.buyers) ? opts.buyers : [];

  const leadDocs = unifyLeadRows([...workspaceLeads, ...extraLeads], {
    sourceBusinessId: opts.businessId || 'macrorei',
  });
  const buyerDocs = unifyBuyerRows(buyers);

  const leadsWritten = await writeBatchDocs(db, COLLECTIONS.leads, leadDocs);
  const buyersWritten = buyerDocs.length ? await writeBatchDocs(db, COLLECTIONS.buyers, buyerDocs) : 0;

  const byMarket = { oregon: 0, south_carolina: 0 };
  for (const row of leadDocs) {
    const m = inferMarket(row.data);
    byMarket[m] = (byMarket[m] || 0) + 1;
  }

  return {
    ok: true,
    leadsWritten,
    buyersWritten,
    byMarket,
    scored: leadDocs.length,
  };
}

export async function bulkImportUnified(db, payload = {}) {
  const leads = Array.isArray(payload.leads) ? payload.leads : [];
  const buyers = Array.isArray(payload.buyers) ? payload.buyers : [];
  return migrateUnifiedFirestore(db, {
    leads: [],
    extraLeads: leads,
    buyers,
    businessId: payload.businessId || 'macrorei',
  });
}
