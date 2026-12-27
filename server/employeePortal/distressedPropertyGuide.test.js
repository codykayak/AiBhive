import test from 'node:test';
import assert from 'node:assert/strict';
import { searchDistressedGuide, getDistressedGuideStates, getDistressedGuideSectionByState } from './distressedPropertyGuide.js';

test('distressed guide loads states', () => {
  const states = getDistressedGuideStates();
  assert.ok(states.includes('OR'));
  assert.ok(states.includes('WA'));
  assert.equal(states.length, 6);
});

test('distressed guide search finds Oregon tax content', () => {
  const chunks = searchDistressedGuide('Oregon property tax redemption', { stateCode: 'OR', limit: 3 });
  assert.ok(chunks.length >= 1);
  assert.ok(chunks.some((c) => /oregon/i.test(c.title)));
});

test('distressed guide state payload', () => {
  const section = getDistressedGuideSectionByState('TX');
  assert.ok(section);
  assert.equal(section.stateCode, 'TX');
  assert.ok(section.sections.length > 2);
});