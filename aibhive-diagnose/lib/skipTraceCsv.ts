/** Parse a skip-trace CSV into Tracerfy batch rows. No network and no API key. */

export const TRACERFY_BATCH_SIZE = 100;

export type SkipTraceRecord = {
  first_name: string;
  last_name: string;
  address: string;
  city: string;
  state: string;
  zip: string;
  mail_address: string;
  mail_city: string;
  mail_state: string;
  mailing_zip: string;
};

export type SkipTraceParse = {
  records: SkipTraceRecord[];
  skipped: number;
  errors: string[];
};

const STATES: Record<string, string> = {
  alabama: 'AL',
  alaska: 'AK',
  arizona: 'AZ',
  arkansas: 'AR',
  california: 'CA',
  colorado: 'CO',
  connecticut: 'CT',
  delaware: 'DE',
  'district of columbia': 'DC',
  florida: 'FL',
  georgia: 'GA',
  hawaii: 'HI',
  idaho: 'ID',
  illinois: 'IL',
  indiana: 'IN',
  iowa: 'IA',
  kansas: 'KS',
  kentucky: 'KY',
  louisiana: 'LA',
  maine: 'ME',
  maryland: 'MD',
  massachusetts: 'MA',
  michigan: 'MI',
  minnesota: 'MN',
  mississippi: 'MS',
  missouri: 'MO',
  montana: 'MT',
  nebraska: 'NE',
  nevada: 'NV',
  'new hampshire': 'NH',
  'new jersey': 'NJ',
  'new mexico': 'NM',
  'new york': 'NY',
  'north carolina': 'NC',
  'north dakota': 'ND',
  ohio: 'OH',
  oklahoma: 'OK',
  oregon: 'OR',
  pennsylvania: 'PA',
  'rhode island': 'RI',
  'south carolina': 'SC',
  'south dakota': 'SD',
  tennessee: 'TN',
  texas: 'TX',
  utah: 'UT',
  vermont: 'VT',
  virginia: 'VA',
  washington: 'WA',
  'west virginia': 'WV',
  wisconsin: 'WI',
  wyoming: 'WY',
};

type Field =
  | 'first'
  | 'last'
  | 'name'
  | 'address'
  | 'city'
  | 'state'
  | 'zip'
  | 'mailAddress'
  | 'mailCity'
  | 'mailState'
  | 'mailZip';

function normHeader(header: string): string {
  return header.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function fieldForHeader(header: string): Field | null {
  const h = normHeader(header);
  if (!h) return null;
  if (/(mailing|mail).*(zip|postal)/.test(h) || h === 'mail zip') return 'mailZip';
  if (/(mailing|mail).*(address|street)/.test(h)) return 'mailAddress';
  if (/(mailing|mail).*city/.test(h)) return 'mailCity';
  if (/(mailing|mail).*state/.test(h)) return 'mailState';
  if (/first/.test(h) && /name/.test(h)) return 'first';
  if (/last/.test(h) && /name/.test(h)) return 'last';
  if (h === 'first' || h === 'firstname') return 'first';
  if (h === 'last' || h === 'lastname') return 'last';
  if (h === 'zip' || h === 'zip code' || h === 'postal' || h === 'postal code' || h.endsWith(' zip')) return 'zip';
  if (h === 'city' || h.endsWith(' city')) return 'city';
  if (h === 'state' || h === 'st' || h.endsWith(' state')) return 'state';
  if (h.includes('address') || h.includes('street') || h === 'situs' || h.includes('property')) return 'address';
  if (h === 'name' || h.includes('owner') || h.includes('homeowner')) return 'name';
  return null;
}

export function parseCsvGrid(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const src = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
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
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '"') {
      if (inQuotes && src[i + 1] === '"') {
        cell += '"';
        i++;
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
  return rows.filter((r) => r.some((c) => c.trim()));
}

export function stateCode(raw: string): string {
  const s = raw.trim();
  if (/^[A-Za-z]{2}$/.test(s)) return s.toUpperCase();
  return STATES[s.toLowerCase()] ?? '';
}

function splitName(name: string): { first: string; last: string } {
  const trimmed = name.trim();
  if (!trimmed) return { first: '', last: '' };
  if (trimmed.includes(',')) {
    const bits = trimmed.split(',').map((p) => p.trim());
    return { last: bits[0] ?? '', first: bits.slice(1).join(' ').trim() };
  }
  const bits = trimmed.split(/\s+/);
  if (bits.length === 1) return { first: bits[0], last: '' };
  return { first: bits[0], last: bits.slice(1).join(' ') };
}

function splitAddress(address: string): { street: string; city: string; state: string; zip: string } | null {
  const parts = address.split(',').map((p) => p.trim()).filter(Boolean);
  if (parts.length < 3) return null;
  const tail = parts[parts.length - 1] ?? '';
  const match = /^([A-Za-z]{2})(?:\s+(\d{5}(?:-\d{4})?))?$/.exec(tail);
  if (!match) return null;
  const state = stateCode(match[1] ?? '');
  if (!state) return null;
  return {
    street: parts.slice(0, -2).join(', '),
    city: parts[parts.length - 2] ?? '',
    state,
    zip: match[2] ?? '',
  };
}

function blank(value: string | undefined): string {
  const v = (value ?? '').trim();
  if (!v || v.toLowerCase() === 'n/a') return '';
  return v;
}

export function parseSkipTraceCsv(text: string): SkipTraceParse {
  const grid = parseCsvGrid(text);
  if (!grid.length) return { records: [], skipped: 0, errors: ['That file is empty.'] };
  const header = grid[0].map((h) => h ?? '');
  const fields = header.map((h) => fieldForHeader(h));
  if (!fields.some((f) => f === 'address' || f === 'name' || f === 'city')) {
    return {
      records: [],
      skipped: 0,
      errors: ['Need a header row with address, city, and state columns (owner name optional).'],
    };
  }
  const records: SkipTraceRecord[] = [];
  let skipped = 0;
  for (const line of grid.slice(1)) {
    const acc: Record<Field, string> = {
      first: '',
      last: '',
      name: '',
      address: '',
      city: '',
      state: '',
      zip: '',
      mailAddress: '',
      mailCity: '',
      mailState: '',
      mailZip: '',
    };
    fields.forEach((field, index) => {
      if (!field) return;
      const value = blank(line[index]);
      if (!value) return;
      acc[field] = acc[field] ? `${acc[field]} ${value}` : value;
    });
    let address = acc.address;
    let city = acc.city;
    let state = stateCode(acc.state);
    let zip = acc.zip;
    if (!city || !state) {
      const split = splitAddress(address);
      if (split) {
        address = split.street;
        if (!city) city = split.city;
        if (!state) state = split.state;
        if (!zip) zip = split.zip;
      }
    }
    if (!address || !city || !state) {
      skipped++;
      continue;
    }
    const named = splitName(acc.name);
    const record: SkipTraceRecord = {
      first_name: acc.first || named.first,
      last_name: acc.last || named.last,
      address,
      city,
      state,
      zip,
      mail_address: acc.mailAddress,
      mail_city: acc.mailCity,
      mail_state: stateCode(acc.mailState),
      mailing_zip: acc.mailZip,
    };
    records.push(record);
  }
  const errors: string[] = [];
  if (!records.length) {
    errors.push('No usable rows. Each row needs a street, city, and state.');
  }
  return { records, skipped, errors };
}

export function batchCount(records: number, size = TRACERFY_BATCH_SIZE): number {
  if (records <= 0) return 0;
  return Math.ceil(records / size);
}
