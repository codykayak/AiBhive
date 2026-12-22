import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LAUREN_BUYER_ID,
  autoReplySettings,
  contactNameIsTagged,
  describeOutboundReason,
  getAutoRepliesSentToday,
  isWithinAutoReplyWindow,
  laurenBuyerSeed,
  matchJobApplication,
  nextAutoReplyInstant,
  planInboundReply,
  signReply,
  classifyWithLeadContext,
  isCarrierBounceText,
  isInterestedHomeownerReply,
  isPoliteRejectionText,
} from './inboundPolicy.js';

const NOON = new Date('2026-12-16T20:00:00.000Z');
const BEFORE = new Date('2026-12-16T15:00:00.000Z');
const AFTER = new Date('2026-12-17T06:00:00.000Z');
const JULY_BEFORE = new Date('2026-07-16T14:00:00.000Z');

const settings = autoReplySettings({ autoRepliesEnabled: true, autoReplyDailyCap: 40 });

function plan(overrides = {}) {
  return planInboundReply({
    from: '+15415550100',
    body: 'I want to sell my house',
    contactsChecked: true,
    inContacts: false,
    knownOutreach: true,
    classification: { category: 'seller_interested', confidence: 0.91, name: 'Pat' },
    settings,
    now: NOON,
    random: () => 0,
    ...overrides,
  });
}

test('auto-reply window is 8 AM through 9 PM Pacific', () => {
  assert.equal(isWithinAutoReplyWindow(BEFORE), false);
  assert.equal(isWithinAutoReplyWindow(NOON), true);
  assert.equal(isWithinAutoReplyWindow(AFTER), false);
  assert.equal(nextAutoReplyInstant(BEFORE).toISOString(), '2026-12-16T16:00:00.000Z');
  assert.equal(nextAutoReplyInstant(AFTER).toISOString(), '2026-12-17T16:00:00.000Z');
  assert.equal(nextAutoReplyInstant(JULY_BEFORE).toISOString(), '2026-07-16T15:00:00.000Z');
  assert.equal(nextAutoReplyInstant(NOON).toISOString(), NOON.toISOString());
});

test('contacts are never auto-replied unless the name carries a lead tag', () => {
  assert.equal(contactNameIsTagged('Buyer Lauren Pinga'), true);
  assert.equal(contactNameIsTagged('Lauren (Caller)'), true);
  assert.equal(contactNameIsTagged('Mom'), false);
  assert.equal(contactNameIsTagged('Leadership coach'), false);
  assert.equal(contactNameIsTagged('Agency billing'), false);
  const personal = plan({
    inContacts: true,
    contactName: 'Mom',
    knownOutreach: false,
    body: 'dinner at 7?',
  });
  assert.equal(personal.decision, 'skipped');
  assert.equal(personal.reason, 'personal_contact');
  assert.equal(personal.send, false);
  const tagged = plan({
    inContacts: true,
    contactName: 'Buyer Lauren Pinga',
    knownOutreach: false,
    classification: { category: 'seller_interested', confidence: 0.91 },
  });
  assert.equal(tagged.decision, 'replied');
  assert.match(tagged.reply, /Lauren/);
  assert.doesNotMatch(tagged.reply, /https?:\/\//);
});

test('short codes, groups, and media-only messages are skipped before a reply', () => {
  for (const extra of [
    { from: '56435', body: 'your code is 1234', reason: 'short_code' },
    { isGroup: true, reason: 'group_or_mms' },
    { mediaOnly: true, body: '', reason: 'media_only' },
  ]) {
    const result = plan({ knownOutreach: true, classification: { category: 'seller_interested', confidence: 0.99 }, ...extra });
    assert.equal(result.decision, 'skipped');
    assert.equal(result.reason, extra.reason);
    assert.equal(result.send, false);
  }
});

test('unknown numbers need a contact check, then high-confidence real estate or job text', () => {
  const unchecked = plan({
    knownOutreach: false,
    contactsChecked: false,
    classification: { category: 'job_applicant', confidence: 0.99 },
  });
  assert.equal(unchecked.reason, 'contacts_not_checked');
  const unsure = plan({
    knownOutreach: false,
    contactsChecked: true,
    body: 'maybe later',
    classification: { category: 'seller_interested', confidence: 0.4 },
  });
  assert.equal(unsure.category, 'other');
  assert.equal(unsure.reason, 'low_confidence');
  assert.equal(unsure.send, false);
  const personal = plan({
    knownOutreach: false,
    contactsChecked: true,
    body: 'see you at the game',
    classification: { category: 'other', confidence: 0.2 },
  });
  assert.equal(personal.send, false);
});

test('categories send, draft, or skip, and opt-out never replies', () => {
  const hot = plan();
  assert.equal(hot.decision, 'replied');
  assert.equal(hot.hot, true);
  assert.equal(hot.notify.title, 'Hot seller lead');
  assert.match(hot.reply, /Cody \/ MacroREI/);
  assert.doesNotMatch(hot.reply, /https?:\/\//);

  const question = plan({
    body: 'what is your offer?',
    classification: { category: 'seller_question', confidence: 0.9, draft: 'I can walk through the number. Visit http://example.com' },
  });
  assert.equal(question.decision, 'drafted');
  assert.equal(question.send, false);
  assert.doesNotMatch(question.reply, /https?:\/\//);

  const closed = plan({
    body: 'We own and we are not.',
    classification: { category: 'not_interested', confidence: 0.9 },
  });
  assert.equal(closed.closeLead, true);
  assert.equal(closed.send, false);
  assert.equal(closed.stopOutreach, true);
  assert.equal(closed.closedReason, 'not_interested');

  const opt = plan({ body: "don't text me", classification: { category: 'seller_interested', confidence: 0.99 } });
  assert.equal(opt.category, 'opt_out');
  assert.equal(opt.send, false);
  assert.equal(opt.dnc, true);
});

test('job texts ask for an interview when they applied, otherwise send the jobs link', () => {
  const applied = plan({
    knownOutreach: false,
    contactsChecked: true,
    body: 'I applied for the caller job',
    classification: { category: 'job_applicant', confidence: 0.9, name: 'Sam Lee' },
    jobMatch: { matched: true, via: 'phone', application: { id: 'app-1', name: 'Sam Lee', phone: '+15415550100' } },
  });
  assert.equal(applied.applied, true);
  assert.match(applied.reply, /phone interview/i);
  assert.doesNotMatch(applied.reply, /https?:\/\//);
  assert.equal(applied.saveApplicant, true);

  const timed = plan({
    knownApplicant: true,
    knownOutreach: false,
    body: 'tomorrow at 4pm works',
    classification: { category: 'other', confidence: 0.3 },
    jobMatch: { matched: true, via: 'phone', application: { id: 'app-1', name: 'Sam Lee' } },
  });
  assert.equal(timed.category, 'job_applicant');
  assert.equal(timed.notify.title, 'Interview time');

  const missing = plan({
    knownOutreach: false,
    contactsChecked: true,
    body: 'is the caller job still open?',
    classification: { category: 'job_applicant', confidence: 0.88 },
    jobMatch: { matched: false },
  });
  assert.equal(missing.applied, false);
  assert.match(missing.reply, /https:\/\/aibhive\.com\/jobs/);
  assert.doesNotMatch(missing.reply, /example\.com/);
});

test('job match prefers phone, then email, then a full name, else not applied', () => {
  const apps = [
    { id: '1', name: 'Sam Lee', phone: '(541) 555-0100', email: 'sam@example.com' },
    { id: '2', name: 'Riley Chen', phone: '', email: 'riley@example.com' },
    { id: '3', name: 'Pat', phone: '', email: '' },
  ];
  assert.equal(matchJobApplication(apps, { phone: '+15415550100' }).via, 'phone');
  assert.equal(matchJobApplication(apps, { phone: '+15415550999', text: 'email me at riley@example.com' }).via, 'email');
  assert.equal(matchJobApplication(apps, { phone: '', text: 'this is Riley Chen' }).application.id, '2');
  assert.equal(matchJobApplication(apps, { text: 'Pat here' }).matched, false);
  assert.equal(matchJobApplication(apps, { phone: '+19995550123', text: 'hello' }).matched, false);
});

test('auto-replies have their own cap, a per-contact cap, and wait outside 8 AM-9 PM', () => {
  const capped = plan({ sentToday: 40 });
  assert.equal(capped.reason, 'auto_reply_daily_cap');
  assert.equal(capped.send, false);
  const loop = plan({ sentToContact24h: 2 });
  assert.equal(loop.reason, 'per_contact_cap');
  const morning = plan({ now: BEFORE });
  assert.equal(morning.decision, 'replied');
  assert.equal(morning.waitedForMorning, true);
  assert.equal(morning.notBefore > '2026-12-16T16:00:00.000Z', true);
  const business = { smsSentByDay: { '2026-12-16': 40 }, autoRepliesSentByDay: { '2026-12-16': 3 } };
  assert.equal(getAutoRepliesSentToday(business, NOON), 3);
  assert.equal(signReply('See https://evil.example/x and https://aibhive.com/jobs').includes('http'), false);
});

test('Lauren is seeded without a phone and outbound reasons stay plain', () => {
  const lauren = laurenBuyerSeed();
  assert.equal(lauren.id, LAUREN_BUYER_ID);
  assert.equal(lauren.phone, '');
  assert.equal(lauren.company, 'Pinegate Homes');
  assert.equal(lauren.email, 'deals@pinegatehomes.com');
  assert.equal(lauren.source, 'inbound text Dec 16 2026');
  assert.match(lauren.notes, /buyers list/);
  assert.equal(describeOutboundReason('automation_off'), 'Server automation is OFF');
  assert.equal(describeOutboundReason('outside_hours'), 'outside send window');
  assert.equal(describeOutboundReason('daily_cap'), 'daily cap reached');
});

test('auto-reply settings default on and do not read the cold-outreach counter', () => {
  const cfg = autoReplySettings({});
  assert.equal(cfg.enabled, true);
  assert.equal(cfg.dailyCap, 40);
  assert.equal(cfg.windowStart, 8);
  assert.equal(cfg.windowEnd, 21);
  assert.equal(getAutoRepliesSentToday({ smsSentByDay: { '2026-12-16': 15 } }, NOON), 0);
});

test('short Yes/Ya replies to a contacted homeowner are hot leads, not low confidence', () => {
  for (const body of ['Yes', 'Ya', 'Yeah', 'Maybe', 'Call me']) {
    assert.equal(isInterestedHomeownerReply(body), true);
    const ruled = classifyWithLeadContext(body, { knownOutreach: true, lastOutbound: 'interested in selling?' });
    assert.equal(ruled.category, 'seller_interested');
    assert.ok(ruled.confidence >= 0.9);
    const result = plan({ body, classification: { category: 'other', confidence: 0.2 } });
    assert.equal(result.category, 'seller_interested');
    assert.equal(result.hot, true);
    assert.equal(result.stopOutreach, true);
    assert.equal(result.send, true);
    assert.equal(result.notify.title, 'Hot seller lead');
    assert.match(result.reply, /condition|timeline|best time/i);
  }
});

test('polite rejections close the property and do not keep texting', () => {
  assert.equal(isPoliteRejectionText('We own and we are not.'), true);
  const result = plan({
    body: 'We own and we are not.',
    classification: { category: 'other', confidence: 0.2 },
  });
  assert.equal(result.category, 'not_interested');
  assert.equal(result.closeLead, true);
  assert.equal(result.closedReason, 'not_interested');
  assert.equal(result.stopOutreach, true);
  assert.equal(result.send, false);
  const wrong = plan({ body: 'Wrong number', classification: { category: 'other', confidence: 0.1 } });
  assert.equal(wrong.closeLead, true);
  assert.equal(wrong.closedReason, 'wrong_number');
  assert.equal(wrong.send, false);
});

test('carrier message-blocking notices are not owner replies', () => {
  const body = 'Free Msg: Receiver 5419147091 unable to receive message - Message Blocking is active';
  assert.equal(isCarrierBounceText(body), true);
  const result = plan({ body, classification: { category: 'seller_interested', confidence: 0.99 } });
  assert.equal(result.reason, 'carrier_bounce');
  assert.equal(result.carrierBounce, true);
  assert.equal(result.send, false);
  assert.equal(result.hot, false);
  assert.equal(result.stopOutreach, false);
});

test('personal unrelated texts stay skipped', () => {
  const personal = plan({
    inContacts: true,
    contactName: 'Mom',
    knownOutreach: false,
    body: 'dinner at 7?',
    classification: { category: 'seller_interested', confidence: 0.99 },
  });
  assert.equal(personal.reason, 'personal_contact');
  assert.equal(personal.send, false);
  const unrelated = plan({
    knownOutreach: false,
    contactsChecked: true,
    body: 'see you at the game',
    classification: { category: 'other', confidence: 0.2 },
  });
  assert.equal(unrelated.send, false);
});

test('contacted homeowners saved under a personal name are still handled as leads', () => {
  const result = plan({
    inContacts: true,
    contactName: 'Douglas Shelley',
    knownOutreach: true,
    body: 'Yes',
    classification: { category: 'other', confidence: 0.2 },
  });
  assert.equal(result.category, 'seller_interested');
  assert.equal(result.hot, true);
  assert.equal(result.send, true);
});

test('historical SMS sync updates the lead without sending a stale auto-reply', () => {
  const result = plan({ body: 'Yes', historical: true, classification: { category: 'other', confidence: 0.2 } });
  assert.equal(result.hot, true);
  assert.equal(result.stopOutreach, true);
  assert.equal(result.send, false);
  assert.equal(result.reason, 'historical_sync');
});
