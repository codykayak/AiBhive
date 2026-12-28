import type { Business, Lead } from './types';

export function businessZone(business?: Pick<Business, 'sendTimezone' | 'sendWindowTimezone'> | null) {
  return business?.sendWindowTimezone || business?.sendTimezone || 'America/Los_Angeles';
}

export function dayKey(timeZone = 'America/Los_Angeles', now = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const year = parts.find((p) => p.type === 'year')?.value;
    const month = parts.find((p) => p.type === 'month')?.value;
    const day = parts.find((p) => p.type === 'day')?.value;
    if (year && month && day) return `${year}-${month}-${day}`;
  } catch {
    /* fall through */
  }
  return now.toISOString().slice(0, 10);
}

export function getSentToday(businessId: string, counts: Record<string, Record<string, number>>, timeZone?: string) {
  return counts[businessId]?.[dayKey(timeZone)] || 0;
}

function hourInTimezone(business: Business, now = new Date()) {
  const tz = businessZone(business);
  try {
    const hour = Number(
      new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hour12: false }).format(now),
    );
    return hour === 24 ? 0 : hour;
  } catch {
    return now.getHours();
  }
}

function clampStart(raw: number, fallback: number) {
  const value = Number.isFinite(raw) ? raw : fallback;
  return Math.min(19, Math.max(8, value));
}

export function isWeekend(now = new Date(), timeZone = 'America/Los_Angeles') {
  try {
    const weekday = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(now);
    return weekday === 'Sat' || weekday === 'Sun';
  } catch {
    const day = now.getDay();
    return day === 0 || day === 6;
  }
}

export function sendWindowSettings(business: Business, now = new Date()) {
  const weekdayStart = clampStart(business.sendWindowStart ?? 9, 9);
  const weekendFallback = business.id === 'macrorei' ? 11 : weekdayStart;
  const weekendStart = clampStart(business.sendWindowStartWeekend ?? weekendFallback, weekendFallback);
  let end = Math.min(20, business.sendWindowEnd ?? 20);
  const weekend = isWeekend(now, businessZone(business));
  const start = weekend ? weekendStart : weekdayStart;
  if (end <= start) end = Math.min(20, start + 1);
  return { start, end, weekdayStart, weekendStart, weekend };
}

export function sendWindowBounds(business: Business, now = new Date()) {
  const { start, end } = sendWindowSettings(business, now);
  return { start, end };
}

export function isWithinSendWindow(business: Business, now = new Date()) {
  if (business.smsOpenerMode === 'ab_test') {
    const tz = businessZone(business);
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
  const hour = hourInTimezone(business, now);
  const { start, end } = sendWindowBounds(business, now);
  return hour >= start && hour < end;
}

export function canSendNow(business: Business, sentToday: number) {
  if (business.automationEnabled === false) return { ok: false, reason: 'automation_off' };
  if (!isWithinSendWindow(business)) return { ok: false, reason: 'outside_hours' };
  const limit = business.dailySmsLimit ?? 25;
  if (sentToday >= limit) return { ok: false, reason: 'daily_cap', sentToday, limit };
  return { ok: true, sentToday, limit };
}

export function randomDelayMs(business: Business) {
  const min = (business.minDelayMinutes ?? 6) * 60 * 1000;
  const max = (business.maxDelayMinutes ?? 15) * 60 * 1000;
  return min + Math.floor(Math.random() * Math.max(1, max - min));
}

export function automationLeadPool(leads: Lead[]) {
  return leads.filter(
    (l) =>
      l.phone &&
      l.propertyAddress?.trim() &&
      !l.optedOut &&
      !l.agentPaused &&
      l.status !== 'dead' &&
      (!l.status || l.status === 'new'),
  );
}

export function pickNextLead(leads: Lead[]) {
  const pool = automationLeadPool(leads);
  if (!pool.length) return null;
  const sorted = [...pool].sort((a, b) => {
    const c = (a.lastContactAt || '').localeCompare(b.lastContactAt || '');
    if (c !== 0) return c;
    return String(a.id).localeCompare(String(b.id));
  });
  return sorted[0];
}

export { personalizeOutbound } from './outboundMessage';
