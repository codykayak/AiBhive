/**
 * Pure skip-trace planning and result mapping. No network and no Firestore.
 * Normal and advanced batch traces are submitted by tracerfyClient.runBatchTrace.
 * Instant lookup is not used.
 */
import { buildPhoneFields, normalizeLineType, normalizeNumberInputs } from './phoneQueue.js';
import { normalizePhone } from './smsProvider.js';
import { runBatchTrace } from './tracerfyClient.js';

export const NORMAL_USD_PER_HIT = 0.02;
export const ADVANCED_USD_PER_HIT = 0.04;
export const FAMILY_USD_PER_HIT = 0.3;
export const FAMILY_CREDITS = 15;
export const USD_PER_CREDIT = 0.02;
export const DEFAULT_DAILY_SPEND_CAP_USD = 10;

const STATE_NAMES = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO',
  connecticut: 'CT', delaware: 'DE', florida: 'FL', georgia: 'GA', hawaii: 'HI', idaho: 'ID',
  illinois: 'IL', indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY', louisiana: 'LA',
  maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN',
  mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV',
  'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY',
  'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH', oklahoma: 'OK', oregon: 'OR',
  pennsylvania: 'PA', 'rhode island': 'RI', 'south carolina': 'SC', 'south dakota': 'SD',
  tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT', virginia: 'VA', washington: 'WA',
  'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY', 'district of columbia': 'DC',
};

function clean(value) {
  return String(value || '').trim();
}

export function toStateCode(raw) {
  const s = clean(raw).replace(/\./g, '');
  if (/^[A-Za-z]{2}$/.test(s)) return s.toUpperCase();
  return STATE_NAMES[s.toLowerCase()] || '';
}

export function tracerfyConfig(env = process.env) {
  const key = clean(env.TRACERFY_API_KEY);
  const enabledFlag = /^(1|true|yes|on)$/i.test(clean(env.TRACERFY_ENABLED));
  const capRaw = env.TRACERFY_DAILY_SPEND_CAP_USD;
  let dailySpendCapUsd = DEFAULT_DAILY_SPEND_CAP_USD;
  if (capRaw != null && clean(capRaw) !== '') {
    const n = Number(capRaw);
    dailySpendCapUsd = Number.isFinite(n) && n >= 0 ? n : DEFAULT_DAILY_SPEND_CAP_USD;
  }
  let reason = null;
  if (!key) reason = 'skip tracing not configured';
  else if (!enabledFlag) reason = 'Skip tracing is turned off until TRACERFY_ENABLED is set to true.';
  return {
    key,
    configured: Boolean(key),
    enabledFlag,
    enabled: Boolean(key) && enabledFlag,
    reason,
    dailySpendCapUsd,
    usdPerCredit: USD_PER_CREDIT,
    normalUsdPerHit: NORMAL_USD_PER_HIT,
    advancedUsdPerHit: ADVANCED_USD_PER_HIT,
  };
}

export function publicSkipTraceStatus(cfg, spend, dayKey) {
  const day = spend?.spendByDay?.[dayKey] || {};
  return {
    ok: true,
    configured: cfg.configured,
    enabled: cfg.enabled,
    reason: cfg.reason,
    dailySpendCapUsd: cfg.dailySpendCapUsd,
    spentTodayUsd: roundUsd(Number(day.usd || 0)),
    creditsToday: Number(day.credits || 0),
    creditsTotal: Number(spend?.creditsTotal || 0),
    estimates: {
      normalUsdPerHit: NORMAL_USD_PER_HIT,
      advancedUsdPerHit: ADVANCED_USD_PER_HIT,
      familyUsdPerHit: FAMILY_USD_PER_HIT,
      familyCredits: FAMILY_CREDITS,
      missesFree: true,
    },
  };
}

export function roundUsd(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

export function hitPriceUsd(mode) {
  return mode === 'advanced' ? ADVANCED_USD_PER_HIT : NORMAL_USD_PER_HIT;
}

export function creditsForTrace(mode) {
  return mode === 'advanced' ? 2 : 1;
}

export function splitPersonName(raw) {
  const s = clean(raw).replace(/\s*&\s*\d+\s*$/, '').trim();
  if (!s) return { first: '', last: '' };
  if (s.includes(',')) {
    const [last, rest] = s.split(',');
    const first = clean(rest).split(/\s+/)[0] || '';
    return { first, last: clean(last) };
  }
  const parts = s.split(/\s+/).filter(Boolean);
  if (parts.length === 1) return { first: parts[0], last: '' };
  return { first: parts[0], last: parts[parts.length - 1] };
}

export function traceAddressFromLead(lead) {
  const city = clean(lead?.city);
  const state = toStateCode(lead?.state);
  const zip = clean(lead?.zip).slice(0, 10);
  const street = clean(lead?.address);
  if (street && city && state) return { address: street, city, state, zip };
  const blob = clean(lead?.propertyAddress || lead?.address || lead?.notes);
  const m = blob.match(/^(.*?),\s*([^,]+),\s*([A-Za-z]{2}|[A-Za-z][A-Za-z .]+?)(?:\s+(\d{5}(?:-\d{4})?))?$/);
  if (!m) return { address: '', city: '', state: '', zip: '' };
  return {
    address: clean(m[1]),
    city: clean(m[2]),
    state: toStateCode(m[3]),
    zip: clean(m[4] || zip).slice(0, 10),
  };
}

export function buildLookupRecord(lead, { findOwner = true } = {}) {
  const addr = traceAddressFromLead(lead);
  if (!addr.address || !addr.city || !addr.state) {
    return { error: 'Lead needs a street, city, and state to skip trace' };
  }
  const names = splitPersonName(lead?.firstName && lead?.lastName ? `${lead.firstName} ${lead.lastName}` : lead?.name);
  const first = clean(lead?.firstName) || names.first;
  const last = clean(lead?.lastName) || names.last;
  const record = {
    address: addr.address,
    city: addr.city,
    state: addr.state,
    find_owner: Boolean(findOwner),
  };
  if (addr.zip) record.zip = addr.zip;
  if (!findOwner) {
    if (!first || !last) return { error: 'A first and last name are required when find owner is off' };
    record.first_name = first;
    record.last_name = last;
  }
  return { record };
}

export function alreadyTraced(lead) {
  return Boolean(lead?.skipTrace?.tracedAt);
}

function ownerNames(lead) {
  const combined = clean(lead?.firstName) && clean(lead?.lastName)
    ? `${clean(lead.firstName)} ${clean(lead.lastName)}`
    : lead?.name;
  const names = splitPersonName(combined);
  return {
    first: clean(lead?.firstName) || names.first,
    last: clean(lead?.lastName) || names.last,
  };
}

/**
 * Named leads use normal skip trace (1 credit). Address-only leads use advanced
 * (2 credits). Instant lookup is never selected.
 */
export function planTrace(lead) {
  const addr = traceAddressFromLead(lead);
  if (!addr.address || !addr.city || !addr.state) {
    return { error: 'Lead needs a street, city, and state to skip trace', skipped: 'invalid' };
  }
  const { first, last } = ownerNames(lead);
  const row = {
    address: addr.address,
    city: addr.city,
    state: addr.state,
    zip: addr.zip || '',
    mail_address: clean(lead?.mailAddress) || addr.address,
    mail_city: clean(lead?.mailCity) || addr.city,
    mail_state: toStateCode(lead?.mailState) || addr.state,
    mailing_zip: clean(lead?.mailZip || addr.zip),
  };
  if (first && last) {
    return { traceType: 'normal', creditsPerLead: 1, usd: NORMAL_USD_PER_HIT, row: { ...row, first_name: first, last_name: last } };
  }
  return { traceType: 'advanced', creditsPerLead: 2, usd: ADVANCED_USD_PER_HIT, row };
}

function truthyFlag(value) {
  return value === true || value === 'true' || value === '1' || value === 1;
}

function phonesFromQueueHit(hit) {
  const phones = [];
  const seen = new Set();
  const add = (number, type, extra = {}) => {
    const raw = clean(number);
    if (!raw) return;
    const key = raw.replace(/\D/g, '');
    if (!key || seen.has(key)) return;
    seen.add(key);
    phones.push(mapPhone({ number: raw, type, ...extra }, false));
  };
  const dataset = Array.isArray(hit?.full_dataset?.phones) ? hit.full_dataset.phones : [];
  if (dataset.length) {
    for (const phone of dataset) add(phone?.number, phone?.type, phone);
  }
  add(hit?.primary_phone, hit?.primary_phone_type || 'mobile', {
    dnc: hit?.primary_phone_dnc,
    tcpa: hit?.primary_phone_tcpa,
  });
  for (let i = 1; i <= 5; i += 1) add(hit?.[`mobile_${i}`], 'mobile');
  for (let i = 1; i <= 3; i += 1) add(hit?.[`landline_${i}`], 'landline');
  for (let i = 1; i <= 5; i += 1) add(hit?.[`voip_${i}`], 'voip');
  return phones;
}

function emailsFromQueueHit(hit) {
  const list = [];
  for (let i = 1; i <= 5; i += 1) {
    if (hit?.[`email_${i}`]) list.push({ email: hit[`email_${i}`], rank: i });
  }
  for (const row of hit?.full_dataset?.emails || []) list.push(row);
  return mapEmails(list);
}

function queueHitToTraceRow(hit, creditsPerLead) {
  const phones = phonesFromQueueHit(hit);
  const emails = emailsFromQueueHit(hit);
  const hitFound = phones.length > 0 || emails.length > 0;
  const dataset = hit?.full_dataset || {};
  return {
    hit: hitFound,
    credits_deducted: hitFound ? creditsPerLead : 0,
    persons: [{
      first_name: hit?.first_name,
      last_name: hit?.last_name,
      deceased: Boolean(dataset.deceased),
      litigator: truthyFlag(dataset.litigator),
      phones: phones.map((phone) => ({
        number: phone.number,
        type: phone.type,
        carrier: phone.carrier,
        rank: phone.rank,
        dnc: phone.dnc,
        tcpa: phone.litigator,
      })),
      emails,
      relatives: Array.isArray(hit?.relatives) ? hit.relatives : [],
    }],
  };
}

function addressMatchKey(row) {
  return [row?.address, row?.city, row?.state].map((part) => clean(part).toLowerCase().replace(/[^a-z0-9]/g, '')).join('|');
}

function mapPhone(raw, personLitigator) {
  const number = clean(raw?.number || raw?.phone);
  const dnc = Boolean(raw?.dnc);
  const litigator = Boolean(raw?.tcpa || raw?.litigator || personLitigator);
  const blocked = dnc || litigator;
  const type = normalizeLineType(raw?.type);
  let blockReason = '';
  if (blocked) blockReason = dnc && litigator ? 'dnc_litigator' : litigator ? 'litigator' : 'dnc';
  return {
    number,
    phone: normalizePhone(number),
    type,
    carrier: clean(raw?.carrier),
    rank: raw?.rank == null ? null : Number(raw.rank),
    dnc,
    litigator,
    blocked,
    blockReason,
  };
}

function mapEmails(list) {
  const out = [];
  const seen = new Set();
  for (const row of Array.isArray(list) ? list : []) {
    const email = clean(row?.email || row).toLowerCase();
    if (!email || !email.includes('@') || seen.has(email)) continue;
    seen.add(email);
    out.push({ email, rank: row?.rank == null ? null : Number(row.rank) });
  }
  return out;
}

function mapAddress(raw) {
  if (!raw || typeof raw !== 'object') {
    const street = clean(raw);
    return street ? { street, city: '', state: '', zip: '' } : null;
  }
  const street = clean(raw.street || raw.address || raw.line1);
  const city = clean(raw.city);
  const state = toStateCode(raw.state) || clean(raw.state);
  const zip = clean(raw.zip).slice(0, 10);
  if (!street && !city) return null;
  return {
    street,
    city,
    state,
    zip,
    rank: raw.rank == null ? null : Number(raw.rank),
    mailing: Boolean(raw.property_mailing_address || raw.mailing),
  };
}

function mapRelative(raw) {
  const phones = (Array.isArray(raw?.phones) ? raw.phones : []).map((p) => mapPhone(p, Boolean(raw?.litigator))).filter((p) => p.number);
  const firstName = clean(raw?.first_name);
  const lastName = clean(raw?.last_name);
  const fullName = clean(raw?.full_name) || [firstName, lastName].filter(Boolean).join(' ');
  const addresses = (Array.isArray(raw?.addresses) ? raw.addresses : Array.isArray(raw?.address_history) ? raw.address_history : [])
    .map(mapAddress)
    .filter(Boolean);
  return {
    name: fullName,
    firstName,
    lastName,
    fullName,
    relation: clean(raw?.relation || raw?.relationship || raw?.type) || 'relative',
    age: raw?.age ?? null,
    dob: clean(raw?.dob),
    deceased: Boolean(raw?.deceased),
    rank: raw?.rank ?? null,
    phones: phones.map((p) => ({
      number: p.number,
      phone: p.phone,
      type: p.type,
      dnc: p.dnc,
      tcpa: p.litigator,
      carrier: p.carrier,
      rank: p.rank,
      blocked: p.blocked,
    })),
    emails: mapEmails(raw?.emails),
    addresses,
  };
}

function mapPerson(raw, { includeRelatives }) {
  const personLitigator = Boolean(raw?.litigator);
  const phones = (Array.isArray(raw?.phones) ? raw.phones : []).map((p) => mapPhone(p, personLitigator)).filter((p) => p.number);
  const person = {
    firstName: clean(raw?.first_name),
    lastName: clean(raw?.last_name),
    fullName: clean(raw?.full_name),
    age: raw?.age ?? null,
    dob: clean(raw?.dob),
    deceased: Boolean(raw?.deceased),
    propertyOwner: Boolean(raw?.property_owner),
    litigator: personLitigator,
    phones,
    emails: mapEmails(raw?.emails),
    mailingAddress: mapAddress(raw?.mailing_address),
    linkedAddresses: (Array.isArray(raw?.address_history) ? raw.address_history : []).map(mapAddress).filter(Boolean),
  };
  if (includeRelatives) person.relatives = (Array.isArray(raw?.relatives) ? raw.relatives : []).map(mapRelative);
  return person;
}

/** Turn one Tracerfy result object into the lead patch (phones queued only when not blocked). */
export function resultToLeadPatch(existing, tracerfyRow, { mode, tracedAt }) {
  const includeRelatives = true;
  const persons = (Array.isArray(tracerfyRow?.persons) ? tracerfyRow.persons : []).map((p) => mapPerson(p, { includeRelatives }));
  const phones = persons.flatMap((p) => p.phones);
  const emails = persons.flatMap((p) => p.emails);
  const relatives = includeRelatives ? persons.flatMap((p) => p.relatives || []) : [];
  const deceased = persons.some((p) => p.deceased);
  const owner = persons.find((p) => p.propertyOwner) || persons[0] || null;
  const linkedAddresses = persons.flatMap((p) => p.linkedAddresses || []);
  const hit = Boolean(tracerfyRow?.hit) || phones.length > 0 || emails.length > 0 || relatives.length > 0;
  const creditsDeducted = Number(tracerfyRow?.credits_deducted || 0);
  const queueNumbers = phones
    .filter((p) => p.phone)
    .map((p) => ({
      phone: p.phone,
      type: p.type,
      carrier: p.carrier,
      rank: p.rank,
      dnc: p.dnc,
      litigator: p.litigator,
      blocked: p.blocked,
      blockReason: p.blockReason,
    }));
  const phoneFields = queueNumbers.length
    ? buildPhoneFields(existing, { numbers: queueNumbers })
    : {};
  const skipTrace = {
    tracedAt,
    mode,
    hit,
    creditsDeducted,
    deceased,
    requestId: clean(tracerfyRow?.meta?.request_id),
    persons,
    phones,
    emails,
    ownerAge: owner?.age ?? null,
    linkedAddresses,
    ...(includeRelatives ? { relatives } : {}),
  };
  return {
    ...phoneFields,
    deceased,
    skipTrace,
    relatives,
    ownerAge: owner?.age ?? existing?.ownerAge ?? null,
    linkedAddresses,
    ...(emails[0]?.email && !existing?.email ? { email: emails[0].email } : {}),
    ...(owner?.fullName && !existing?.name ? { name: owner.fullName } : {}),
  };
}

export function estimateMaxUsd(count, mode) {
  return roundUsd(Math.max(0, count) * hitPriceUsd(mode));
}

function spendToday(spend, dayKey) {
  return roundUsd(Number(spend?.spendByDay?.[dayKey]?.usd || 0));
}

/** Match a finished queue's hits back to the rows that were submitted. Misses are free. */
export function applyQueueHits(rows, hits, creditsPerLead, tracedAt = new Date().toISOString()) {
  const byAddress = new Map();
  for (const hit of hits || []) byAddress.set(addressMatchKey(hit), hit);
  return (rows || []).map((row) => {
    const hit = byAddress.get(addressMatchKey(row));
    const tracerfyRow = hit
      ? queueHitToTraceRow(hit, creditsPerLead)
      : { hit: false, credits_deducted: 0, persons: [] };
    const patch = resultToLeadPatch({ id: row.id }, tracerfyRow, { mode: row.traceType || 'normal', tracedAt });
    const itemCredits = Number(tracerfyRow.credits_deducted || 0);
    return {
      id: row.id,
      ok: true,
      pending: false,
      hit: patch.skipTrace.hit,
      traceType: row.traceType || 'normal',
      creditsDeducted: itemCredits,
      deceased: patch.skipTrace.deceased,
      phones: patch.skipTrace.phones,
      emails: patch.skipTrace.emails,
      relatives: patch.skipTrace.relatives || [],
      tracedAt,
      patch,
    };
  });
}

/**
 * Plan + call Tracerfy for leads that are allowed. Does not write Firestore.
 * `fetchImpl` is required and is not called when the feature is off, the key is
 * missing, every lead is already traced, or the spend cap blocks the batch.
 */
export async function executeSkipTrace(leads, {
  force = false,
  env = process.env,
  fetchImpl,
  spend = {},
  dayKey,
  tracedAt = new Date().toISOString(),
  timeoutMs,
  intervalMs,
  sleep,
} = {}) {
  const cfg = tracerfyConfig(env);
  if (!cfg.configured) {
    return { ok: false, status: 503, error: 'skip tracing not configured', called: false, results: [] };
  }
  if (!cfg.enabledFlag) {
    return {
      ok: false,
      status: 403,
      error: 'Skip tracing is turned off until TRACERFY_ENABLED is set to true.',
      code: 'TRACERFY_DISABLED',
      called: false,
      results: [],
    };
  }

  const results = [];
  const pending = [];
  for (const lead of leads || []) {
    if (!force && alreadyTraced(lead)) {
      results.push({
        id: lead.id,
        ok: true,
        skipped: 'already_traced',
        hit: Boolean(lead.skipTrace?.hit),
        creditsDeducted: 0,
        phones: lead.skipTrace?.phones || [],
        emails: lead.skipTrace?.emails || [],
        relatives: lead.skipTrace?.relatives || [],
        deceased: Boolean(lead.skipTrace?.deceased),
        tracedAt: lead.skipTrace?.tracedAt || null,
      });
      continue;
    }
    const built = planTrace(lead);
    if (built.error) {
      results.push({ id: lead.id, ok: false, skipped: built.skipped || 'invalid', error: built.error, creditsDeducted: 0 });
      continue;
    }
    pending.push({ lead, ...built });
  }

  const cap = cfg.dailySpendCapUsd;
  let room = roundUsd(cap - spendToday(spend, dayKey));
  const allowed = [];
  for (const row of pending) {
    if (room + 1e-9 < row.usd) {
      results.push({
        id: row.lead.id,
        ok: false,
        skipped: 'spend_cap',
        error: 'Daily skip-trace spend cap reached',
        creditsDeducted: 0,
      });
      continue;
    }
    room = roundUsd(room - row.usd);
    allowed.push(row);
  }

  if (!allowed.length) {
    const onlyCap = pending.length > 0 && allowed.length === 0 && results.every((r) => r.skipped === 'spend_cap' || r.skipped === 'already_traced' || r.skipped === 'invalid');
    const status = pending.length && allowed.length === 0 && results.some((r) => r.skipped === 'spend_cap') && !results.some((r) => !r.skipped)
      ? 402
      : 200;
    return {
      ok: status === 200,
      status: onlyCap && results.every((r) => r.skipped === 'spend_cap') ? 402 : status,
      error: results.every((r) => r.skipped === 'spend_cap') ? 'Daily skip-trace spend cap reached' : undefined,
      called: false,
      results,
      creditsDeducted: 0,
      reservedUsd: 0,
    };
  }

  let creditsDeducted = 0;
  let called = false;
  const queues = [];
  const reservedUsd = roundUsd(allowed.reduce((sum, row) => sum + row.usd, 0));
  for (const traceType of ['normal', 'advanced']) {
    const slice = allowed.filter((row) => row.traceType === traceType);
    if (!slice.length) continue;
    called = true;
    let response;
    try {
      response = await runBatchTrace(slice.map((row) => row.row), traceType, {
        apiKey: cfg.key,
        fetchImpl,
        timeoutMs,
        intervalMs,
        sleep,
      });
    } catch (e) {
      for (const row of slice) {
        results.push({ id: row.lead.id, ok: false, error: e.message || 'Skip tracing failed', creditsDeducted: 0 });
      }
      return {
        ok: false,
        status: e.status || 502,
        error: e.message || 'Skip tracing failed',
        code: e.code,
        called: true,
        results,
        creditsDeducted,
        actualUsd: roundUsd(creditsDeducted * USD_PER_CREDIT),
        reservedUsd,
        queues,
      };
    }
    queues.push({
      id: response.queueId,
      traceType,
      pending: response.pending,
      creditsPerLead: response.creditsPerLead || creditsForTrace(traceType),
    });
    if (response.pending) {
      for (const row of slice) {
        results.push({
          id: row.lead.id,
          ok: true,
          pending: true,
          queueId: response.queueId,
          traceType,
          address: row.row.address,
          city: row.row.city,
          state: row.row.state,
          creditsDeducted: 0,
          phones: [],
          emails: [],
          relatives: [],
        });
      }
      continue;
    }
    const hits = new Map();
    for (const hit of response.hits || []) hits.set(addressMatchKey(hit), hit);
    for (const row of slice) {
      const hit = hits.get(addressMatchKey(row.row));
      const tracerfyRow = hit
        ? queueHitToTraceRow(hit, response.creditsPerLead || row.creditsPerLead)
        : { hit: false, credits_deducted: 0, persons: [] };
      const patch = resultToLeadPatch(row.lead, tracerfyRow, { mode: traceType, tracedAt });
      const itemCredits = Number(tracerfyRow.credits_deducted || 0);
      creditsDeducted += itemCredits;
      results.push({
        id: row.lead.id,
        ok: true,
        hit: patch.skipTrace.hit,
        traceType,
        creditsDeducted: itemCredits,
        deceased: patch.skipTrace.deceased,
        phones: patch.skipTrace.phones,
        emails: patch.skipTrace.emails,
        relatives: patch.skipTrace.relatives || [],
        tracedAt,
        patch,
      });
    }
  }

  const stillPending = queues.some((queue) => queue.pending);
  return {
    ok: true,
    status: 200,
    pending: stillPending,
    called,
    results,
    queues,
    creditsDeducted,
    reservedUsd,
    actualUsd: roundUsd(creditsDeducted * USD_PER_CREDIT),
  };
}

export function applySpend(spend, { dayKey, credits = 0, usd = 0 }) {
  const base = spend && typeof spend === 'object' ? spend : {};
  const day = base.spendByDay?.[dayKey] || { credits: 0, usd: 0 };
  const nextCredits = Math.max(0, Number(day.credits || 0) + Number(credits || 0));
  const nextUsd = roundUsd(Math.max(0, Number(day.usd || 0) + Number(usd || 0)));
  return {
    creditsTotal: Math.max(0, Number(base.creditsTotal || 0) + Number(credits || 0)),
    spendByDay: {
      ...(base.spendByDay || {}),
      [dayKey]: { credits: nextCredits, usd: nextUsd },
    },
  };
}

/** Numbers that would be texted. Blocked / DNC / litigator must not appear. */
export function queueableNumbers(phoneFields) {
  const inputs = normalizeNumberInputs(
    Object.entries(phoneFields?.phoneInfo || {}).map(([key, meta]) => ({
      phone: key,
      ...meta,
    })),
  );
  return inputs.filter((n) => !(n.blocked || n.dnc || n.litigator));
}
