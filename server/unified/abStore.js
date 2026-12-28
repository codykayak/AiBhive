import { FieldValue } from 'firebase-admin/firestore';
import { COLLECTIONS } from './schema.js';
import { computeAbStatus, VARIANTS } from './abOpener.js';

const DOC_ID = 'sms_opener';

function emptyDoc() {
  return {
    variants: {
      property_fact: { sends: 0, replies: 0, hotReplies: 0, optOuts: 0 },
      curiosity_gap: { sends: 0, replies: 0, hotReplies: 0, optOuts: 0 },
    },
    winner: null,
  };
}

export async function readAbResults(db) {
  if (!db) return computeAbStatus(emptyDoc());
  try {
    const snap = await db.collection(COLLECTIONS.abTestResults).doc(DOC_ID).get();
    return computeAbStatus(snap.exists ? snap.data() || {} : emptyDoc());
  } catch (err) {
    console.warn('[ab] read failed', err?.message || err);
    return computeAbStatus(emptyDoc());
  }
}

export async function recordAbEvent(db, variant, event) {
  if (!VARIANTS.includes(variant)) return readAbResults(db);
  const field =
    event === 'reply'
      ? 'replies'
      : event === 'hot'
        ? 'hotReplies'
        : event === 'opt_out'
          ? 'optOuts'
          : 'sends';
  if (db) {
    try {
      const ref = db.collection(COLLECTIONS.abTestResults).doc(DOC_ID);
      await ref.set(
        {
          [`variants.${variant}.${field}`]: FieldValue.increment(1),
          updatedAt: FieldValue.serverTimestamp(),
        },
        { merge: true },
      );
      const status = await readAbResults(db);
      if (status.winner && status.reason === 'auto_promoted') {
        await ref.set({ winner: status.winner, promotedAt: FieldValue.serverTimestamp() }, { merge: true });
        return { ...status, promoted: true };
      }
      return status;
    } catch (err) {
      console.warn('[ab] write failed', err?.message || err);
    }
  }
  return readAbResults(db);
}

export async function logOutreach(db, entry) {
  if (!db) return null;
  try {
    const ref = await db.collection(COLLECTIONS.outreachLog).add({
      leadId: entry.leadId || null,
      market: entry.market || null,
      zip: entry.zip || null,
      abVariant: entry.abVariant || null,
      direction: entry.direction || 'outbound',
      channel: entry.channel || 'sms',
      body: String(entry.body || '').slice(0, 480),
      phone: entry.phone || null,
      disposition: entry.disposition || null,
      at: FieldValue.serverTimestamp(),
    });
    return ref.id;
  } catch (err) {
    console.warn('[outreach_log] write failed', err?.message || err);
    return null;
  }
}
