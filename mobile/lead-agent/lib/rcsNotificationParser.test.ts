import assert from 'node:assert/strict';
import test from 'node:test';
import { fingerprint, isDuplicate, looksLikePhone, parseRcsNotification } from './rcsNotificationParser.ts';

test('Google Messages RCS notification is captured', () => {
  const parsed = parseRcsNotification({
    packageName: 'com.google.android.apps.messaging',
    ownPackage: 'com.aibhive.leadagent',
    title: '(541) 521-7353',
    text: 'We own and we are not.',
    lastMessageSender: '(541) 521-7353',
    lastMessageText: 'We own and we are not.',
  });
  assert.equal(parsed.ignore, false);
  assert.equal(parsed.body, 'We own and we are not.');
  assert.equal(looksLikePhone(parsed.fromHint), '5415217353');
});

test('outgoing, summary, group, and non-messaging notifications are ignored', () => {
  assert.equal(
    parseRcsNotification({
      packageName: 'com.google.android.apps.messaging',
      title: 'Doug',
      text: 'OK thank you',
      lastMessageSender: 'You',
      lastMessageText: 'OK thank you',
    }).reason,
    'outgoing',
  );
  assert.equal(
    parseRcsNotification({
      packageName: 'com.google.android.apps.messaging',
      title: 'Messages',
      text: '2 new messages',
      isGroupSummary: true,
    }).reason,
    'summary',
  );
  assert.equal(
    parseRcsNotification({
      packageName: 'com.samsung.android.messaging',
      title: 'Family',
      text: 'hi',
      isGroupConversation: true,
    }).reason,
    'group',
  );
  assert.equal(
    parseRcsNotification({
      packageName: 'com.whatsapp',
      title: 'Pat',
      text: 'hello',
    }).reason,
    'not_messaging',
  );
});

test('SMS and RCS fingerprints match so a regular SMS is not ingested twice', () => {
  assert.equal(
    fingerprint('+15415217353', 'We own and we are not.'),
    fingerprint('(541) 521-7353', 'We own and we are not.'),
  );
  assert.equal(isDuplicate(1_000, 30_000), true);
  assert.equal(isDuplicate(1_000, 200_000), false);
});
