/** Unified Firestore collections for Oregon + South Carolina (Columbia) markets. */

export const MARKETS = ['oregon', 'south_carolina'];

export const COLLECTIONS = {
  leads: 'leads',
  buyers: 'buyers',
  outreachLog: 'outreach_log',
  abTestResults: 'ab_test_results',
  grokTokenDaily: 'grok_token_daily',
};

export function normalizeMarket(value, fallback = 'oregon') {
  const raw = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  if (['sc', 'south_carolina', 'southcarolina', 'columbia', 'columbia_sc'].includes(raw)) {
    return 'south_carolina';
  }
  if (['or', 'oregon', 'lane', 'benton', 'eugene'].includes(raw)) return 'oregon';
  if (MARKETS.includes(raw)) return raw;
  return fallback;
}

export function inferMarket(row = {}) {
  if (row.market) return normalizeMarket(row.market);
  const state = String(row.state || row.propertyState || row.mailState || '').toUpperCase();
  if (state === 'SC') return 'south_carolina';
  if (state === 'OR') return 'oregon';
  const zip = String(row.zip || '').replace(/\D/g, '').slice(0, 5);
  if (zip.startsWith('29')) return 'south_carolina';
  if (zip.startsWith('97')) return 'oregon';
  const county = String(row.county || '').toLowerCase();
  if (/richland|lexington|columbia/.test(county)) return 'south_carolina';
  if (/lane|benton|douglas|deschutes|linn/.test(county)) return 'oregon';
  return 'oregon';
}

export function zip5(value) {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.slice(0, 5);
}

export function leadDocId(market, sourceId, address) {
  const key = `${market}:${sourceId || ''}:${String(address || '').toLowerCase().trim()}`;
  return key.replace(/[^a-zA-Z0-9:_-]+/g, '_').slice(0, 700);
}

export function toUnifiedLead(row = {}, extras = {}) {
  const market = inferMarket({ ...row, ...extras });
  const phones = Array.isArray(row.phones)
    ? row.phones.map((p) => String(p?.number || p?.phone || p || '')).filter(Boolean)
    : [];
  if (row.phone && !phones.includes(row.phone)) phones.unshift(String(row.phone));
  return {
    market,
    zip: zip5(row.zip || row.propertyZip || extras.zip),
    county: String(row.county || extras.county || '').trim(),
    propertyAddress: String(row.propertyAddress || row.address || row.notes || '').trim(),
    ownerName: String(row.ownerName || row.name || '').trim(),
    phones,
    responseStatus: String(row.responseStatus || row.status || 'new'),
    distressScore: Number(row.distressScore || 0),
    distressReason: String(row.distressReason || ''),
    abVariant: row.abVariant || null,
    matchedBuyerIds: Array.isArray(row.matchedBuyerIds) ? row.matchedBuyerIds : [],
    lastOutreachAt: row.lastOutreachAt || row.lastContactAt || null,
    sourceLeadId: row.sourceLeadId || row.id || extras.sourceLeadId || null,
    sourceBusinessId: extras.sourceBusinessId || row.sourceBusinessId || 'macrorei',
    state: row.state || (market === 'south_carolina' ? 'SC' : 'OR'),
    mailAddress: row.mailAddress || row.mailingAddress || '',
    mailState: row.mailState || row.mailingState || '',
    foreclosureStage: row.foreclosureStage || row.foreclosureStatus || '',
    lastFilingAt: row.lastFilingAt || row.lastFilingDate || null,
    ltv: row.ltv ?? row.loanToValue ?? null,
    estimatedValue: row.estimatedValue ?? row.assessedValue ?? null,
    loanBalance: row.loanBalance ?? row.mortgageBalance ?? null,
    codeViolations: row.codeViolations || null,
    assessorNotes: row.assessorNotes || '',
    absenteeOwner: Boolean(row.absenteeOwner || row.absentee),
    probate: Boolean(row.probate || row.estate),
    optedOut: Boolean(row.optedOut),
  };
}

export function toUnifiedBuyer(row = {}) {
  const market = inferMarket(row);
  return {
    market,
    zip: zip5(row.zip || row.propertyZip),
    entityName: String(row.entityName || row.name || row.buyerName || '').trim(),
    lastPurchaseDate: row.lastPurchaseDate || row.purchaseDate || null,
    purchasePrice: row.purchasePrice == null ? null : Number(row.purchasePrice),
    propertyAddress: String(row.propertyAddress || row.address || '').trim(),
    strategyType: String(row.strategyType || row.strategy || 'cash').trim(),
    estimatedBuyBox: row.estimatedBuyBox || row.buyBox || null,
    county: String(row.county || '').trim(),
    phones: Array.isArray(row.phones) ? row.phones : row.phone ? [row.phone] : [],
    email: String(row.email || '').trim().toLowerCase(),
    unsubscribed: Boolean(row.unsubscribed || row.emailUnsubscribed),
    bounced: Boolean(row.bounced),
    suppressed: Boolean(row.suppressed),
  };
}

export function matchBuyersForLead(lead, buyers, { limit = 8 } = {}) {
  const zip = zip5(lead?.zip);
  const market = inferMarket(lead);
  const price = Number(lead?.estimatedValue || lead?.askingPrice || 0);
  return (buyers || [])
    .filter((b) => inferMarket(b) === market)
    .map((b) => {
      let score = 0;
      if (zip && zip5(b.zip) === zip) score += 5;
      else if (zip && zip5(b.zip).slice(0, 3) === zip.slice(0, 3)) score += 2;
      if (b.county && lead.county && String(b.county).toLowerCase() === String(lead.county).toLowerCase()) {
        score += 2;
      }
      const box = b.estimatedBuyBox || {};
      const min = Number(box.minPrice || box.min || 0);
      const max = Number(box.maxPrice || box.max || 0);
      if (price && max && price >= min && price <= max) score += 3;
      return { buyer: b, score };
    })
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((row) => row.buyer);
}
