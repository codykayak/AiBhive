import type { Business, Lead } from './types';

export const OPENER_MAX_CHARS = 120;

export function clampOpener(text: string) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length < OPENER_MAX_CHARS) return clean;
  return clean.slice(0, OPENER_MAX_CHARS - 1).trim();
}

function firstName(lead: Lead) {
  const raw = String(lead.name || '').trim();
  if (!raw) return '';
  return raw.split(/\s+/)[0] || '';
}

function shortAddress(lead: Lead) {
  const addr = String(lead.propertyAddress || lead.address || '').trim();
  if (!addr) return lead.zip ? `the ${lead.zip} property` : 'your property';
  return addr.split(',')[0].trim().slice(0, 42);
}

export function fallbackOpener(variant: 'property_fact' | 'curiosity_gap', lead: Lead) {
  const name = firstName(lead);
  const hi = name ? `Hi ${name}, ` : 'Hi, ';
  const addr = shortAddress(lead);
  const zip = String(lead.zip || '').trim();
  if (variant === 'curiosity_gap') {
    return clampOpener(`${hi}can I ask you something about ${addr}${zip ? ` in ${zip}` : ''}?`);
  }
  const fact = zip ? `${addr} (${zip})` : addr;
  return clampOpener(`${hi}I'm a local buyer. Do you still own ${fact}?`);
}

export function assignVariant(leadId: string, winner?: string | null) {
  if (winner === 'property_fact' || winner === 'curiosity_gap') return winner;
  let hash = 0;
  for (const ch of String(leadId || '')) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return hash % 2 === 0 ? 'property_fact' : 'curiosity_gap';
}

export function openerMode(business?: Pick<Business, 'smsOpenerMode'> | null) {
  return business?.smsOpenerMode === 'ab_test' ? 'ab_test' : 'standard';
}

export function isAbTestWindow(now = new Date(), timeZone = 'America/Los_Angeles') {
  try {
    const weekday = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(now);
    if (!['Tue', 'Wed', 'Thu'].includes(weekday)) return false;
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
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
