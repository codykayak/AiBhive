/** Short in-memory cache so hot polls do not each hit Firestore. Per process. */
import { getDefaultBusiness } from './businessDefaults.js';

const store = new Map();

export const BUSINESS_TTL_MS = 90_000;
export const LEADS_TTL_MS = 120_000;
export const DESK_TTL_MS = 180_000;
export const TEAM_TTL_MS = 120_000;
export const DEFAULT_LEAD_LIMIT = 40;
export const MAX_LEAD_LIMIT = 80;
export const DESK_LEAD_LIMIT = 80;

export function cacheGet(key) {
  const row = store.get(key);
  if (!row) return null;
  if (Date.now() > row.exp) {
    store.delete(key);
    return null;
  }
  return row.value;
}

export function cacheSet(key, value, ttlMs) {
  store.set(key, { value, exp: Date.now() + ttlMs });
  return value;
}

export function cacheDel(key) {
  store.delete(key);
}

export function businessCacheKey(uid, businessId) {
  return `biz:${uid}:${businessId}`;
}

export async function loadCachedBusiness(db, uid, businessId) {
  const key = businessCacheKey(uid, businessId);
  const hit = cacheGet(key);
  if (hit) return hit;
  const snap = await db.collection('lead_agent_workspaces').doc(uid).collection('businesses').doc(businessId).get();
  const defaults = getDefaultBusiness(businessId) || {};
  const merged = { ...defaults, ...(snap.exists ? snap.data() || {} : {}), id: businessId };
  return cacheSet(key, merged, BUSINESS_TTL_MS);
}

/**
 * Always reads Firestore (bypasses the TTL cache) and refreshes the cache. Use for
 * anything that enforces the daily SMS cap: the cache is per Cloud Run instance, so a
 * send counted on another instance would otherwise stay invisible for up to 90 s.
 */
export async function loadFreshBusiness(db, uid, businessId) {
  cacheDel(businessCacheKey(uid, businessId));
  return loadCachedBusiness(db, uid, businessId);
}

export function rememberBusiness(uid, businessId, business) {
  return cacheSet(businessCacheKey(uid, businessId), { ...business, id: businessId }, BUSINESS_TTL_MS);
}

export function invalidateBusiness(uid, businessId) {
  cacheDel(businessCacheKey(uid, businessId));
  cacheDel(`summary:${uid}:${businessId}`);
  cacheDel(`desk-leads:${businessId}`);
  cacheDel(`desk-calls:${businessId}`);
  for (const key of store.keys()) {
    if (key.startsWith(`leads:${uid}:${businessId}:`)) store.delete(key);
  }
}

export function leadListLimit(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_LEAD_LIMIT;
  return Math.min(MAX_LEAD_LIMIT, Math.max(1, Math.floor(n)));
}

export function leadListSince(raw) {
  if (raw == null || String(raw).trim() === '') return null;
  const t = Date.parse(String(raw));
  if (!Number.isFinite(t)) return null;
  return new Date(t);
}

export function shouldSkipPhoneOutreachTick(business) {
  return String(business?.smsProvider || 'phone').toLowerCase() === 'phone';
}

export const HEARTBEAT_WRITE_MS = 10 * 60 * 1000;

export function heartbeatWriteNeeded(stored, heartbeat, { commandAck = false, fcmChanged = false, now = Date.now() } = {}) {
  if (commandAck || fcmChanged) return true;
  if (stored?.sendWindowStart == null || stored?.sendWindowEnd == null) return true;
  const prev = stored?.automationHeartbeat;
  if (!prev?.at) return true;
  const age = now - Date.parse(prev.at);
  if (!Number.isFinite(age) || age < 0 || age >= HEARTBEAT_WRITE_MS) return true;
  if (Boolean(prev.running) !== Boolean(heartbeat.running)) return true;
  if (Number(prev.sentToday || 0) !== Number(heartbeat.sentToday || 0)) return true;
  if ((prev.appVersion || null) !== (heartbeat.appVersion || null)) return true;
  if ((prev.lastSendAt || null) !== (heartbeat.lastSendAt || null)) return true;
  if (JSON.stringify(prev.permissions || null) !== JSON.stringify(heartbeat.permissions || null)) return true;
  return false;
}
