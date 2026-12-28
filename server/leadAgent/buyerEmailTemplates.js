import { inferMarket, zip5 } from '../unified/schema.js';

export const CASH_BUYERS_URL = 'https://macrorei.com/cash-buyers';
export const EMAIL_MARKETS = ['columbia_sc', 'spartanburg_sc', 'eugene_or'];

const OUT_OF_MARKET =
  "While I'm expanding into South Carolina, my track record is in Oregon's toughest markets — I've closed over a hundred deals in Eugene, Corvallis, and Portland, personally managing GCs and working flips hands-on.";

const LOCAL_LANE =
  "Right here in Lane County, I've closed over a hundred deals across Eugene, Corvallis, and Portland, personally managing GCs and working flips hands-on.";

export function wordCount(text) {
  return String(text || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}

export function emailMarketForBuyer(buyer = {}) {
  const county = String(buyer.county || '').toLowerCase();
  const city = String(buyer.city || buyer.propertyAddress || buyer.marketLabel || '').toLowerCase();
  const zip = zip5(buyer.zip);
  if (/spartanburg/.test(county) || /spartanburg/.test(city) || zip.startsWith('293')) {
    return 'spartanburg_sc';
  }
  if (
    inferMarket(buyer) === 'south_carolina' ||
    /columbia|richland|lexington/.test(county) ||
    /columbia/.test(city) ||
    zip.startsWith('29')
  ) {
    return 'columbia_sc';
  }
  return 'eugene_or';
}

function greeting(buyer) {
  const name = String(buyer.entityName || buyer.name || '').trim();
  return name ? `Hi ${name},` : 'Hi,';
}

export function templateBody(market, buyer = {}) {
  const hi = greeting(buyer);
  if (market === 'spartanburg_sc') {
    return [
      hi,
      '',
      "I'm Cody Sims with MacroREI.",
      OUT_OF_MARKET,
      '',
      'If you buy houses for cash in Spartanburg, I can send off-market deals that fit your buy box.',
      `How we work with cash buyers: ${CASH_BUYERS_URL}`,
      '',
      'Reply if a Spartanburg deal would help and I will send the details.',
      '',
      'Cody Sims',
      'MacroREI',
    ].join('\n');
  }
  if (market === 'columbia_sc') {
    return [
      hi,
      '',
      "I'm Cody Sims with MacroREI.",
      OUT_OF_MARKET,
      '',
      'If you buy houses for cash in Columbia, I can send off-market deals that fit your buy box.',
      `How we work with cash buyers: ${CASH_BUYERS_URL}`,
      '',
      'Reply if a Columbia deal would help and I will send the details.',
      '',
      'Cody Sims',
      'MacroREI',
    ].join('\n');
  }
  return [
    hi,
    '',
    "I'm Cody Sims with MacroREI.",
    LOCAL_LANE,
    '',
    'If you buy houses for cash around Eugene and Lane County, I can send off-market properties that match your buy box.',
    `How we work with cash buyers: ${CASH_BUYERS_URL}`,
    '',
    'Reply if you want the next Lane County deal that fits.',
    '',
    'Cody Sims',
    'MacroREI',
  ].join('\n');
}

export function templateSubject(market) {
  if (market === 'spartanburg_sc') return 'Off-market cash deals in Spartanburg';
  if (market === 'columbia_sc') return 'Off-market cash deals in Columbia';
  return 'Off-market cash deals in Lane County';
}

export function canSpamFooter({ mailingAddress, unsubscribeUrl }) {
  const address = String(mailingAddress || '').trim() || '[MACROREI_MAILING_ADDRESS not set]';
  return [
    '',
    '—',
    'This is a commercial email from MacroREI / Cody Sims.',
    address,
    `Unsubscribe: ${unsubscribeUrl}`,
    'You will not be emailed again after you unsubscribe.',
  ].join('\n');
}

export function renderBuyerEmail({ market, buyer, mailingAddress, unsubscribeUrl }) {
  const body = templateBody(market, buyer);
  const footer = canSpamFooter({ mailingAddress, unsubscribeUrl });
  const text = `${body}\n${footer}`;
  const html = text
    .split('\n')
    .map((line) => (line ? `<p>${escapeHtml(line)}</p>` : '<br/>'))
    .join('');
  return {
    market,
    subject: templateSubject(market),
    text,
    html,
    bodyWordCount: wordCount(body),
    totalWordCount: wordCount(text),
  };
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function previewAllTemplates({ mailingAddress, unsubscribeUrl } = {}) {
  return EMAIL_MARKETS.map((market) => {
    const rendered = renderBuyerEmail({
      market,
      buyer: { entityName: 'there' },
      mailingAddress,
      unsubscribeUrl: unsubscribeUrl || 'https://aibhive.com/api/lead-agent/email/unsubscribe?token=preview',
    });
    return {
      market,
      subject: rendered.subject,
      text: rendered.text,
      bodyWordCount: rendered.bodyWordCount,
      under150Words: rendered.bodyWordCount < 150,
      cashBuyersUrl: CASH_BUYERS_URL,
    };
  });
}
