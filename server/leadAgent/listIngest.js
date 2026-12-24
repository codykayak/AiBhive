/**
 * CSV / spreadsheet list ingestion for Skip Trace & Call.
 * Address-only rows are allowed (phone is optional until skip trace).
 */
import { createHash } from 'node:crypto';

const FIELD_ALIASES = {
  name: ['owner name', 'owner', 'name', 'full name', 'contact', 'seller', 'homeowner', 'taxpayer'],
  firstName: ['first name', 'firstname', 'owner first', 'first'],
  lastName: ['last name', 'lastname', 'owner last', 'last'],
  address: ['property address', 'address', 'street', 'situs', 'site address', 'prop address', 'subject address'],
  city: ['city', 'property city', 'situs city', 'town'],
  state: ['state', 'st', 'property state', 'situs state'],
  zip: ['zip', 'zipcode', 'zip code', 'postal', 'postal code'],
  mailAddress: ['mailing address', 'mail address', 'mail addr'],
  mailCity: ['mailing city', 'mail city'],
  mailState: ['mailing state', 'mail state'],
  mailZip: ['mailing zip', 'mail zip'],
  phone: ['phone', 'phone number', 'mobile', 'cell', 'wireless', 'telephone', 'primary phone'],
  email: ['email', 'e mail', 'email address'],
  notes: ['notes', 'note', 'comments', 'comment', 'memo'],
};

export const CANONICAL_FIELDS = Object.keys(FIELD_ALIASES);

function clean(value) {
  return String(value ?? '').trim();
}

export function normalizeHeader(header) {
  return clean(header).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

export function detectColumnMap(headers) {
  const mapping = {};
  const used = new Set();
  for (const field of CANONICAL_FIELDS) {
    const aliases = FIELD_ALIASES[field];
    const hit = (headers || []).find((header) => {
      if (used.has(header)) return false;
      const n = normalizeHeader(header);
      return aliases.some((alias) => n === alias || n.startsWith(`${alias} `) || n.endsWith(` ${alias}`));
    });
    if (hit) {
      mapping[field] = hit;
      used.add(hit);
    }
  }
  return mapping;
}

export function parseCsvText(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  const src = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const pushCell = () => {
    row.push(cell.trim());
    cell = '';
  };
  const pushRow = () => {
    if (row.some((c) => c.length) || cell.trim()) {
      pushCell();
      rows.push(row);
    }
    row = [];
  };
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (ch === '"') {
      if (inQuotes && src[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else inQuotes = !inQuotes;
      continue;
    }
    if (!inQuotes && ch === ',') {
      pushCell();
      continue;
    }
    if (!inQuotes && ch === '\n') {
      pushRow();
      continue;
    }
    cell += ch;
  }
  if (cell.length || row.length) pushRow();
  return rows.filter((r) => r.some((c) => clean(c)));
}

export function gridFromCsv(text) {
  const grid = parseCsvText(text);
  if (!grid.length) return { headers: [], rows: [] };
  const headers = grid[0].map((h, i) => clean(h) || `Column ${i + 1}`);
  const rows = grid.slice(1).map((line) => {
    const obj = {};
    headers.forEach((h, i) => {
      obj[h] = clean(line[i]);
    });
    return obj;
  });
  return { headers, rows };
}

function pick(row, mapping, field) {
  const key = mapping?.[field];
  if (!key) return '';
  return clean(row?.[key] ?? row?.[field]);
}

export function addressKey(lead) {
  return [lead?.address || lead?.propertyAddress, lead?.city, lead?.state, lead?.zip]
    .map((part) => clean(part).toLowerCase().replace(/[^a-z0-9]/g, ''))
    .join('|');
}

export function leadIdForRow(lead) {
  const key = addressKey(lead) || `${clean(lead?.name)}|${clean(lead?.phone)}`;
  const hash = createHash('sha1').update(key || String(Date.now())).digest('hex').slice(0, 16);
  return `list-${hash}`;
}

export function rowToLead(row, mapping = {}) {
  const firstName = pick(row, mapping, 'firstName') || clean(row.firstName);
  const lastName = pick(row, mapping, 'lastName') || clean(row.lastName);
  const combined = pick(row, mapping, 'name') || clean(row.name) || [firstName, lastName].filter(Boolean).join(' ');
  const address = pick(row, mapping, 'address') || clean(row.address);
  const city = pick(row, mapping, 'city') || clean(row.city);
  const state = pick(row, mapping, 'state') || clean(row.state);
  const zip = pick(row, mapping, 'zip') || clean(row.zip);
  const propertyAddress = [address, city, state, zip].filter(Boolean).join(', ') || clean(row.propertyAddress);
  const phone = pick(row, mapping, 'phone') || clean(row.phone);
  return {
    name: combined,
    firstName,
    lastName,
    address,
    city,
    state,
    zip,
    mailAddress: pick(row, mapping, 'mailAddress') || clean(row.mailAddress),
    mailCity: pick(row, mapping, 'mailCity') || clean(row.mailCity),
    mailState: pick(row, mapping, 'mailState') || clean(row.mailState),
    mailZip: pick(row, mapping, 'mailZip') || clean(row.mailZip),
    phone,
    email: (pick(row, mapping, 'email') || clean(row.email)).toLowerCase(),
    notes: pick(row, mapping, 'notes') || clean(row.notes),
    propertyAddress,
  };
}

export function ingestListRows(rawRows, { mapping, existingLeads = [] } = {}) {
  const headers = rawRows?.[0] && !Array.isArray(rawRows[0]) ? Object.keys(rawRows[0]) : [];
  const map = mapping && Object.keys(mapping).length ? mapping : detectColumnMap(headers);
  const seen = new Set();
  for (const lead of existingLeads) {
    const key = addressKey(lead);
    if (key.replace(/\|/g, '')) seen.add(key);
  }
  const leads = [];
  let skipped = 0;
  let duplicates = 0;
  for (const raw of rawRows || []) {
    const lead = rowToLead(raw, map);
    if (!lead.address && !lead.propertyAddress) {
      skipped += 1;
      continue;
    }
    const key = addressKey(lead);
    if (seen.has(key)) {
      duplicates += 1;
      continue;
    }
    seen.add(key);
    leads.push({
      ...lead,
      id: leadIdForRow(lead),
      status: 'new',
      pipelineStage: 'New',
      source: 'list-import',
    });
  }
  return { mapping: map, leads, skipped, duplicates, total: (rawRows || []).length };
}

export function previewCsv(text, mapping) {
  const { headers, rows } = gridFromCsv(text);
  const detected = mapping && Object.keys(mapping).length ? mapping : detectColumnMap(headers);
  const ingested = ingestListRows(rows, { mapping: detected });
  return { headers, mapping: detected, sample: ingested.leads.slice(0, 5), ...ingested };
}
