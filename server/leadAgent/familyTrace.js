/**
 * Find Family / Relatives via Tracerfy Enhanced Trace Lookup.
 * 15 credits = $0.30 per hit, $0 on miss. Instant 10¢ lookup is never used.
 */
import { enhancedLookup } from './tracerfyClient.js';
import {
  FAMILY_CREDITS,
  FAMILY_USD_PER_HIT,
  USD_PER_CREDIT,
  alreadyTraced,
  resultToLeadPatch,
  roundUsd,
  splitPersonName,
  traceAddressFromLead,
  tracerfyConfig,
} from './skipTrace.js';

function clean(value) {
  return String(value || '').trim();
}

function spendToday(spend, dayKey) {
  return roundUsd(Number(spend?.spendByDay?.[dayKey]?.usd || 0));
}

export function familyCostPreview() {
  return {
    usdPerHit: FAMILY_USD_PER_HIT,
    credits: FAMILY_CREDITS,
    missesFree: true,
    label: '$0.30/hit (free if no match)',
  };
}

export function planFamilyTrace(lead) {
  const addr = traceAddressFromLead(lead);
  if (!addr.address || !addr.city || !addr.state) {
    return { error: 'Lead needs a street, city, and state to find family', skipped: 'invalid' };
  }
  const combined = clean(lead?.firstName) && clean(lead?.lastName)
    ? `${clean(lead.firstName)} ${clean(lead.lastName)}`
    : lead?.name;
  const names = splitPersonName(combined);
  const first = clean(lead?.firstName) || names.first;
  const last = clean(lead?.lastName) || names.last;
  const record = {
    address: addr.address,
    city: addr.city,
    state: addr.state,
  };
  if (addr.zip) record.zip = addr.zip;
  if (first && last) {
    record.find_owner = false;
    record.first_name = first;
    record.last_name = last;
  } else {
    record.find_owner = true;
  }
  return { record, usd: FAMILY_USD_PER_HIT, credits: FAMILY_CREDITS };
}

function unwrapEnhanced(json) {
  if (Array.isArray(json?.results) && json.results[0]) return json.results[0];
  return json && typeof json === 'object' ? json : { hit: false, credits_deducted: 0, persons: [] };
}

export async function executeFamilyTrace(lead, {
  env = process.env,
  fetchImpl,
  spend = {},
  dayKey,
  tracedAt = new Date().toISOString(),
} = {}) {
  const cfg = tracerfyConfig(env);
  if (!cfg.configured) {
    return { ok: false, status: 503, error: 'skip tracing not configured', called: false };
  }
  if (!cfg.enabledFlag) {
    return {
      ok: false,
      status: 403,
      error: 'Skip tracing is turned off until TRACERFY_ENABLED is set to true.',
      code: 'TRACERFY_DISABLED',
      called: false,
    };
  }

  const planned = planFamilyTrace(lead);
  if (planned.error) {
    return { ok: false, status: 400, error: planned.error, skipped: planned.skipped, called: false, creditsDeducted: 0 };
  }

  const cap = cfg.dailySpendCapUsd;
  const room = roundUsd(cap - spendToday(spend, dayKey));
  if (room + 1e-9 < planned.usd) {
    return {
      ok: false,
      status: 402,
      error: 'Daily skip-trace spend cap reached',
      skipped: 'spend_cap',
      called: false,
      creditsDeducted: 0,
      cost: familyCostPreview(),
    };
  }

  let json;
  try {
    json = await enhancedLookup(planned.record, { apiKey: cfg.key, fetchImpl });
  } catch (e) {
    return {
      ok: false,
      status: e.status || 502,
      error: e.message || 'Family skip trace failed',
      code: e.code,
      called: true,
      creditsDeducted: 0,
    };
  }

  const row = unwrapEnhanced(json);
  const hit = Boolean(row?.hit) || (Array.isArray(row?.persons) && row.persons.length > 0);
  const creditsDeducted = hit ? Number(row?.credits_deducted || FAMILY_CREDITS) : 0;
  const tracerfyRow = {
    hit,
    credits_deducted: creditsDeducted,
    persons: Array.isArray(row?.persons) ? row.persons : [],
    meta: row?.meta || json?.meta,
  };
  const patch = resultToLeadPatch(lead, tracerfyRow, { mode: 'enhanced', tracedAt });
  patch.skipTrace = {
    ...(lead.skipTrace || {}),
    ...patch.skipTrace,
    familyTracedAt: tracedAt,
    familyHit: hit,
    familyCreditsDeducted: creditsDeducted,
  };
  patch.familyTracedAt = tracedAt;
  patch.relatives = patch.skipTrace.relatives || [];

  return {
    ok: true,
    status: 200,
    called: true,
    hit,
    creditsDeducted,
    usd: roundUsd(creditsDeducted * USD_PER_CREDIT),
    relatives: patch.relatives,
    deceased: Boolean(patch.deceased),
    ownerAge: patch.ownerAge ?? null,
    linkedAddresses: patch.linkedAddresses || [],
    phones: patch.skipTrace.phones || [],
    emails: patch.skipTrace.emails || [],
    tracedAt,
    alreadyTraced: alreadyTraced(lead),
    patch,
    cost: familyCostPreview(),
  };
}
