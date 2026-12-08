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
 * TCPA bars telemarketing texts before 8 AM local. MacroREI unattended outreach stops by 8 PM.
 * Missing values default to 9:00–20:00.
 */
export function sendWindowBounds(business = {}) {
  const startRaw = Number(business?.sendWindowStart ?? 9);
  const endRaw = Number(business?.sendWindowEnd ?? 20);
  const start = Math.min(19, Math.max(8, Number.isFinite(startRaw) ? startRaw : 9));
  let end = Math.min(20, Number.isFinite(endRaw) ? endRaw : 20);
  if (end <= start) end = Math.min(20, start + 1);
  return { start, end };
}

export function isWithinSendWindow(business, now = new Date()) {
  const tz = businessTimezone(business);
  let hour;
  try {
    hour = Number(
      new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hour12: false }).format(now),
    );
    if (hour === 24) hour = 0;
  } catch {
    hour = now.getHours();
  }
  const { start, end } = sendWindowBounds(business);
  return hour >= start && hour < end;
}

export function randomDelayMs(business) {
  const min = (business.minDelayMinutes ?? 5) * 60 * 1000;
  const max = (business.maxDelayMinutes ?? 14) * 60 * 1000;
  if (max <= min) return min;
  return min + Math.floor(Math.random() * (max - min + 1));
}

export function getSentTodayLocal(business, now = new Date()) {
  return Number(business?.smsSentByDay?.[todayKey(business, now)] || 0);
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
