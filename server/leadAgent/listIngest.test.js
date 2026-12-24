import assert from 'node:assert/strict';
import test from 'node:test';
import { detectColumnMap, ingestListRows, previewCsv } from './listIngest.js';

const CSV = `Owner Name,Property Address,City,State,Zip,Mailing Address,Phone,Notes
Jane Doe,1 Main St,Eugene,OR,97401,PO Box 9,5415550100,probate
John Smith,2 Oak Ave,Springfield,OR,97477,,,
Jane Doe,1 Main St,Eugene,OR,97401,PO Box 9,,duplicate
No Address,,,,,,,missing
`;

test('detects owner, address, mailing, phone, and notes columns', () => {
  const map = detectColumnMap(['Owner Name', 'Property Address', 'City', 'State', 'Zip', 'Mailing Address', 'Phone', 'Notes']);
  assert.equal(map.name, 'Owner Name');
  assert.equal(map.address, 'Property Address');
  assert.equal(map.city, 'City');
  assert.equal(map.mailAddress, 'Mailing Address');
  assert.equal(map.phone, 'Phone');
  assert.equal(map.notes, 'Notes');
});

test('CSV ingest keeps address-only rows, skips blanks, and dedupes', () => {
  const preview = previewCsv(CSV);
  assert.equal(preview.leads.length, 2);
  assert.equal(preview.duplicates, 1);
  assert.equal(preview.skipped, 1);
  assert.equal(preview.leads[0].name, 'Jane Doe');
  assert.equal(preview.leads[0].phone, '5415550100');
  assert.equal(preview.leads[1].name, 'John Smith');
  assert.equal(preview.leads[1].phone, '');
  assert.equal(preview.leads[1].propertyAddress.includes('2 Oak Ave'), true);
});

test('existing list addresses are treated as duplicates', () => {
  const preview = previewCsv(CSV);
  const again = ingestListRows(
    preview.leads.map((lead) => ({
      'Owner Name': lead.name,
      'Property Address': lead.address,
      City: lead.city,
      State: lead.state,
      Zip: lead.zip,
    })),
    { existingLeads: preview.leads },
  );
  assert.equal(again.leads.length, 0);
  assert.equal(again.duplicates, 2);
});
