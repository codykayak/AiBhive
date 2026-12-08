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

function hourInTimezone(business: Business) {
  const tz = businessZone(business);
  try {
    const hour = Number(
      new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hour12: false }).format(new Date()),
    );
    return hour === 24 ? 0 : hour;
  } catch {
    return new Date().getHours();
  }
}

export function sendWindowBounds(business: Business) {
  const start = Math.min(19, Math.max(8, business.sendWindowStart ?? 9));
  let end = Math.min(20, business.sendWindowEnd ?? 20);
  if (end <= start) end = Math.min(20, start + 1);
  return { start, end };
}

export function isWithinSendWindow(business: Business) {
  const hour = hourInTimezone(business);
  const { start, end } = sendWindowBounds(business);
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
