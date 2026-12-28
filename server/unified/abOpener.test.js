import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assignVariant,
  clampOpener,
  computeAbStatus,
  fallbackOpener,
  isAbTestWindow,
  OPENER_MAX_CHARS,
  pickWinner,
} from './abOpener.js';

const lead = {
  id: 'lead-1',
  name: 'Jane Doe',
  ownerName: 'Jane Doe',
  propertyAddress: '123 Main St, Columbia, SC 29201',
  zip: '29201',
  market: 'south_carolina',
  distressScore: 82,
  distressReason: 'lis pendens / active filing; absentee owner',
};

test('fallback openers stay under 120 characters for both variants', () => {
  for (const variant of ['property_fact', 'curiosity_gap']) {
    const body = fallbackOpener(variant, lead);
    assert.ok(body.length < OPENER_MAX_CHARS, `${variant} length ${body.length}: ${body}`);
    assert.ok(body.length > 12);
  }
});

test('clampOpener never returns 120 or more characters', () => {
  const long = 'Hi Jane, ' + 'please call me about the property '.repeat(10);
  const clamped = clampOpener(long);
  assert.ok(clamped.length < 120);
});

test('assignVariant is stable and honors a promoted winner', () => {
  const a = assignVariant('abc');
  const b = assignVariant('abc');
  assert.equal(a, b);
  assert.equal(assignVariant('abc', 'curiosity_gap'), 'curiosity_gap');
});

test('auto-promotion waits for sample size and a reply-rate lead', () => {
  const early = pickWinner({
    property_fact: { sends: 10, replies: 4, replyRate: 0.4 },
    curiosity_gap: { sends: 10, replies: 1, replyRate: 0.1 },
  });
  assert.equal(early.winner, null);
  assert.equal(early.reason, 'need_more_samples');

  const close = pickWinner({
    property_fact: { sends: 50, replies: 10, replyRate: 0.2 },
    curiosity_gap: { sends: 50, replies: 9, replyRate: 0.18 },
  });
  assert.equal(close.winner, null);

  const win = pickWinner({
    property_fact: { sends: 50, replies: 15, replyRate: 0.3 },
    curiosity_gap: { sends: 50, replies: 8, replyRate: 0.16 },
  });
  assert.equal(win.winner, 'property_fact');
  assert.equal(win.reason, 'auto_promoted');
});

test('computeAbStatus reports live reply rates', () => {
  const status = computeAbStatus({
    variants: {
      property_fact: { sends: 10, replies: 2, hotReplies: 1, optOuts: 0 },
      curiosity_gap: { sends: 8, replies: 1, hotReplies: 0, optOuts: 1 },
    },
  });
  assert.equal(status.variants.property_fact.replyRate, 0.2);
  assert.equal(status.promoted, false);
});

test('A/B window is Tuesday-Thursday 10:00-11:30 Pacific', () => {
  // 2026-12-08 is a Tuesday. 18:00Z = 10:00 AM PST.
  assert.equal(isAbTestWindow(new Date('2026-12-08T18:00:00.000Z')), true);
  assert.equal(isAbTestWindow(new Date('2026-12-08T19:29:00.000Z')), true);
  assert.equal(isAbTestWindow(new Date('2026-12-08T19:30:00.000Z')), false);
  assert.equal(isAbTestWindow(new Date('2026-12-08T17:59:00.000Z')), false);
  // Monday
  assert.equal(isAbTestWindow(new Date('2026-12-07T18:00:00.000Z')), false);
});
