/**
 * Multi-number outreach queue.
 *
 * A lead (one property owner) can carry several phone numbers from skip tracing.
 * Fields on the lead doc:
 *   phone             primary number (E.164), kept for older clients
 *   phones            every number (E.164, primary first); array-contains lookups map inbound texts back
 *   phoneInfo         { [10-digit key]: { type: 'wireless'|'voip'|'landline', textedAt?: ISO } }
 *   hasPendingPhones  true while at least one eligible number is still untexted (Firestore pre-filter)
 *
 * Each number gets its own text. Once any number replies / opts out / is escalated, the
 * property is "stopped" and its remaining numbers are not texted.
 */
import { normalizePhone } from './smsProvider.js';
import { resolvePropertyAddress } from './outboundMessage.js';

/** Line types that can receive a text. Landlines are stored but not texted. */
export const SMS_ELIGIBLE_TYPES = new Set(['wireless', 'voip']);
/** Minimum gap between two texts to numbers of the same property. */
export const PROPERTY_COOLDOWN_MS = 2 * 60 * 60 * 1000;
const TYPE_RANK = { wireless: 0, voip: 1, landline: 2 };

export function phoneKey(raw) {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  return digits.length === 10 ? digits : '';
}

export function normalizeLineType(raw) {
  const t = String(raw || '').toLowerCase();
  if (t.startsWith('wireless') || t === 'mobile' || t === 'cell') return 'wireless';
  if (t.startsWith('voip')) return 'voip';
  if (t.startsWith('landline') || t === 'land') return 'landline';
  return '';
}

function phoneMeta(item) {
  if (!item || typeof item === 'string') {
    return { carrier: '', rank: null, dnc: false, litigator: false, blocked: false, blockReason: '' };
  }
  const dnc = Boolean(item.dnc);
  const litigator = Boolean(item.litigator || item.tcpa);
  const blocked = Boolean(item.blocked || dnc || litigator);
  let blockReason = String(item.blockReason || '');
  if (blocked && !blockReason) {
    if (dnc && litigator) blockReason = 'dnc_litigator';
    else if (litigator) blockReason = 'litigator';
    else blockReason = 'dnc';
  }
  const rank = item.rank == null || item.rank === '' ? null : Number(item.rank);
  return {
    carrier: String(item.carrier || ''),
    rank: Number.isFinite(rank) ? rank : null,
    dnc,
    litigator,
    blocked,
    blockReason,
  };
}

/** Accepts ['+1…', …] or [{ phone, type, dnc, litigator, carrier, rank }, …]. */
export function normalizeNumberInputs(input) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(input) ? input : []) {
    const raw = typeof item === 'string' ? item : item?.phone || item?.number;
    const key = phoneKey(raw);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({
      phone: normalizePhone(key),
      key,
      type: normalizeLineType(typeof item === 'string' ? '' : item?.type),
      ...phoneMeta(item),
    });
  }
  return out;
}

function legacyPrimaryTexted(lead) {
  const status = lead?.status;
  return Boolean((status && status !== 'new') || Number(lead?.textCount) > 0);
}

/** Every number on the lead with its type and whether it has been texted. Primary first. */
export function leadPhoneEntries(lead) {
  const info = lead?.phoneInfo && typeof lead.phoneInfo === 'object' ? lead.phoneInfo : {};
  const primaryKey = phoneKey(lead?.phone);
  const list = [];
  const seen = new Set();
  const push = (raw) => {
    const key = phoneKey(raw);
    if (!key || seen.has(key)) return;
    seen.add(key);
    list.push({ phone: normalizePhone(key), key });
  };
  push(lead?.phone);
  for (const p of Array.isArray(lead?.phones) ? lead.phones : []) push(p);
  return list.map((e) => {
    const meta = info[e.key] || {};
    const primary = e.key === primaryKey;
    const dnc = Boolean(meta.dnc);
    const litigator = Boolean(meta.litigator || meta.tcpa);
    const blocked = Boolean(meta.blocked || dnc || litigator);
    return {
      ...e,
      primary,
      type: normalizeLineType(meta.type),
      textedAt: meta.textedAt || null,
      texted: Boolean(meta.textedAt) || (primary && legacyPrimaryTexted(lead)),
      carrier: meta.carrier || '',
      rank: meta.rank ?? null,
      dnc,
      litigator,
      blocked,
      blockReason: meta.blockReason || (blocked ? (litigator ? 'litigator' : 'dnc') : ''),
    };
  });
}

/** Replies, opt-outs, escalations and pauses stop all further numbers for the property. */
export function isPropertyStopped(lead) {
  if (!lead) return true;
  if ((lead.leadRole || 'owner') !== 'owner') return true;
  if (lead.optedOut || lead.agentPaused || lead.ownerReplied || lead.needsHuman || lead.talkedTo) return true;
  if (lead.scheduledCallbackAt || lead.escalationState) return true;
  return ['replied', 'dead', 'hot', 'opted_out', 'optedout'].includes(String(lead.status || '').toLowerCase());
}

function entryTextable(entry) {
  // DNC and TCPA litigator numbers are stored for display but never queued.
  if (entry.blocked || entry.dnc || entry.litigator) return false;
  if (entry.primary) return true; // primary behaves as before, whatever its type
  return !entry.type || SMS_ELIGIBLE_TYPES.has(entry.type);
}

export function pendingEntries(lead) {
  if (isPropertyStopped(lead)) return [];
  return leadPhoneEntries(lead).filter((e) => !e.texted && entryTextable(e));
}

export function hasPendingPhones(lead) {
  return pendingEntries(lead).length > 0;
}

export function timestampMs(ts) {
  if (!ts) return 0;
  if (typeof ts === 'number') return ts;
  if (typeof ts === 'string') return Date.parse(ts) || 0;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  const s = ts._seconds ?? ts.seconds;
  return Number.isFinite(Number(s)) ? Number(s) * 1000 : 0;
}

/**
 * Pick the next (lead, number) to text.
 *  - fewest numbers texted so far first, so every property gets a first touch before second ones
 *  - random tie-break
 *  - at least `cooldownMs` between texts to the same property
 *  - a number is never texted twice, and never texted if it belongs to an opted-out lead,
 *    is in `exclude` (numbers the phone already sent today), or sits on two leads (first one wins)
 */
export function pickNextPhoneTarget(leads, { exclude = new Set(), now = Date.now(), cooldownMs = PROPERTY_COOLDOWN_MS, random = Math.random, preferAddress = false } = {}) {
  const blocked = new Set([...exclude].map(phoneKey).filter(Boolean));
  const rows = [];
  for (const lead of leads || []) {
    const entries = leadPhoneEntries(lead);
    for (const e of entries) {
      if (e.texted || lead?.optedOut) blocked.add(e.key);
    }
    rows.push({ lead, entries });
  }
  const claimed = new Set();
  const candidates = [];
  for (const { lead, entries } of rows) {
    if (isPropertyStopped(lead)) continue;
    const textedCount = entries.filter((e) => e.texted).length;
    if (textedCount > 0 && now - timestampMs(lead.lastContactAt) < cooldownMs) continue;
    const next = entries
      .filter((e) => !e.texted && entryTextable(e) && !blocked.has(e.key) && !claimed.has(e.key))
      .sort((a, b) => (a.primary ? -1 : b.primary ? 1 : (TYPE_RANK[a.type] ?? 1) - (TYPE_RANK[b.type] ?? 1)))[0];
    if (!next) continue;
    claimed.add(next.key);
    candidates.push({ lead, entry: next, textedCount, remaining: entries.filter((e) => !e.texted && entryTextable(e)).length - 1 });
  }
  let pool = candidates;
  if (preferAddress) {
    const withAddr = pool.filter((c) => resolvePropertyAddress(c.lead));
    if (withAddr.length) pool = withAddr;
  }
  if (!pool.length) return null;
  const min = Math.min(...pool.map((c) => c.textedCount));
  const best = pool.filter((c) => c.textedCount === min);
  return best[Math.floor(random() * best.length)];
}

/**
 * Firestore field patch for a lead after its numbers change. `existing` is the stored doc
 * (or {}); `incoming` is the list from skip trace / import. Existing texted state is kept.
 */
export function buildPhoneFields(existing, { phone, numbers } = {}) {
  const base = existing || {};
  const incoming = normalizeNumberInputs([...(numbers || []), ...(phone ? [phone] : [])]);
  const current = leadPhoneEntries(base);
  const legacyAt = () => (timestampMs(base.lastContactAt) ? new Date(timestampMs(base.lastContactAt)).toISOString() : new Date().toISOString());
  const order = [];
  const info = {};
  const add = (key, phoneStr, type, textedAt, extra) => {
    if (order.some((o) => o.key === key)) return;
    order.push({ key, phone: phoneStr });
    const prev = (base.phoneInfo && base.phoneInfo[key]) || {};
    const meta = extra || {};
    const dnc = Boolean(meta.dnc || prev.dnc);
    const litigator = Boolean(meta.litigator || meta.tcpa || prev.litigator || prev.tcpa);
    const blocked = Boolean(meta.blocked || prev.blocked || dnc || litigator);
    const carrier = meta.carrier || prev.carrier || '';
    const rank = meta.rank ?? prev.rank ?? null;
    const blockReason = meta.blockReason || prev.blockReason || (blocked ? (dnc && litigator ? 'dnc_litigator' : litigator ? 'litigator' : 'dnc') : '');
    info[key] = {
      ...(type || prev.type ? { type: type || prev.type } : {}),
      ...(textedAt ? { textedAt } : {}),
      ...(carrier ? { carrier } : {}),
      ...(rank != null && rank !== '' ? { rank } : {}),
      ...(dnc ? { dnc: true } : {}),
      ...(litigator ? { litigator: true } : {}),
      ...(blocked ? { blocked: true, blockReason } : {}),
    };
  };
  const primaryKey = phoneKey(phone) || phoneKey(base.phone) || incoming[0]?.key || '';
  const primary = incoming.find((n) => n.key === primaryKey) || current.find((n) => n.key === primaryKey);
  if (primaryKey) {
    const cur = current.find((c) => c.key === primaryKey);
    add(primaryKey, normalizePhone(primaryKey), primary?.type || cur?.type || '', cur?.textedAt || (cur?.texted ? legacyAt() : ''), primary || cur);
  }
  for (const c of current) add(c.key, c.phone, c.type, c.textedAt || (c.texted ? legacyAt() : ''), c);
  const typed = incoming.filter((n) => n.key !== primaryKey);
  for (const n of typed) {
    const had = info[n.key];
    if (had) {
      if (n.type && !had.type) had.type = n.type;
      if (n.carrier && !had.carrier) had.carrier = n.carrier;
      if (n.rank != null && had.rank == null) had.rank = n.rank;
      if (n.dnc) had.dnc = true;
      if (n.litigator) had.litigator = true;
      if (n.blocked || n.dnc || n.litigator) {
        had.blocked = true;
        had.blockReason = n.blockReason || had.blockReason || (n.dnc && n.litigator ? 'dnc_litigator' : n.litigator ? 'litigator' : 'dnc');
      }
      continue;
    }
    add(n.key, n.phone, n.type, '', n);
  }
  const phones = order.map((o) => o.phone);
  const merged = { ...base, phone: phones[0] || base.phone || '', phones, phoneInfo: info };
  return { phone: merged.phone, phones, phoneInfo: info, hasPendingPhones: hasPendingPhones(merged) };
}

/** After a send to `toPhone`: patch to merge into the lead doc. */
export function sentPatch(lead, toPhone, atIso = new Date().toISOString()) {
  const key = phoneKey(toPhone);
  const entries = leadPhoneEntries(lead);
  const known = entries.some((e) => e.key === key);
  const after = {
    ...lead,
    phones: known ? lead?.phones : [...entries.map((e) => e.phone), normalizePhone(key)],
    phoneInfo: { ...(lead?.phoneInfo || {}), [key]: { ...(lead?.phoneInfo?.[key] || {}), textedAt: atIso } },
  };
  // A legacy lead whose primary was inferred as texted must not flip back to pending.
  for (const e of entries) {
    if (e.texted && !after.phoneInfo[e.key]?.textedAt) {
      after.phoneInfo[e.key] = { ...(after.phoneInfo[e.key] || {}), textedAt: e.textedAt || atIso };
    }
  }
  return {
    phoneInfo: after.phoneInfo,
    ...(known ? {} : { phones: after.phones }),
    hasPendingPhones: hasPendingPhones({ ...after, status: 'texted' }),
  };
}

export function phoneLookupVariants(phone) {
  const key = phoneKey(phone);
  const e164 = key ? normalizePhone(key) : String(phone || '').trim();
  return [...new Set([e164, key, key ? `1${key}` : '', key ? `+1${key}` : '', String(phone || '').trim()].filter(Boolean))];
}

/** Lead doc whose primary or any secondary number is `phone` (E.164), or null. */
export async function findLeadDocByPhone(leadsCol, phone) {
  for (const variant of phoneLookupVariants(phone)) {
    let q = await leadsCol.where('phone', '==', variant).limit(1).get();
    if (!q.empty) return q.docs[0];
    q = await leadsCol.where('phones', 'array-contains', variant).limit(1).get();
    if (!q.empty) return q.docs[0];
  }
  return null;
}
