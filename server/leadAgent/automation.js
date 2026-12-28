/** Outbound pacing — reduce carrier spam flags. */
import { personalizeOutbound, resolvePropertyAddress } from './outboundMessage.js';

const DEFAULT_TIMEZONE = 'America/Los_Angeles';

export function businessTimezone(business) {
  const tz = business?.sendWindowTimezone || business?.sendTimezone || DEFAULT_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return tz;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

/** Calendar date in the business timezone. Defaults to Pacific so the cap rolls at midnight PT, not 4 PM PT (UTC midnight). */
export function formatDayKey(date, timeZone = DEFAULT_TIMEZONE) {
  const tz = businessTimezone(typeof timeZone === 'string' ? { sendTimezone: timeZone } : timeZone);
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(date instanceof Date ? date : new Date(date));
    const year = parts.find((p) => p.type === 'year')?.value;
    const month = parts.find((p) => p.type === 'month')?.value;
    const day = parts.find((p) => p.type === 'day')?.value;
    if (year && month && day) return `${year}-${month}-${day}`;
  } catch {
    /* fall through */
  }
  const d = date instanceof Date ? date : new Date();
  return d.toISOString().slice(0, 10);
}

export function todayKey(businessOrTz, now = new Date()) {
  if (typeof businessOrTz === 'string') return formatDayKey(now, businessOrTz);
  return formatDayKey(now, businessTimezone(businessOrTz));
}

/**
 * Send window in local hours [start, end).
 * TCPA bars telemarketing texts before 8 AM local. MacroREI unattended outreach
 * starts at 9:00 on weekdays and 11:00 on Saturday and Sunday, and stops by 8 PM.
 * Missing weekday values default to 9:00–20:00. MacroREI weekend start defaults to 11:00.
 */
function clampStartHour(raw, fallback) {
  const n = Number(raw);
  const value = Number.isFinite(n) ? n : fallback;
  return Math.min(19, Math.max(8, value));
}

export function isWeekend(now = new Date(), timeZone = DEFAULT_TIMEZONE) {
  const tz = typeof timeZone === 'string' && timeZone ? timeZone : DEFAULT_TIMEZONE;
  const instant = now instanceof Date ? now : new Date(now);
  try {
    const weekday = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' }).format(instant);
    return weekday === 'Sat' || weekday === 'Sun';
  } catch {
    const day = instant.getDay();
    return day === 0 || day === 6;
  }
}

export function sendWindowSettings(business = {}, now = new Date()) {
  const weekdayStart = clampStartHour(business?.sendWindowStart ?? 9, 9);
  const weekendFallback = business?.id === 'macrorei' ? 11 : weekdayStart;
  const weekendMissing = business?.sendWindowStartWeekend == null || business?.sendWindowStartWeekend === '';
  const weekendStart = clampStartHour(weekendMissing ? weekendFallback : business.sendWindowStartWeekend, weekendFallback);
  const endRaw = Number(business?.sendWindowEnd ?? 20);
  let end = Math.min(20, Number.isFinite(endRaw) ? endRaw : 20);
  const tz = businessTimezone(business);
  const weekend = isWeekend(now, tz);
  const start = weekend ? weekendStart : weekdayStart;
  if (end <= start) end = Math.min(20, start + 1);
  return { start, end, weekdayStart, weekendStart, weekend, timezone: tz };
}

export function sendWindowBounds(business = {}, now = new Date()) {
  const { start, end } = sendWindowSettings(business, now);
  return { start, end };
}

export function isWithinSendWindow(business, now = new Date()) {
  const tz = businessTimezone(business);
  const mode = String(business?.smsOpenerMode || 'standard').toLowerCase();
  if (mode === 'ab_test' || mode === 'ab') {
    try {
      const weekday = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' }).format(now);
      if (!['Tue', 'Wed', 'Thu'].includes(weekday)) return false;
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        hour: 'numeric',
        minute: 'numeric',
        hour12: false,
      }).formatToParts(now);
      let hour = Number(parts.find((p) => p.type === 'hour')?.value);
      const minute = Number(parts.find((p) => p.type === 'minute')?.value);
      if (hour === 24) hour = 0;
      const mins = hour * 60 + minute;
      return mins >= 10 * 60 && mins < 11 * 60 + 30;
    } catch {
      return false;
    }
  }
  let hour;
  try {
    hour = Number(
      new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hour12: false }).format(now),
    );
    if (hour === 24) hour = 0;
  } catch {
    hour = now.getHours();
  }
  const { start, end } = sendWindowBounds(business, now);
  return hour >= start && hour < end;
}

function normalizeE164(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  if (digits) return `+${digits}`;
  return '';
}

export const DEFAULT_TEST_SMS =
  'Test from Lead Agent Ops: pipeline armed. Weekday first text 9 AM Pacific, weekends 11 AM.';

export const MACROREI_OWNER_PHONE = '+15413212630';

/** Owner/marketing number allowed to receive a remote test SMS. */
export function ownerTestNumber(businessId, business = {}) {
  const fromBusiness = normalizeE164(business?.phoneE164);
  if (fromBusiness) return fromBusiness;
  if (businessId === 'macrorei' || business?.id === 'macrorei') return MACROREI_OWNER_PHONE;
  return '';
}

/**
 * A test text may only go to the business owner number.
 * Omitted `to` uses that number. Any other destination is rejected.
 */
export function resolveTestSend(businessId, business = {}, { to, body } = {}) {
  const allowed = ownerTestNumber(businessId, business);
  const requested = to == null || String(to).trim() === '' ? allowed : normalizeE164(to);
  if (!allowed || !requested || requested !== allowed) {
    const err = new Error(
      allowed
        ? `Test texts can only be sent to the business owner number (${allowed})`
        : 'This business has no owner number for test texts',
    );
    err.status = 400;
    throw err;
  }
  const text = String(body ?? '').trim() || DEFAULT_TEST_SMS;
  if (text.length > 480) {
    const err = new Error('Test body is too long');
    err.status = 400;
    throw err;
  }
  return { to: allowed, body: text };
}

export function randomDelayMs(business) {
  const min = (business.minDelayMinutes ?? 5) * 60 * 1000;
  const max = (business.maxDelayMinutes ?? 14) * 60 * 1000;
  if (max <= min) return min;
  return min + Math.floor(Math.random() * (max - min + 1));
}

/**
 * Sends counted today. Sums two shapes of the same counter:
 *  - smsSentByDay: { 'YYYY-MM-DD': n }  (current, nested map)
 *  - a literal top-level field named 'smsSentByDay.YYYY-MM-DD'. An earlier bug wrote
 *    increments with set({ 'smsSentByDay.<day>': increment(1) }, { merge: true }), and
 *    Firestore set() does not expand dotted names, so those increments landed in a
 *    literal field. Counting it keeps sends made before the fix on the books.
 * The two shapes never receive the same increment, so adding them is correct.
 */
export function getSentTodayLocal(business, now = new Date()) {
  const key = todayKey(business, now);
  const nested = Number(business?.smsSentByDay?.[key] || 0);
  const literal = Number(business?.[`smsSentByDay.${key}`] || 0);
  return (Number.isFinite(nested) ? nested : 0) + (Number.isFinite(literal) ? literal : 0);
}

export function canSendOutbound(business, now = new Date()) {
  if (business.automationEnabled === false) {
    return { ok: false, reason: 'automation_off' };
  }
  if (!isWithinSendWindow(business, now)) {
    return { ok: false, reason: 'outside_hours' };
  }
  const sent = getSentTodayLocal(business, now);
  const limit = Number(business.dailySmsLimit || 25);
  if (sent >= limit) {
    return { ok: false, reason: 'daily_cap', sent, limit };
  }
  return { ok: true, sent, limit, suggested: business.dailySmsSuggested || Math.min(25, limit) };
}

/** Inbound Grok replies: any hour, extra headroom above cold outbound cap. */
export function canSendReplySms(business, now = new Date()) {
  if (business.agentEnabled === false) {
    return { ok: false, reason: 'agent_off' };
  }
  const sent = getSentTodayLocal(business, now);
  const limit = Number(business.dailySmsLimit || 25);
  const replyCap = limit + Math.max(10, Math.ceil(limit * 0.4));
  if (sent >= replyCap) {
    return { ok: false, reason: 'daily_cap', sent, limit: replyCap };
  }
  return { ok: true, sent, limit: replyCap };
}

export function pickNextLead(leads, business) {
  let pool = (leads || []).filter(
    (l) =>
      l.phone &&
      !l.optedOut &&
      !l.agentPaused &&
      (l.leadRole || 'owner') === 'owner' &&
      !l.ownerReplied &&
      l.status !== 'dead' &&
      (l.status === 'new' || l.status === undefined),
  );
  if (business?.id === 'macrorei') {
    const withAddr = pool.filter((l) => resolvePropertyAddress(l));
    if (withAddr.length) pool = withAddr;
  }
  if (!pool.length) return null;
  return pool[Math.floor(Math.random() * pool.length)];
}

export { personalizeOutbound, resolvePropertyAddress };
