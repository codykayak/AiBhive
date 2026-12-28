import { createHmac, timingSafeEqual } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { COLLECTIONS } from '../unified/schema.js';
import {
  emailMarketForBuyer,
  previewAllTemplates,
  renderBuyerEmail,
} from './buyerEmailTemplates.js';

export const SENDGRID_SEND_URL = 'https://api.sendgrid.com/v3/mail/send';
export const DEFAULT_FROM_EMAIL = 'cody@mail.macrorei.com';
export const DEFAULT_REPLY_TO = 'cody@macrorei.com';
export const DEFAULT_DAILY_CAP = 100;
export const UNSUBSCRIBE_BASE = 'https://aibhive.com/api/lead-agent/email/unsubscribe';

const DAILY_COL = 'email_campaign_daily';

export function sendgridConfig(env = process.env) {
  return {
    apiKey: String(env.SENDGRID_API_KEY || '').trim(),
    fromEmail: String(env.SENDGRID_FROM_EMAIL || DEFAULT_FROM_EMAIL).trim() || DEFAULT_FROM_EMAIL,
    replyTo: String(env.SENDGRID_REPLY_TO || DEFAULT_REPLY_TO).trim() || DEFAULT_REPLY_TO,
    mailingAddress: String(env.MACROREI_MAILING_ADDRESS || '').trim(),
    dailyCap: Math.max(1, Number(env.SENDGRID_DAILY_CAP || DEFAULT_DAILY_CAP) || DEFAULT_DAILY_CAP),
    unsubscribeSecret:
      String(env.SENDGRID_UNSUBSCRIBE_SECRET || env.LEAD_AGENT_DEVICE_SECRET || env.CRON_SECRET || '').trim() ||
      'aibhive-email-unsub-dev',
  };
}

export function pacificDayKey(now = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles',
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

function b64url(buf) {
  return Buffer.from(buf)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function fromB64url(value) {
  const pad = value.length % 4 === 0 ? '' : '='.repeat(4 - (value.length % 4));
  return Buffer.from(String(value).replace(/-/g, '+').replace(/_/g, '/') + pad, 'base64').toString('utf8');
}

export function signUnsubscribeToken({ buyerId, email, secret }) {
  const payload = `${buyerId}|${String(email || '').trim().toLowerCase()}`;
  const sig = createHmac('sha256', secret).update(payload).digest();
  return `${b64url(payload)}.${b64url(sig)}`;
}

export function verifyUnsubscribeToken(token, secret) {
  const raw = String(token || '');
  const dot = raw.lastIndexOf('.');
  if (dot < 1) return null;
  try {
    const payload = fromB64url(raw.slice(0, dot));
    const given = Buffer.from(raw.slice(dot + 1).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
    const expected = createHmac('sha256', secret).update(payload).digest();
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    const [buyerId, email] = payload.split('|');
    if (!buyerId || !email) return null;
    return { buyerId, email };
  } catch {
    return null;
  }
}

export function unsubscribeUrl(token) {
  return `${UNSUBSCRIBE_BASE}?token=${encodeURIComponent(token)}`;
}

export function buyerEmailAddress(buyer) {
  return String(buyer?.email || buyer?.emails?.[0] || '')
    .trim()
    .toLowerCase();
}

export function isSuppressedBuyer(buyer) {
  return Boolean(
    buyer?.unsubscribed ||
      buyer?.emailUnsubscribed ||
      buyer?.bounced ||
      buyer?.suppressed ||
      buyer?.doNotContact ||
      buyer?.spamReport,
  );
}

export function buildSendgridPayload({ toEmail, toName, subject, text, html, fromEmail, replyTo, buyerId, market }) {
  return {
    personalizations: [
      {
        to: [{ email: toEmail, name: toName || undefined }],
        custom_args: { buyerId: String(buyerId || ''), market: String(market || '') },
      },
    ],
    from: { email: fromEmail, name: 'Cody Sims · MacroREI' },
    reply_to: { email: replyTo },
    subject,
    content: [
      { type: 'text/plain', value: text },
      { type: 'text/html', value: html },
    ],
    tracking_settings: {
      click_tracking: { enable: false, enable_text: false },
      open_tracking: { enable: false },
    },
  };
}

export async function loadBuyers(db, buyersOverride) {
  if (Array.isArray(buyersOverride)) return buyersOverride;
  if (!db) return [];
  const snap = await db.collection(COLLECTIONS.buyers).limit(2000).get();
  return snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}

export async function readDailySendCount(db, day = pacificDayKey(), memory) {
  if (memory) return Number(memory[day] || 0);
  if (!db) return 0;
  try {
    const snap = await db.collection(DAILY_COL).doc(day).get();
    return snap.exists ? Number(snap.data()?.sent || 0) : 0;
  } catch {
    return 0;
  }
}

async function incrementDailySendCount(db, day, memory) {
  if (memory) {
    memory[day] = Number(memory[day] || 0) + 1;
    return memory[day];
  }
  if (!db) return 0;
  await db.collection(DAILY_COL).doc(day).set(
    { date: day, sent: FieldValue.increment(1), updatedAt: FieldValue.serverTimestamp() },
    { merge: true },
  );
  return readDailySendCount(db, day);
}

async function logEmailOutreach(db, entry) {
  if (!db) return null;
  try {
    const ref = await db.collection(COLLECTIONS.outreachLog).add({
      leadId: entry.buyerId || null,
      buyerId: entry.buyerId || null,
      market: entry.market || null,
      zip: entry.zip || null,
      direction: entry.direction || 'outbound',
      channel: 'email',
      body: String(entry.body || '').slice(0, 800),
      email: entry.email || null,
      disposition: entry.disposition || null,
      at: FieldValue.serverTimestamp(),
    });
    return ref.id;
  } catch (err) {
    console.warn('[buyer-email] outreach_log write failed', err?.message || err);
    return null;
  }
}

async function patchBuyer(db, buyerId, patch) {
  if (!db || !buyerId) return;
  await db.collection(COLLECTIONS.buyers).doc(buyerId).set(
    { ...patch, updatedAt: FieldValue.serverTimestamp() },
    { merge: true },
  );
}

export function classifyBuyers(buyers, { mailingAddress, secret }) {
  const byMarket = { columbia_sc: 0, spartanburg_sc: 0, eugene_or: 0 };
  const eligible = [];
  let suppressed = 0;
  let missingEmail = 0;
  for (const buyer of buyers || []) {
    const email = buyerEmailAddress(buyer);
    if (!email) {
      missingEmail += 1;
      continue;
    }
    if (isSuppressedBuyer(buyer)) {
      suppressed += 1;
      continue;
    }
    const market = emailMarketForBuyer(buyer);
    byMarket[market] += 1;
    const token = signUnsubscribeToken({ buyerId: buyer.id, email, secret });
    const rendered = renderBuyerEmail({
      market,
      buyer,
      mailingAddress,
      unsubscribeUrl: unsubscribeUrl(token),
    });
    eligible.push({ buyer, email, market, token, rendered });
  }
  return { byMarket, eligible, suppressed, missingEmail };
}

export async function previewCampaign({ db, buyers, env = process.env, memoryDaily } = {}) {
  const cfg = sendgridConfig(env);
  const rows = await loadBuyers(db, buyers);
  const classified = classifyBuyers(rows, { mailingAddress: cfg.mailingAddress, secret: cfg.unsubscribeSecret });
  const day = pacificDayKey();
  const sentToday = await readDailySendCount(db, day, memoryDaily);
  const remaining = Math.max(0, cfg.dailyCap - sentToday);
  return {
    dryRun: true,
    sent: false,
    sendgridConfigured: Boolean(cfg.apiKey),
    fromEmail: cfg.fromEmail,
    replyTo: cfg.replyTo,
    mailingAddressSet: Boolean(cfg.mailingAddress),
    dailyCap: cfg.dailyCap,
    sentToday,
    remainingToday: remaining,
    recipientCounts: classified.byMarket,
    eligibleCount: classified.eligible.length,
    suppressedCount: classified.suppressed,
    missingEmailCount: classified.missingEmail,
    wouldSend: Math.min(classified.eligible.length, remaining),
    templates: previewAllTemplates({
      mailingAddress: cfg.mailingAddress,
      unsubscribeUrl: unsubscribeUrl('preview'),
    }),
    previews: classified.eligible.slice(0, 6).map((row) => ({
      buyerId: row.buyer.id,
      email: row.email,
      market: row.market,
      subject: row.rendered.subject,
      text: row.rendered.text,
      bodyWordCount: row.rendered.bodyWordCount,
    })),
  };
}

export function assertSendApproval(body = {}) {
  if (body.approvedByUser !== true) {
    const err = new Error('Live send requires approvedByUser: true');
    err.status = 403;
    err.code = 'approval_required';
    throw err;
  }
  if (body.dryRun !== false) {
    const err = new Error('Live send requires dryRun: false');
    err.status = 403;
    err.code = 'dry_run_required';
    throw err;
  }
}

export async function sendCampaign({
  db,
  buyers,
  env = process.env,
  fetchImpl = globalThis.fetch,
  memoryDaily,
  body = {},
} = {}) {
  assertSendApproval(body);
  const cfg = sendgridConfig(env);
  if (!cfg.apiKey) {
    const err = new Error('SENDGRID_API_KEY is not configured');
    err.status = 503;
    err.code = 'missing_sendgrid_key';
    throw err;
  }
  if (!cfg.mailingAddress) {
    const err = new Error('MACROREI_MAILING_ADDRESS is required for CAN-SPAM live sends');
    err.status = 400;
    err.code = 'missing_mailing_address';
    throw err;
  }
  const preview = await previewCampaign({ db, buyers, env, memoryDaily });
  const rows = classifyBuyers(await loadBuyers(db, buyers), {
    mailingAddress: cfg.mailingAddress,
    secret: cfg.unsubscribeSecret,
  }).eligible.slice(0, preview.remainingToday);

  const results = [];
  for (const row of rows) {
    const payload = buildSendgridPayload({
      toEmail: row.email,
      toName: row.buyer.entityName || row.buyer.name,
      subject: row.rendered.subject,
      text: row.rendered.text,
      html: row.rendered.html,
      fromEmail: cfg.fromEmail,
      replyTo: cfg.replyTo,
      buyerId: row.buyer.id,
      market: row.market,
    });
    let ok = false;
    let status = 0;
    let error = '';
    try {
      const res = await fetchImpl(SENDGRID_SEND_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${cfg.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      status = res.status;
      ok = res.status === 202 || res.status === 200;
      if (!ok) error = `sendgrid_${res.status}`;
    } catch (err) {
      error = err?.message || 'send_failed';
    }
    if (ok) {
      await incrementDailySendCount(db, pacificDayKey(), memoryDaily);
      await patchBuyer(db, row.buyer.id, {
        lastEmailAt: new Date().toISOString(),
        lastEmailMarket: row.market,
        emailStatus: 'sent',
      });
      await logEmailOutreach(db, {
        buyerId: row.buyer.id,
        market: row.market,
        zip: row.buyer.zip,
        email: row.email,
        body: row.rendered.subject,
        disposition: 'sent',
      });
    } else {
      const bounced = status === 400 || status === 406;
      await patchBuyer(db, row.buyer.id, {
        emailStatus: bounced ? 'bounced' : 'error',
        bounced: bounced || undefined,
        lastEmailError: error,
      });
      await logEmailOutreach(db, {
        buyerId: row.buyer.id,
        market: row.market,
        zip: row.buyer.zip,
        email: row.email,
        body: error,
        disposition: bounced ? 'bounce' : 'error',
      });
    }
    results.push({ buyerId: row.buyer.id, email: row.email, market: row.market, ok, status, error });
  }

  return {
    dryRun: false,
    sent: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    skippedForCap: Math.max(0, preview.eligibleCount - rows.length),
    results,
  };
}

export async function markBuyerUnsubscribed(db, { buyerId, email }) {
  await patchBuyer(db, buyerId, {
    unsubscribed: true,
    emailUnsubscribed: true,
    unsubscribedAt: new Date().toISOString(),
    emailStatus: 'unsubscribed',
  });
  await logEmailOutreach(db, {
    buyerId,
    email,
    disposition: 'unsubscribe',
    direction: 'inbound',
    body: 'Buyer unsubscribed via email link',
  });
  return { ok: true, buyerId, email };
}

export async function applySendgridEvent(db, event = {}) {
  const email = String(event.email || '').trim().toLowerCase();
  const buyerId = String(event.buyerId || event.custom_args?.buyerId || '').trim();
  const kind = String(event.event || '').toLowerCase();
  if (!['bounce', 'dropped', 'spamreport', 'unsubscribe', 'group_unsubscribe'].includes(kind)) {
    return { ok: true, ignored: true, event: kind };
  }
  const patch = { lastEmailEvent: kind, lastEmailEventAt: new Date().toISOString() };
  if (kind === 'bounce' || kind === 'dropped') {
    patch.bounced = true;
    patch.suppressed = true;
    patch.emailStatus = 'bounced';
  }
  if (kind === 'spamreport') {
    patch.spamReport = true;
    patch.suppressed = true;
    patch.emailStatus = 'spam';
  }
  if (kind === 'unsubscribe' || kind === 'group_unsubscribe') {
    patch.unsubscribed = true;
    patch.emailUnsubscribed = true;
    patch.emailStatus = 'unsubscribed';
  }
  if (buyerId) await patchBuyer(db, buyerId, patch);
  else if (email && db) {
    const snap = await db.collection(COLLECTIONS.buyers).where('email', '==', email).limit(1).get();
    if (!snap.empty) await patchBuyer(db, snap.docs[0].id, patch);
  }
  await logEmailOutreach(db, {
    buyerId: buyerId || null,
    email,
    disposition: kind,
    direction: 'inbound',
    body: String(event.reason || kind).slice(0, 300),
  });
  return { ok: true, event: kind, buyerId: buyerId || null };
}

export { previewAllTemplates };
