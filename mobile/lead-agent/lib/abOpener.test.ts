import assert from 'node:assert/strict';
import test from 'node:test';
import { clampOpener, fallbackOpener, OPENER_MAX_CHARS } from './abOpener.ts';

const lead = {
  id: '1',
  phone: '+18035550100',
  name: 'Jane Doe',
  propertyAddress: '123 Main Street, Columbia, SC 29201',
  zip: '29201',
};

test('APK fallback openers stay under 120 characters', () => {
  for (const variant of ['property_fact', 'curiosity_gap'] as const) {
    const body = fallbackOpener(variant, lead);
    assert.ok(body.length < OPENER_MAX_CHARS, `${variant} ${body.length} ${body}`);
  }
});

test('clampOpener enforces the 120 character hard cap', () => {
  assert.ok(clampOpener('x'.repeat(200)).length < 120);
});
