/**
 * Property-specific SMS opener A/B test.
 * Variants: property_fact | curiosity_gap. Every opener is under 120 characters.
 */
import { createHash } from 'node:crypto';
import { applyTokenBudget, estimateTokens } from '../grok/tokenBudget.js';

export const OPENER_MAX_CHARS = 120;
export const VARIANTS = ['property_fact', 'curiosity_gap'];
export const MIN_SAMPLE_PER_VARIANT = 40;
export const MIN_REPLY_RATE_LEAD = 0.03;

export const OPENER_SYSTEM_PROMPT =
  'Write one SMS opener under 120 characters. Plain text only. No links, no STOP line, no quotes. Return only the SMS.';

export function clampOpener(text) {
  const clean = String(text || '')
    .replace(/\s+/g, ' ')
    .replace(/^["']|["']$/g, '')
    .trim();
  if (clean.length < OPENER_MAX_CHARS) return clean;
  return clean.slice(0, OPENER_MAX_CHARS - 1).trim();
}

function firstName(lead) {
  const raw = String(lead?.ownerName || lead?.name || '').trim();
  if (!raw) return '';
  const token = raw.split(/\s*(?:&| and )\s*/i)[0] || raw;
  const comma = token.indexOf(',');
  const piece = comma >= 0 ? token.slice(comma + 1).trim() : token;
  return (piece.split(/\s+/)[0] || '').replace(/[^A-Za-z'-]/g, '');
}

function shortAddress(lead) {
  const addr = String(lead?.propertyAddress || lead?.address || '').trim();
  if (!addr) return lead?.zip ? `the ${lead.zip} property` : 'your property';
  const street = addr.split(',')[0].trim();
  return street.length > 42 ? `${street.slice(0, 40).trim()}` : street;
}

function distressHint(lead) {
  const reason = String(lead?.distressReason || '').toLowerCase();
  if (/lis pendens|filing/.test(reason)) return 'the recent filing';
  if (/pre-foreclosure/.test(reason)) return 'the notice on file';
  if (/tax/.test(reason)) return 'the tax notice';
  if (/probate|estate/.test(reason)) return 'the estate';
  if (Number(lead?.distressScore) >= 60) return 'the property status';
  return '';
}

export function fallbackOpener(variant, lead) {
  const name = firstName(lead);
  const hi = name ? `Hi ${name}, ` : 'Hi, ';
  const addr = shortAddress(lead);
  const zip = String(lead?.zip || '').trim();
  const hint = distressHint(lead);
  if (variant === 'curiosity_gap') {
    const body = hint
      ? `${hi}quick question about ${addr} — do you know about ${hint}?`
      : `${hi}can I ask you something about ${addr}${zip ? ` in ${zip}` : ''}?`;
    return clampOpener(body);
  }
  const fact = zip ? `${addr} (${zip})` : addr;
  const body = hint
    ? `${hi}I'm a local buyer asking about ${fact} and ${hint}. Still own it?`
    : `${hi}I'm a local buyer. Do you still own ${fact}?`;
  return clampOpener(body);
}

export function assignVariant(leadId, winner = null) {
  if (winner && VARIANTS.includes(winner)) return winner;
  const hash = createHash('sha1').update(String(leadId || '')).digest();
  return VARIANTS[hash[0] % 2];
}

export function buildOpenerUserPrompt(variant, lead) {
  const parts = [
    `Variant: ${variant}`,
    `Address: ${shortAddress(lead)}`,
    lead?.zip ? `ZIP: ${lead.zip}` : '',
    lead?.market ? `Market: ${lead.market}` : '',
    lead?.ownerName || lead?.name ? `Owner: ${firstName(lead) || 'owner'}` : '',
    lead?.distressReason ? `Distress: ${String(lead.distressReason).slice(0, 80)}` : '',
    lead?.county ? `County: ${lead.county}` : '',
  ].filter(Boolean);
  return parts.join('\n');
}

export function openerPrompts(variant, lead) {
  const guarded = applyTokenBudget(
    [
      { role: 'system', content: OPENER_SYSTEM_PROMPT },
      { role: 'user', content: buildOpenerUserPrompt(variant, lead) },
    ],
    { keepHistory: false },
  );
  return {
    system: guarded.messages.find((m) => m.role === 'system')?.content || OPENER_SYSTEM_PROMPT,
    user: guarded.messages.find((m) => m.role === 'user')?.content || '',
    systemTokens: estimateTokens(OPENER_SYSTEM_PROMPT),
    userTokens: estimateTokens(buildOpenerUserPrompt(variant, lead)),
  };
}

export function emptyVariantStats() {
  return { sends: 0, replies: 0, hotReplies: 0, optOuts: 0, replyRate: 0 };
}

export function replyRate(stats) {
  const sends = Number(stats?.sends || 0);
  if (!sends) return 0;
  return Number(stats.replies || 0) / sends;
}

export function computeAbStatus(doc = {}) {
  const variants = {};
  for (const id of VARIANTS) {
    const raw = doc?.variants?.[id] || doc?.[id] || {};
    const stats = {
      sends: Number(raw.sends || 0),
      replies: Number(raw.replies || 0),
      hotReplies: Number(raw.hotReplies || 0),
      optOuts: Number(raw.optOuts || 0),
    };
    stats.replyRate = replyRate(stats);
    variants[id] = stats;
  }
  const winner = pickWinner(variants, doc?.winner || null);
  return {
    variants,
    winner: winner.winner,
    promoted: Boolean(winner.winner),
    reason: winner.reason,
    minSample: MIN_SAMPLE_PER_VARIANT,
    minLead: MIN_REPLY_RATE_LEAD,
    updatedAt: doc?.updatedAt || null,
  };
}

export function pickWinner(variants, existingWinner = null) {
  if (existingWinner && VARIANTS.includes(existingWinner)) {
    return { winner: existingWinner, reason: 'already_promoted' };
  }
  const a = variants.property_fact || emptyVariantStats();
  const b = variants.curiosity_gap || emptyVariantStats();
  if (a.sends < MIN_SAMPLE_PER_VARIANT || b.sends < MIN_SAMPLE_PER_VARIANT) {
    return { winner: null, reason: 'need_more_samples' };
  }
  const delta = a.replyRate - b.replyRate;
  if (Math.abs(delta) < MIN_REPLY_RATE_LEAD) {
    return { winner: null, reason: 'lead_too_small' };
  }
  return {
    winner: delta > 0 ? 'property_fact' : 'curiosity_gap',
    reason: 'auto_promoted',
  };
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
    const day = now.getDay();
    if (day < 2 || day > 4) return false;
    const mins = now.getHours() * 60 + now.getMinutes();
    return mins >= 10 * 60 && mins < 11 * 60 + 30;
  }
}

export function openerMode(business = {}) {
  const mode = String(business?.smsOpenerMode || business?.abTestMode || 'standard').toLowerCase();
  return mode === 'ab_test' || mode === 'ab' ? 'ab_test' : 'standard';
}
