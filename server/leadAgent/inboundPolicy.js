import { todayKey } from './automation.js';

/**
 * Eligibility and category rules for Cody's personal-phone auto-replies.
 * Pure functions: no Firestore, no SMS, no Twilio.
 *
 * Hard skips run before any classification. Low confidence becomes "other"
 * and sends nothing. Auto-replies are not cold outreach.
 */

export const JOBS_URL = 'https://aibhive.com/jobs';
export const REPLY_SIGN = '— Cody / MacroREI';
export const DEFAULT_CONTACT_TAGS = ['Buyer', 'Seller', 'Lead', 'Agent', 'Caller'];
export const DEFAULT_AUTO_REPLY_DAILY_CAP = 40;
export const DEFAULT_MIN_CONFIDENCE = 0.75;
export const DEFAULT_MAX_PER_CONTACT = 2;
export const AUTO_REPLY_WINDOW_START = 8;
export const AUTO_REPLY_WINDOW_END = 21;
export const LAUREN_BUYER_ID = 'lauren-pinga';

const CATEGORIES = new Set([
  'seller_interested',
  'seller_question',
  'not_interested',
  'opt_out',
  'buyer',
  'job_applicant',
  'carrier_bounce',
  'other',
]);

const TOPICAL = new Set([
  'seller_interested',
  'seller_question',
  'not_interested',
  'opt_out',
  'buyer',
  'job_applicant',
  'carrier_bounce',
]);

export function autoReplySettings(business = {}) {
  const cap = Number(business.autoReplyDailyCap);
  const confidence = Number(business.autoReplyMinConfidence);
  const perContact = Number(business.autoReplyMaxPerContact);
  const tags = Array.isArray(business.autoReplyContactTags) ? business.autoReplyContactTags : [];
  return {
    enabled: business.autoRepliesEnabled !== false,
    dailyCap: Number.isFinite(cap) && cap > 0 ? cap : DEFAULT_AUTO_REPLY_DAILY_CAP,
    minConfidence: Number.isFinite(confidence) && confidence > 0 && confidence <= 1 ? confidence : DEFAULT_MIN_CONFIDENCE,
    maxPerContact: Number.isFinite(perContact) && perContact > 0 ? perContact : DEFAULT_MAX_PER_CONTACT,
    windowStart: AUTO_REPLY_WINDOW_START,
    windowEnd: AUTO_REPLY_WINDOW_END,
    tags: tags.map((t) => String(t || '').trim()).filter(Boolean).length
      ? tags.map((t) => String(t).trim())
      : DEFAULT_CONTACT_TAGS,
  };
}

export function normalizeE164(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  if (digits.length > 11) return `+${digits}`;
  return '';
}

export function phoneKey(phone) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) return digits.slice(1);
  return digits.length === 10 ? digits : '';
}

/** US short codes are 5–6 digits. Anything that is not a real subscriber number. */
export function isShortCodeAddress(from) {
  const raw = String(from || '').trim();
  if (!raw) return true;
  const digits = raw.replace(/\D/g, '');
  if (/[a-z]/i.test(raw) && digits.length < 10) return true;
  if (!digits) return true;
  if (digits.length >= 10) return false;
  return true;
}

export function contactNameIsTagged(name, tags = DEFAULT_CONTACT_TAGS) {
  const raw = String(name || '').trim();
  if (!raw) return false;
  return tags.some((tag) => {
    const t = String(tag || '').trim();
    if (!t) return false;
    const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(raw);
  });
}

export function isOptOutText(text) {
  const raw = String(text || '').trim();
  const t = raw.toLowerCase();
  if (!t) return false;
  if (['stop', 'stopall', 'unsubscribe', 'cancel', 'end', 'quit'].includes(t)) return true;
  return /\b(unsubscribe|stop texting|stop messaging|don'?t text me|do not text me|do not contact|don'?t contact|remove me|opt[\s-]?out)\b/i.test(raw);
}

/** Carrier / SMSC bounce notices. These are not homeowner replies. */
export function isCarrierBounceText(text) {
  const raw = String(text || '');
  if (!raw.trim()) return false;
  return (
    /message blocking is active/i.test(raw) ||
    /unable to receive (this )?message/i.test(raw) ||
    /free msg:\s*receiver/i.test(raw) ||
    /\b(delivery (failure|failed)|undeliverable|not delivered|message blocked)\b/i.test(raw)
  );
}

export function isWrongNumberText(text) {
  return /\bwrong number\b/i.test(String(text || ''));
}

export function isPoliteRejectionText(text) {
  const raw = String(text || '').trim();
  if (!raw) return false;
  if (isWrongNumberText(raw)) return true;
  if (/\b(not interested|no thanks|no thank you|already sold|not selling|stop calling|leave me alone)\b/i.test(raw)) {
    return true;
  }
  // "We own and we are not." / "we are not interested" / "I am not selling"
  if (/\bwe own\b/i.test(raw) && /\b(not|no)\b/i.test(raw)) return true;
  if (/\b(we|i) (are|am) not\b/i.test(raw)) return true;
  if (/^(no|nope|nah)[.!]?$/i.test(raw)) return true;
  return false;
}

/**
 * Short replies to our "do you own / interested in selling?" text.
 * "Yes" / "Ya" / "Maybe" / "Call me" are interested, not low-confidence noise.
 */
export function isInterestedHomeownerReply(text) {
  const raw = String(text || '').trim();
  if (!raw) return false;
  if (/^(yes|ya|yea|yeah|yep|yup|sure|ok|okay|maybe|possibly)([,.!?\s].*)?$/i.test(raw)) return true;
  if (/\b(tell me more|call me|please call|give me a call|i(?:'m| am) interested|want to sell|interested in selling|make (me )?an offer|what would you (pay|offer)|how much)\b/i.test(raw)) {
    return /\b(how much|what would you (pay|offer)|make (me )?an offer)\b/i.test(raw) ? false : true;
  }
  if (/\b(yes|ya|yeah|yep)\b/i.test(raw) && raw.length <= 40) return true;
  return false;
}

export function classifyWithLeadContext(text, { knownOutreach = false, lastOutbound = '' } = {}) {
  const raw = String(text || '');
  if (isCarrierBounceText(raw)) {
    return { category: 'carrier_bounce', confidence: 0.99, gaveTime: false, name: '', email: '', draft: '', closedReason: '' };
  }
  if (isOptOutText(raw)) {
    return { category: 'opt_out', confidence: 0.99, gaveTime: false, name: '', email: '', draft: '', closedReason: '' };
  }
  if (knownOutreach && isWrongNumberText(raw)) {
    return { category: 'not_interested', confidence: 0.95, gaveTime: false, name: '', email: '', draft: '', closedReason: 'wrong_number' };
  }
  if (knownOutreach && isPoliteRejectionText(raw)) {
    return { category: 'not_interested', confidence: 0.93, gaveTime: false, name: '', email: '', draft: '', closedReason: 'not_interested' };
  }
  if (/\b(how much|what(?:'s| is) your offer|your (?:price|offer)|what would you pay|cash offer|offer price|make (me )?an offer)\b/i.test(raw)) {
    return { category: 'seller_question', confidence: 0.86, gaveTime: false, name: '', email: '', draft: '', closedReason: '' };
  }
  if (knownOutreach && isInterestedHomeownerReply(raw)) {
    return {
      category: 'seller_interested',
      confidence: 0.92,
      gaveTime: looksLikeSchedule(raw),
      name: '',
      email: '',
      draft: '',
      closedReason: '',
    };
  }
  const fallback = keywordClassification(raw);
  return { ...fallback, closedReason: fallback.category === 'not_interested' ? 'not_interested' : '' };
}

export function looksLikeSchedule(text) {
  const t = String(text || '');
  if (/\b\d{1,2}(:\d{2})?\s*(a\.?m\.?|p\.?m\.?)\b/i.test(t)) return true;
  if (/\b(tomorrow|tonight|this afternoon|this morning|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i.test(t)) {
    return true;
  }
  if (/\b(after|before|around)\s+\d{1,2}\b/i.test(t)) return true;
  return false;
}

export function extractEmail(text) {
  const m = String(text || '').match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return m ? m[0].toLowerCase() : '';
}

export function firstName(name) {
  const parts = String(name || '')
    .replace(/^(buyer|seller|lead|agent|caller)\b[:\s-]*/i, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const word = parts.find((p) => /^[A-Za-z][A-Za-z'.-]{1,}$/.test(p) && !/^(buyer|seller|lead|agent|caller)$/i.test(p));
  return word || '';
}

export function pacificParts(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now instanceof Date ? now : new Date(now));
  const get = (type) => Number(parts.find((p) => p.type === type)?.value);
  const hour = get('hour');
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: hour === 24 ? 0 : hour,
    minute: get('minute'),
    second: get('second'),
  };
}

export function isWithinAutoReplyWindow(now = new Date(), start = AUTO_REPLY_WINDOW_START, end = AUTO_REPLY_WINDOW_END) {
  const { hour } = pacificParts(now);
  return hour >= start && hour < end;
}

function zonedTimeToUtc(year, month, day, hour, minute) {
  let utc = Date.UTC(year, month - 1, day, hour, minute, 0);
  for (let i = 0; i < 4; i += 1) {
    const p = pacificParts(new Date(utc));
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const wanted = Date.UTC(year, month - 1, day, hour, minute, 0);
    const diff = wanted - asUtc;
    if (diff === 0) return new Date(utc);
    utc += diff;
  }
  return new Date(utc);
}

function nextCalendarDay(year, month, day) {
  const t = new Date(Date.UTC(year, month - 1, day, 12, 0, 0) + 24 * 60 * 60 * 1000);
  return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() };
}

/** If the window is open, returns `now`. Otherwise the next 8:00 AM Pacific. */
export function nextAutoReplyInstant(now = new Date(), start = AUTO_REPLY_WINDOW_START, end = AUTO_REPLY_WINDOW_END) {
  const instant = now instanceof Date ? now : new Date(now);
  if (isWithinAutoReplyWindow(instant, start, end)) return new Date(instant.getTime());
  const parts = pacificParts(instant);
  const day = parts.hour >= end ? nextCalendarDay(parts.year, parts.month, parts.day) : parts;
  return zonedTimeToUtc(day.year, day.month, day.day, start, 0);
}

export function autoReplyDelayMs(random = Math.random) {
  const roll = Math.min(0.999999, Math.max(0, Number(random()) || 0));
  return 30_000 + Math.floor(roll * 60_001);
}

export function scheduleAutoReply(now = new Date(), random = Math.random, start = AUTO_REPLY_WINDOW_START, end = AUTO_REPLY_WINDOW_END) {
  const delayMs = autoReplyDelayMs(random);
  const open = isWithinAutoReplyWindow(now, start, end);
  const base = open ? new Date(now) : nextAutoReplyInstant(now, start, end);
  return {
    notBefore: new Date(base.getTime() + (open ? delayMs : delayMs)).toISOString(),
    delayMs,
    waitedForMorning: !open,
  };
}

function stripForeignLinks(text, allowJobsLink) {
  return String(text || '').replace(/https?:\/\/\S+/gi, (url) => {
    if (!allowJobsLink) return '';
    return url.replace(/[),.;]+$/, '') === JOBS_URL ? JOBS_URL : '';
  }).replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

export function signReply(body, { allowJobsLink = false } = {}) {
  let text = stripForeignLinks(body, allowJobsLink);
  if (!allowJobsLink && text.includes(JOBS_URL)) text = text.replaceAll(JOBS_URL, '').trim();
  if (allowJobsLink && !text.includes(JOBS_URL)) {
    text = `${text} ${JOBS_URL}`.trim();
  }
  if (!/cody\s*\/\s*macrorei/i.test(text)) text = `${text}\n${REPLY_SIGN}`.trim();
  return text.slice(0, 320);
}

export function keywordClassification(text) {
  const raw = String(text || '');
  const t = raw.toLowerCase();
  if (isOptOutText(raw)) return { category: 'opt_out', confidence: 0.99, gaveTime: false, name: '', email: '', draft: '' };
  if (/\b(job|hiring|cold\s*caller|\bcaller\b|commission|application|apply|hours available|sales experience)\b/i.test(raw)) {
    return { category: 'job_applicant', confidence: 0.82, gaveTime: looksLikeSchedule(raw), name: '', email: extractEmail(raw), draft: '' };
  }
  if (/\b(buyers?\s+list|send me deals|add me to (the )?list|i want deals)\b/i.test(raw)) {
    return { category: 'buyer', confidence: 0.84, gaveTime: false, name: '', email: extractEmail(raw), draft: '' };
  }
  if (/\b(how much|what(?:'s| is) your offer|your (?:price|offer)|what would you pay|cash offer|offer price)\b/i.test(raw)) {
    return { category: 'seller_question', confidence: 0.8, gaveTime: false, name: '', email: '', draft: '' };
  }
  if (isCarrierBounceText(raw)) {
    return { category: 'carrier_bounce', confidence: 0.99, gaveTime: false, name: '', email: '', draft: '' };
  }
  if (isWrongNumberText(raw) || isPoliteRejectionText(raw)) {
    return { category: 'not_interested', confidence: 0.84, gaveTime: false, name: '', email: '', draft: '' };
  }
  if (/\b(want to sell|interested in selling|i(?:'m| am) interested|yes,? (?:i )?(?:want|will) sell)\b/i.test(raw)) {
    return { category: 'seller_interested', confidence: 0.82, gaveTime: looksLikeSchedule(raw), name: '', email: '', draft: '' };
  }
  return { category: 'other', confidence: 0.2, gaveTime: false, name: '', email: extractEmail(raw), draft: '' };
}

export function normalizeClassification(raw, { minConfidence = DEFAULT_MIN_CONFIDENCE, needsHighConfidence = false } = {}) {
  const category = CATEGORIES.has(raw?.category) ? raw.category : 'other';
  const confidence = Number(raw?.confidence);
  const conf = Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : 0;
  const base = {
    category,
    confidence: conf,
    name: String(raw?.name || '').slice(0, 120),
    email: extractEmail(raw?.email || '') || extractEmail(String(raw?.email || '')),
    gaveTime: Boolean(raw?.gaveTime),
    draft: String(raw?.draft || '').slice(0, 320),
    lowConfidence: false,
  };
  if (category === 'opt_out') return { ...base, category: 'opt_out', confidence: Math.max(conf, minConfidence) };
  if (category === 'carrier_bounce') return { ...base, category: 'carrier_bounce', confidence: Math.max(conf, minConfidence) };
  if (conf < minConfidence || !TOPICAL.has(category)) {
    return { ...base, category: 'other', lowConfidence: conf < minConfidence };
  }
  if (needsHighConfidence && !TOPICAL.has(category)) {
    return { ...base, category: 'other', lowConfidence: true };
  }
  return base;
}

/**
 * Match a texter to a https://aibhive.com/jobs submission.
 * Phone (E.164) first, then an email present on the text, then a full name present on the text or contact name.
 * No phone on the form is fine: email or name still match. If none of those hit, they have not applied.
 */
export function matchJobApplication(applications, { phone, email, name, text } = {}) {
  const list = Array.isArray(applications) ? applications : [];
  const targetKey = phoneKey(phone);
  if (targetKey) {
    const byPhone = list.find((app) => phoneKey(app?.phone) && phoneKey(app.phone) === targetKey);
    if (byPhone) return { matched: true, via: 'phone', application: byPhone };
  }
  const mail = (email || extractEmail(text) || '').toLowerCase();
  if (mail) {
    const byEmail = list.find((app) => String(app?.email || '').trim().toLowerCase() === mail);
    if (byEmail) return { matched: true, via: 'email', application: byEmail };
  }
  const blob = `${text || ''} ${name || ''}`.toLowerCase();
  for (const app of list) {
    const parts = String(app?.name || '')
      .toLowerCase()
      .split(/\s+/)
      .map((p) => p.replace(/[^a-z]/g, ''))
      .filter((p) => p.length >= 3);
    if (parts.length < 2) continue;
    if (parts.every((p) => blob.includes(p))) return { matched: true, via: 'name', application: app };
  }
  return { matched: false, via: null, application: null };
}

export function laurenBuyerSeed() {
  return {
    id: LAUREN_BUYER_ID,
    name: 'Lauren Pinga',
    company: 'Pinegate Homes',
    phone: '',
    email: 'deals@pinegatehomes.com',
    areas: [],
    priceRange: '',
    propertyTypes: [],
    financing: '',
    source: 'inbound text Dec 16 2026',
    notes: 'asked to be added to buyers list; text or email anytime. Last name starts with Pinga.',
    doNotContact: false,
  };
}

function replyBody(category, ctx) {
  const name = firstName(ctx.displayName);
  const who = name ? ` ${name}` : '';
  if (category === 'seller_interested') {
    return signReply(
      `Thanks${who}, I'd like to talk about the property. What's the condition, your timeline, and the best time to call?`,
    );
  }
  if (category === 'not_interested') {
    return '';
  }
  if (category === 'buyer') {
    return signReply(`Thanks${who}, you're on the list. I'll send deals as they come.`);
  }
  if (category === 'job_applicant') {
    if (ctx.applied && ctx.gaveTime) return signReply(`Thanks${who}, I'll call you then.`);
    if (ctx.applied) return signReply(`Thanks for applying${name ? `, ${name}` : ''}. What's a good time for a phone interview?`);
    return signReply(
      'Thanks for your interest. Please fill out the job application at https://aibhive.com/jobs and I will follow up from there.',
      { allowJobsLink: true },
    );
  }
  return '';
}

function draftBody(classification) {
  const drafted = signReply(classification?.draft || 'Thanks for the question on price and terms. I will look at it and reply myself.');
  return drafted;
}

/**
 * Decide what to do with one inbound text. Classification may be null when the gate skips first.
 */
export function planInboundReply({
  from,
  body,
  mediaOnly = false,
  isGroup = false,
  inContacts = false,
  contactName = '',
  contactsChecked = false,
  knownOutreach = false,
  knownBuyer = false,
  knownApplicant = false,
  doNotContact = false,
  classification = null,
  jobMatch = null,
  lastOutbound = '',
  historical = false,
  settings,
  sentToday = 0,
  sentToContact24h = 0,
  now = new Date(),
  random = Math.random,
} = {}) {
  const cfg = settings?.windowEnd ? settings : autoReplySettings(settings || {});
  const phone = normalizeE164(from);
  const text = String(body || '');
  const base = {
    phone,
    category: 'other',
    confidence: 0,
    decision: 'skipped',
    reason: '',
    reply: '',
    send: false,
    notBefore: null,
    delayMs: 0,
    waitedForMorning: false,
    notify: null,
    draft: null,
    hot: false,
    dnc: false,
    closeLead: false,
    stopOutreach: false,
    closedReason: '',
    carrierBounce: false,
    saveBuyer: false,
    saveApplicant: false,
    applied: false,
    jobApplicationId: '',
    displayName: '',
  };

  if (mediaOnly || !text.trim()) return { ...base, reason: 'media_only' };
  if (isGroup) return { ...base, reason: 'group_or_mms' };
  if (isShortCodeAddress(from)) return { ...base, reason: 'short_code' };
  if (isCarrierBounceText(text)) {
    return {
      ...base,
      category: 'carrier_bounce',
      confidence: 0.99,
      decision: 'skipped',
      reason: 'carrier_bounce',
      carrierBounce: true,
    };
  }

  const tagged = Boolean(inContacts && contactNameIsTagged(contactName, cfg.tags));
  // Contacted homeowner leads are real-estate conversations even if the number is saved
  // under a personal name. Untagged personal contacts who were never texted stay skipped.
  if (inContacts && !tagged && !knownOutreach && !knownBuyer && !knownApplicant) {
    const dnc = Boolean(isOptOutText(text) && (knownOutreach || knownBuyer || knownApplicant));
    return { ...base, reason: 'personal_contact', category: dnc ? 'opt_out' : 'other', dnc, confidence: dnc ? 0.99 : 0 };
  }

  if (doNotContact) return { ...base, reason: 'do_not_contact', category: 'opt_out', dnc: true, confidence: 1, stopOutreach: true };

  const known = Boolean(knownOutreach || knownBuyer || knownApplicant || tagged);
  if (!known && !contactsChecked) return { ...base, reason: 'contacts_not_checked' };
  if (!known && inContacts && !tagged) return { ...base, reason: 'personal_contact' };

  const ruled = classifyWithLeadContext(text, { knownOutreach, lastOutbound });
  let classified = isOptOutText(text)
    ? { category: 'opt_out', confidence: 0.99, name: '', email: '', gaveTime: false, draft: '', lowConfidence: false }
    : ruled.category !== 'other'
      ? { ...ruled, lowConfidence: false }
      : normalizeClassification(classification || ruled, {
          minConfidence: cfg.minConfidence,
          needsHighConfidence: !known,
        });

  const applied = Boolean(jobMatch?.matched);
  const gaveTime = Boolean(classified.gaveTime || (knownApplicant && applied && looksLikeSchedule(text)));
  if (knownApplicant && applied && looksLikeSchedule(text) && classified.category === 'other') {
    classified = { ...classified, category: 'job_applicant', confidence: Math.max(classified.confidence, 0.8), gaveTime: true, lowConfidence: false };
  }

  const displayName = classified.name || contactName || jobMatch?.application?.name || '';
  const next = {
    ...base,
    category: classified.category,
    confidence: classified.confidence,
    displayName,
    applied,
    gaveTime,
    jobApplicationId: jobMatch?.application?.id || '',
  };

  if (classified.category === 'carrier_bounce') {
    return { ...next, decision: 'skipped', reason: 'carrier_bounce', carrierBounce: true };
  }
  if (classified.category === 'other') {
    return {
      ...next,
      decision: 'skipped',
      reason: classified.lowConfidence ? 'low_confidence' : 'not_real_estate_or_job',
      stopOutreach: Boolean(knownOutreach),
    };
  }
  if (classified.category === 'opt_out') {
    return { ...next, decision: 'skipped', reason: 'opt_out', dnc: true, stopOutreach: true };
  }
  if (classified.category === 'seller_question') {
    const draft = draftBody(classified);
    return {
      ...next,
      decision: 'drafted',
      reason: 'needs_approval',
      reply: draft,
      draft: { to: phone, body: draft },
      hot: Boolean(knownOutreach),
      stopOutreach: Boolean(knownOutreach),
      notify: {
        title: knownOutreach ? 'Hot seller lead' : 'Draft to approve',
        body: `${phone} asked about price or terms. Approve or edit before it sends.`,
      },
    };
  }

  const notify = classified.category === 'seller_interested'
    ? { title: 'Hot seller lead', body: `${displayName || phone}: ${text.slice(0, 140)}` }
    : classified.category === 'job_applicant' && applied && gaveTime
      ? { title: 'Interview time', body: `${displayName || phone} can talk. They said: ${text.slice(0, 140)}` }
      : null;
  const flagged = {
    ...next,
    notify: historical ? null : notify,
    hot: classified.category === 'seller_interested',
    closeLead: classified.category === 'not_interested',
    closedReason: classified.category === 'not_interested' ? classified.closedReason || (isWrongNumberText(text) ? 'wrong_number' : 'not_interested') : '',
    stopOutreach: Boolean(
      knownOutreach || classified.category === 'seller_interested' || classified.category === 'not_interested',
    ),
    saveBuyer: classified.category === 'buyer',
    saveApplicant: classified.category === 'job_applicant',
  };
  if (classified.category === 'not_interested') {
    return { ...flagged, decision: 'skipped', reason: 'not_interested', send: false };
  }
  if (historical) return { ...flagged, decision: 'skipped', reason: 'historical_sync', send: false };
  if (!cfg.enabled) return { ...flagged, decision: 'skipped', reason: 'auto_replies_off', send: false };
  if (sentToday >= cfg.dailyCap) {
    return { ...flagged, decision: 'skipped', reason: 'auto_reply_daily_cap', send: false };
  }
  if (sentToContact24h >= cfg.maxPerContact) {
    return { ...flagged, decision: 'skipped', reason: 'per_contact_cap', send: false };
  }

  const reply = replyBody(classified.category, { displayName, applied, gaveTime });
  if (!reply) return { ...flagged, decision: 'skipped', reason: 'no_reply_template', send: false };
  const when = scheduleAutoReply(now, random, cfg.windowStart, cfg.windowEnd);

  return {
    ...flagged,
    decision: 'replied',
    reason: when.waitedForMorning ? 'waiting_until_morning' : 'queued',
    reply,
    send: true,
    notBefore: when.notBefore,
    delayMs: when.delayMs,
    waitedForMorning: when.waitedForMorning,
    dnc: false,
  };
}

export function getAutoRepliesSentToday(business, now = new Date()) {
  const key = todayKey(business, now);
  const n = Number(business?.autoRepliesSentByDay?.[key] || 0);
  return Number.isFinite(n) ? n : 0;
}

export function describeOutboundReason(reason) {
  const key = String(reason || '').trim();
  if (key === 'sent' || key === 'ok') return 'First text sent.';
  if (key === 'automation_off') return 'Server automation is OFF';
  if (key === 'outside_hours') return 'outside send window';
  if (key === 'daily_cap') return 'daily cap reached';
  if (key === 'no_leads') return 'No leads waiting to text';
  if (key === 'sms_permission') return 'Send SMS permission is required';
  return key || 'No text sent';
}
