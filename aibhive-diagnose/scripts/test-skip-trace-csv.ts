import assert from 'node:assert/strict';
import test from 'node:test';

import { batchCount, parseSkipTraceCsv, TRACERFY_BATCH_SIZE } from '../lib/skipTraceCsv.ts';

test('parses owner, split address, and quoted commas', () => {
  const csv = [
    'Owner Name,Property Address,City,State,Zip,Mailing Address',
    '"Doe, Jane","123 Main St, Unit 4",Austin,Texas,78701,PO Box 9',
    'Bob Smith,"456 Oak Ave, Springfield, OR 97477",,,',
  ].join('\n');
  const parsed = parseSkipTraceCsv(csv);
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.records.length, 2);
  assert.equal(parsed.records[0]?.first_name, 'Jane');
  assert.equal(parsed.records[0]?.last_name, 'Doe');
  assert.equal(parsed.records[0]?.state, 'TX');
  assert.equal(parsed.records[0]?.mail_address, 'PO Box 9');
  assert.equal(parsed.records[1]?.city, 'Springfield');
  assert.equal(parsed.records[1]?.state, 'OR');
  assert.equal(parsed.records[1]?.zip, '97477');
});

test('counts 300 rows as three batches of 100', () => {
  const lines = ['First Name,Last Name,Address,City,State,Zip'];
  for (let i = 0; i < 300; i++) {
    lines.push(`Pat,Owner${i},${i} Pine St,Eugene,OR,97401`);
  }
  const parsed = parseSkipTraceCsv(lines.join('\n'));
  assert.equal(parsed.records.length, 300);
  assert.equal(parsed.skipped, 0);
  assert.equal(TRACERFY_BATCH_SIZE, 100);
  assert.equal(batchCount(parsed.records.length), 3);
});

test('skips rows that have no city or state', () => {
  const parsed = parseSkipTraceCsv('Address,City,State\n1 Main,Austin,\n');
  assert.equal(parsed.records.length, 0);
  assert.equal(parsed.skipped, 1);
});
