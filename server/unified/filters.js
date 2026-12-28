import { inferMarket, zip5 } from './schema.js';

export function filterUnifiedLeads(leads, { market, zip, responseStatus } = {}) {
  const wantMarket = String(market || 'all').toLowerCase();
  const wantZip = zip5(zip);
  const wantStatus = String(responseStatus || 'all').toLowerCase();
  return (leads || []).filter((lead) => {
    if (wantMarket && wantMarket !== 'all') {
      if (inferMarket(lead) !== wantMarket) return false;
    }
    if (wantZip && zip5(lead.zip) !== wantZip) return false;
    if (wantStatus && wantStatus !== 'all') {
      const status = String(lead.responseStatus || lead.status || 'new').toLowerCase();
      if (status !== wantStatus) return false;
    }
    return true;
  });
}
